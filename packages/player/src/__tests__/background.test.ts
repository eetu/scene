import { afterEach, describe, expect, test, vi } from "vitest";

import {
  attachBackground,
  detectRoutePolicy,
  pauseMediaElement,
  resetBackgroundRoute,
  routeAudioToElement,
  setupMediaElementRoute,
  syncBackgroundVisibility,
  wakeAudio,
} from "../background";
import type { Engine } from "../engine";

interface FakeAudioEl {
  srcObject: unknown;
  preload: string;
  muted: boolean;
  style: { display: string };
  attrs: Record<string, string>;
  setAttribute(k: string, v: string): void;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
}

function makeFakeEnv(playImpl?: () => Promise<void>) {
  const destination = { kind: "destination" };
  const stream = { kind: "stream" };
  const streamDest = { kind: "streamDest", stream };
  const connected = new Set<unknown>([destination]);

  const monoNode = {
    connect: vi.fn((target: unknown) => {
      connected.add(target);
    }),
    disconnect: vi.fn((target: unknown) => {
      if (!connected.has(target)) throw new Error("not connected");
      connected.delete(target);
    }),
  };

  const context = {
    destination,
    state: "running" as AudioContextState,
    createMediaStreamDestination: vi.fn(() => streamDest),
    resume: vi.fn(async () => {
      context.state = "running";
    }),
  };

  const engine = { context, monoNode } as unknown as Engine;

  const createdAudio: FakeAudioEl[] = [];
  class FakeAudio implements FakeAudioEl {
    srcObject: unknown = null;
    preload = "";
    muted = false;
    style = { display: "" };
    attrs: Record<string, string> = {};
    play = vi.fn(playImpl ?? (async () => {}));
    pause = vi.fn();
    remove = vi.fn();
    constructor() {
      createdAudio.push(this);
    }
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    }
  }

  const appended: unknown[] = [];
  const doc = {
    visibilityState: "visible" as DocumentVisibilityState,
    body: {
      appendChild: vi.fn((el: unknown) => {
        appended.push(el);
      }),
    },
  };

  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("document", doc);

  return { engine, context, monoNode, destination, streamDest, connected, createdAudio, doc };
}

afterEach(() => {
  resetBackgroundRoute();
  vi.unstubAllGlobals();
});

describe("detectRoutePolicy", () => {
  test("routes desktop Chromium, Edge, Firefox, and Android Chrome directly", () => {
    const directUAs = [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/135.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0",
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36",
    ];
    for (const userAgent of directUAs) {
      expect(detectRoutePolicy({ userAgent, platform: "MacIntel", maxTouchPoints: 0 })).toBe(
        "direct",
      );
    }
  });

  test("uses element-when-hidden on desktop macOS Safari", () => {
    expect(
      detectRoutePolicy({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe("element-when-hidden");
  });

  test("uses always-element on iOS and iPadOS (including desktop-UA iPad Safari)", () => {
    expect(
      detectRoutePolicy({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe("always-element");

    expect(
      detectRoutePolicy({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
      }),
    ).toBe("always-element");

    expect(
      detectRoutePolicy({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/135.0.0.0 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe("always-element");
  });
});

describe("background audio routing", () => {
  test("direct policy never creates a MediaStream or disconnects context.destination", async () => {
    const env = makeFakeEnv();
    attachBackground(env.engine, "direct");
    setupMediaElementRoute();
    await routeAudioToElement();
    await syncBackgroundVisibility(true, true);
    await syncBackgroundVisibility(false, true);

    expect(env.context.createMediaStreamDestination).not.toHaveBeenCalled();
    expect(env.createdAudio).toHaveLength(0);
    expect(env.connected.has(env.destination)).toBe(true);
  });

  test("element-when-hidden stays on direct output while visible and swaps only when hidden", async () => {
    const env = makeFakeEnv();
    attachBackground(env.engine, "element-when-hidden");
    setupMediaElementRoute();

    expect(env.createdAudio).toHaveLength(1);
    const el = env.createdAudio[0];
    // Stream is not even connected while foregrounded.
    expect(env.connected.has(env.destination)).toBe(true);
    expect(env.connected.has(env.streamDest)).toBe(false);

    // Play gesture primes <audio> silently while keeping direct hardware output.
    await routeAudioToElement();
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(el.muted).toBe(false);
    expect(env.connected.has(env.destination)).toBe(true);
    expect(env.connected.has(env.streamDest)).toBe(false);

    // Hidden while paused → stays on direct, no unnecessary element play.
    await syncBackgroundVisibility(true, false);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(env.connected.has(env.destination)).toBe(true);

    // Hidden while playing → swaps onto <audio> and disconnects context.destination.
    await syncBackgroundVisibility(true, true);
    expect(el.play).toHaveBeenCalledTimes(2);
    expect(env.connected.has(env.streamDest)).toBe(true);
    expect(env.connected.has(env.destination)).toBe(false);

    // Return to foreground → swaps back onto direct context.destination.
    await syncBackgroundVisibility(false, true);
    expect(el.pause).toHaveBeenCalledTimes(2);
    expect(env.connected.has(env.destination)).toBe(true);
    expect(env.connected.has(env.streamDest)).toBe(false);
  });

  test("element-when-hidden cancels an in-flight background swap if tab returns visible first", async () => {
    let resolvePlay: (() => void) | null = null;
    const env = makeFakeEnv(
      () =>
        new Promise<void>((res) => {
          resolvePlay = res;
        }),
    );
    attachBackground(env.engine, "element-when-hidden");
    setupMediaElementRoute();
    const el = env.createdAudio[0];

    const swap = syncBackgroundVisibility(true, true);
    // Tab returns visible before mediaEl.play() resolves.
    await syncBackgroundVisibility(false, true);
    resolvePlay?.();
    await swap;

    expect(env.connected.has(env.destination)).toBe(true);
    expect(env.connected.has(env.streamDest)).toBe(false);
    expect(el.pause).toHaveBeenCalled();
  });

  test("always-element (iOS) routes immediately on play gesture and revives via wakeAudio", async () => {
    const env = makeFakeEnv();
    attachBackground(env.engine, "always-element");
    setupMediaElementRoute();
    const el = env.createdAudio[0];

    await routeAudioToElement();
    expect(env.connected.has(env.streamDest)).toBe(true);
    expect(env.connected.has(env.destination)).toBe(false);
    expect(el.play).toHaveBeenCalledTimes(1);

    // Returning visible on iOS keeps the element route intact.
    await syncBackgroundVisibility(false, true);
    expect(env.connected.has(env.streamDest)).toBe(true);
    expect(env.connected.has(env.destination)).toBe(false);

    pauseMediaElement();
    expect(el.pause).toHaveBeenCalledTimes(1);

    env.context.state = "suspended";
    await wakeAudio();
    expect(env.context.resume).toHaveBeenCalledTimes(1);
    expect(el.play).toHaveBeenCalledTimes(2);
  });
});
