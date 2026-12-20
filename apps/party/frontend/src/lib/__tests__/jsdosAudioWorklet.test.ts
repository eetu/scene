import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

import { describe, expect, test } from "vitest";

// Tests run directly against the vendored js-dos emulators.js runtime, so an
// upstream bump that re-introduces the 8.5.4 WSOLA warbler trips CI immediately.
const EMULATORS_JS = readFileSync(
  resolve(import.meta.dirname, "../../../static/vendor/js-dos/emulators/emulators.js"),
  "utf8",
);

interface WorkletInstance {
  port: { onmessage: ((ev: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  bufferedFrames(): number;
  rateAdjust: number;
}

function extractWorkletCode(bundle: string): string {
  const match = /\baudioWorkletCode=(["'])/.exec(bundle);
  if (!match || match.index == null) {
    throw new Error("audioWorkletCode string literal not found in emulators.js");
  }
  const litStart = match.index + "audioWorkletCode=".length;
  const quote = match[1];
  let i = litStart + 1;
  while (i < bundle.length) {
    const ch = bundle[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) break;
    i++;
  }
  const literal = bundle.slice(litStart, i + 1);
  return vm.runInNewContext(literal) as string;
}

function instantiateProcessor(outputRate: number): WorkletInstance {
  const code = extractWorkletCode(EMULATORS_JS);
  let Registered: (new () => WorkletInstance) | undefined;
  const sandbox = {
    sampleRate: outputRate,
    Float32Array,
    Math,
    Number,
    AudioWorkletProcessor: class {
      port = { onmessage: null as ((ev: { data: unknown }) => void) | null };
    },
    registerProcessor(_name: string, cls: new () => WorkletInstance) {
      Registered = cls;
    },
  };
  vm.runInNewContext(code, sandbox);
  if (!Registered) throw new Error("jsdos-audio processor was not registered");
  return new Registered();
}

function chordSample(t: number): number {
  return (
    0.35 * Math.sin(2 * Math.PI * 110 * t) +
    0.3 * Math.sin(2 * Math.PI * 440 * t) +
    0.2 * Math.sin(2 * Math.PI * 880 * t)
  );
}

describe("vendored js-dos audio-worklet", () => {
  test("uses native AudioContext with startup gain ramp and keeps dispose cleanup", () => {
    expect(EMULATORS_JS).toContain("linearRampToValueAtTime(1");
    expect(EMULATORS_JS).toContain("dispose:o");
    // Must parse cleanly as JS without syntax errors.
    expect(() => new vm.Script(EMULATORS_JS)).not.toThrow();
  });

  test("streams 44.1 kHz polyphonic audio smoothly with zero phase jumps or snaps", () => {
    const rate = 44100;
    const proc = instantiateProcessor(rate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

    // Stream 2 seconds of a polyphonic chord in DOSBox-sized 512-sample chunks.
    const totalSamples = rate * 2;
    const src = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) src[i] = chordSample(i / rate);

    const out: number[] = [];
    const quantum = new Float32Array(128);
    let pushed = 0;
    let started = false;

    for (let q = 0; q < Math.floor(totalSamples / 128); q++) {
      while (pushed < totalSamples && proc.bufferedFrames() < 3072) {
        const end = Math.min(totalSamples, pushed + 512);
        proc.port.onmessage?.({ data: src.slice(pushed, end) });
        pushed = end;
      }
      proc.process([], [[quantum]]);
      if (!started && quantum.some((v) => v !== 0)) started = true;
      if (started) {
        for (let i = 0; i < quantum.length; i++) out.push(quantum[i]);
      }
    }

    expect(out.length).toBeGreaterThan(rate * 1.5);
    // Max theoretical sample-to-sample step of the chord at 44.1 kHz is ~0.049;
    // any phase jump or snap produces a sharp spike far above that.
    let maxStep = 0;
    for (let i = 32; i < out.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
    }
    expect(maxStep).toBeLessThan(0.06);
    expect(Math.abs(proc.rateAdjust - 1)).toBeLessThan(0.005);
  });

  test("resamples cleanly when OS AudioContext runs at 48 kHz", () => {
    const sourceRate = 44100;
    const outputRate = 48000;
    const proc = instantiateProcessor(outputRate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate } });

    const totalSrc = sourceRate;
    const src = new Float32Array(totalSrc);
    for (let i = 0; i < totalSrc; i++) src[i] = chordSample(i / sourceRate);

    const out: number[] = [];
    const quantum = new Float32Array(128);
    let pushed = 0;
    let started = false;

    for (let q = 0; q < 300; q++) {
      while (pushed < totalSrc && proc.bufferedFrames() < 3400) {
        const end = Math.min(totalSrc, pushed + 512);
        proc.port.onmessage?.({ data: src.slice(pushed, end) });
        pushed = end;
      }
      proc.process([], [[quantum]]);
      if (!started && quantum.some((v) => v !== 0)) started = true;
      if (started) {
        for (let i = 0; i < quantum.length; i++) out.push(quantum[i]);
      }
    }

    expect(out.length).toBeGreaterThan(20000);
    // Smooth resampled output: no snaps/phase jumps across chunk boundaries.
    let maxStep = 0;
    for (let i = 64; i < out.length - 64; i++) {
      maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
    }
    expect(maxStep).toBeLessThan(0.06);
  });

  test("absorbs ±0.4% emulator clock drift smoothly with zero underruns or trims", () => {
    for (const drift of [1.004, 0.996]) {
      const rate = 44100;
      const proc = instantiateProcessor(rate);
      proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

      const quantumSec = 128 / rate;
      const chunkPeriodSec = 512 / (rate * drift);
      let nextPush = 0;
      let sampleIdx = 0;
      let started = false;
      let maxStep = 0;
      let prev = 0;
      let minBuf = Infinity;
      let maxBuf = 0;
      const q = new Float32Array(128);

      // Run for 6 seconds of audio.
      const totalQuanta = Math.floor(6 / quantumSec);
      for (let i = 0; i < totalQuanta; i++) {
        const t = i * quantumSec;
        while (nextPush <= t) {
          const chunk = new Float32Array(512);
          for (let j = 0; j < 512; j++) chunk[j] = chordSample(sampleIdx++ / rate);
          proc.port.onmessage?.({ data: chunk });
          nextPush += chunkPeriodSec;
        }
        proc.process([], [[q]]);
        if (!started && q.some((v) => v !== 0)) started = true;
        if (started) {
          const buf = proc.bufferedFrames();
          minBuf = Math.min(minBuf, buf);
          maxBuf = Math.max(maxBuf, buf);
          for (let j = 0; j < 128; j++) {
            if (i > 40) maxStep = Math.max(maxStep, Math.abs(q[j] - prev));
            prev = q[j];
          }
        }
      }

      // Buffer stays well away from both 0 (underrun) and 9216 (overflow trim),
      // pitch skew stays imperceptible (<= 0.6%), and no discontinuities occur.
      expect(minBuf, `drift=${drift}`).toBeGreaterThan(500);
      expect(maxBuf, `drift=${drift}`).toBeLessThan(8000);
      expect(Math.abs(proc.rateAdjust - 1), `drift=${drift}`).toBeLessThanOrEqual(0.0061);
      expect(maxStep, `drift=${drift}`).toBeLessThan(0.06);
    }
  });

  test("resets rate skew after a pause/underrun so resuming never warps pitch", () => {
    const rate = 44100;
    const proc = instantiateProcessor(rate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

    // Start with a burst high enough to nudge rateAdjust above 1.
    proc.port.onmessage?.({ data: new Float32Array(6000).fill(0.25) });
    const q = new Float32Array(128);
    for (let i = 0; i < 10; i++) proc.process([], [[q]]);
    expect(proc.rateAdjust).toBeGreaterThan(1);
    expect(proc.rateAdjust).toBeLessThanOrEqual(1.006);

    // Drain completely (simulating pause during fullscreen switch).
    for (let i = 0; i < 60; i++) proc.process([], [[q]]);
    expect(q[127]).toBe(0);
    expect(proc.rateAdjust).toBe(1);
  });

  test("recovers on the very next quantum after a brief underrun instead of muting 46 ms", () => {
    const rate = 44100;
    const proc = instantiateProcessor(rate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

    // Seed enough to start playback (3072+ samples), then drain completely.
    proc.port.onmessage?.({ data: new Float32Array(3200).fill(0.5) });

    const q = new Float32Array(128);
    for (let i = 0; i < 26; i++) proc.process([], [[q]]);
    // After draining past 3200 samples, the last quantum underruns → ramps to 0.
    expect(q[127]).toBe(0);

    // Push a small 512-sample chunk (way below targetFrames = 3072).
    // Must resume IMMEDIATELY rather than staying muted waiting to refill,
    // ramping in smoothly over ~6 ms instead of clicking.
    proc.port.onmessage?.({ data: new Float32Array(512).fill(0.5) });
    proc.process([], [[q]]);
    expect(q[0]).toBeGreaterThan(0);
    expect(q[0]).toBeLessThan(0.05);
    expect(q[127]).toBeGreaterThan(0.2);
    for (let i = 0; i < 2; i++) proc.process([], [[q]]);
    expect(q[127]).toBeCloseTo(0.5, 5);
  });

  test("attenuates a sound-card init DC step arriving after boot silence", () => {
    const rate = 44100;
    const proc = instantiateProcessor(rate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

    // 100 ms of DOS boot silence, followed by a sudden 0 → 0.5 DAC turn-on step.
    proc.port.onmessage?.({ data: new Float32Array(4410) });
    const q = new Float32Array(128);
    for (let i = 0; i < 10; i++) proc.process([], [[q]]);
    expect(q[127]).toBe(0);

    proc.port.onmessage?.({ data: new Float32Array(1024).fill(0.5) });
    let maxStep = 0;
    let prev = 0;
    for (let i = 0; i < 30; i++) {
      proc.process([], [[q]]);
      for (let j = 0; j < 128; j++) {
        maxStep = Math.max(maxStep, Math.abs(q[j] - prev));
        prev = q[j];
      }
    }
    // 6 ms fade-in turns a 0.5 step into < 0.003 per sample — no audible click.
    expect(maxStep).toBeLessThan(0.01);
    expect(q[127]).toBeCloseTo(0.5, 5);
  });

  test("caps latency on overflow without throwing or leaving a huge backlog", () => {
    const rate = 44100;
    const proc = instantiateProcessor(rate);
    proc.port.onmessage?.({ data: { type: "init", sourceRate: rate } });

    for (let i = 0; i < 30; i++) {
      proc.port.onmessage?.({ data: new Float32Array(1024).fill(0.25) });
    }
    expect(proc.bufferedFrames()).toBeLessThanOrEqual(9216);
    expect(proc.bufferedFrames()).toBeGreaterThanOrEqual(3072);

    const q = new Float32Array(128);
    for (let i = 0; i < 4; i++) proc.process([], [[q]]);
    expect(q[127]).toBeCloseTo(0.25, 5);
  });
});
