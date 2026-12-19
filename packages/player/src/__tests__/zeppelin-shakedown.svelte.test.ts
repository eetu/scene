// Watch airships cross the night drive, and one burn and come down.
//
// A fly-by is minutes apart and the fire one crossing in four, so neither turns up
// in a normal capture. This drives both by hand, the way a person would — `z`
// sends one over, touching it sets it alight — and films the run, so the frames
// land in zeppelin-shakedown/ to be looked at.
import { mount, unmount } from "svelte";
import { page } from "vitest/browser";
import { expect, test } from "vitest";

import NeonDrive from "../NeonDrive.svelte";
import { installTheme, startVizFeed } from "./viz-feed";
import { grab } from "./viz-shots";

const OUT = "zeppelin-shakedown";
const W = 960;
const H = 560;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pressZ = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));

/** Mean of the red channel minus blue over the top half: how orange the sky is. */
function warmth(img: ImageData): number {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < img.height / 2; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      sum += img.data[i] - img.data[i + 2];
      n++;
    }
  }
  return sum / n;
}

/**
 * Where the airship is, as a fraction of the frame: the middle of what changed in
 * the top fifth of the sky between a frame without it and one with it. Twinkling
 * stars change too, but a hull is hundreds of pixels to their few.
 */
function find(before: ImageData, after: ImageData): [number, number] {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < after.height * 0.2; y++) {
    for (let x = 0; x < after.width; x++) {
      const i = (y * after.width + x) * 4;
      const d =
        Math.abs(after.data[i] - before.data[i]) +
        Math.abs(after.data[i + 1] - before.data[i + 1]) +
        Math.abs(after.data[i + 2] - before.data[i + 2]);
      if (d < 40) continue;
      sx += x;
      sy += y;
      n++;
    }
  }
  return [sx / n / after.width, sy / n / after.height];
}

for (const weather of ["clear", "storm"]) {
  test(
    `airships cross, and one burns and comes down (${weather})`,
    { timeout: 120000 },
    async () => {
      await page.viewport(W, H);
      installTheme("dark");
      history.replaceState(null, "", `?weather=${weather}`);
      const feed = startVizFeed({ jitter: 1 });
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;overflow:hidden;background:#000";
      document.body.appendChild(host);
      const app = mount(NeonDrive, { target: host, props: { active: true } });
      const canvas = host.querySelector("canvas")!;
      const loc = (page as unknown as { elementLocator: (e: Element) => unknown }).elementLocator(
        host,
      );
      const shot = (name: string) => grab(loc, `${OUT}/${weather}-${name}.png`);

      await sleep(1500);
      const before = await shot("before");
      pressZ();
      // Eight seconds in it is clear of the right edge, about where one that is
      // going to burn catches.
      let last = before;
      for (let i = 0; i < 8; i++) {
        await sleep(1000);
        last = await shot(`fly-${i}`);
      }
      const [fx, fy] = find(before, last);
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", { clientX: fx * W, clientY: fy * H, bubbles: true }),
      );
      const burn: ImageData[] = [];
      for (let i = 0; i < 16; i++) {
        await sleep(300);
        burn.push(await shot(`burn-${String(i).padStart(2, "0")}`));
      }
      // A fleet: more than the sky holds, which it caps.
      for (let i = 0; i < 6; i++) pressZ();
      for (let i = 0; i < 6; i++) {
        await sleep(1500);
        await shot(`fleet-${i}`);
      }

      unmount(app);
      host.remove();
      feed.stop();
      history.replaceState(null, "", "?");

      // The touch found it, and the fire lights the sky: some frame of the burn is
      // warmer than the sky was.
      expect(Math.max(...burn.map(warmth))).toBeGreaterThan(warmth(before) + 2);
    },
  );
}
