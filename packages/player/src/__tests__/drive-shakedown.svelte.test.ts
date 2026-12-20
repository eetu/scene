// Film the drive: a few seconds of it playing, pausing (its door opening) and playing on
// (its door shutting), at two pane shapes; each mood; an airship crossing and burning; rain
// while it drives and once it has stopped. The frames land in drive-shakedown/ to be looked at.
import { mount, unmount } from "svelte";
import { expect, test } from "vitest";
import { page } from "vitest/browser";

import Drive from "../Drive.svelte";
import { MOODS } from "../drive/world";
import { installTheme, startVizFeed } from "./viz-feed";
import { grab } from "./viz-shots";

const OUT = "drive-shakedown";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const [name, w, h] of [
  ["wide", 1280, 480],
  ["pane", 960, 560],
] as const) {
  test(`the drive plays (${name})`, { timeout: 60000 }, async () => {
    await page.viewport(w, h);
    installTheme("dark");
    const feed = startVizFeed({ jitter: 1 });
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;inset:0;overflow:hidden;background:#000";
    document.body.appendChild(host);
    const props = $state({ active: true });
    const app = mount(Drive, { target: host, props });
    const loc = (page as unknown as { elementLocator: (e: Element) => unknown }).elementLocator(
      host,
    );
    const shot = (n: string) => grab(loc, `${OUT}/${name}-${n}.png`);

    await sleep(1500);
    const first = await shot("0");
    for (let i = 1; i < 4; i++) {
      await sleep(700);
      await shot(String(i));
    }
    props.active = false;
    await sleep(600);
    await shot("braking");
    await sleep(2400);
    await shot("parked");
    props.active = true;
    await sleep(150);
    await shot("shutting");
    feed.stop();
    unmount(app);
    host.remove();

    // Something is drawn: not a blank frame.
    let lit = 0;
    for (let i = 0; i < first.data.length; i += 4) {
      if (first.data[i] + first.data[i + 1] + first.data[i + 2] > 60) lit++;
    }
    expect(lit / (first.data.length / 4)).toBeGreaterThan(0.05);
  });
}

// Each mood pinned through the address, a couple of seconds into a drive.
test("the drive's moods", { timeout: 60000 }, async () => {
  await page.viewport(960, 420);
  installTheme("dark");
  const feed = startVizFeed({ jitter: 1 });
  for (const mood of MOODS) {
    window.history.replaceState(null, "", `?weather=${mood}`);
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;inset:0;overflow:hidden;background:#000";
    document.body.appendChild(host);
    const app = mount(Drive, { target: host, props: { active: true } });
    const loc = (page as unknown as { elementLocator: (e: Element) => unknown }).elementLocator(
      host,
    );
    await sleep(2500);
    await grab(loc, `${OUT}/mood-${mood}.png`);
    unmount(app);
    host.remove();
  }
  window.history.replaceState(null, "", "?");
  feed.stop();
});

// An airship set to burn as it crosses, on a clear night: a frame every 2 s of its 30.
test("the drive's airship burns", { timeout: 90000 }, async () => {
  await page.viewport(960, 420);
  installTheme("dark");
  const feed = startVizFeed({ jitter: 1 });
  window.history.replaceState(null, "", "?zeppelin=burn&weather=clear");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;overflow:hidden;background:#000";
  document.body.appendChild(host);
  const app = mount(Drive, { target: host, props: { active: true } });
  const loc = (page as unknown as { elementLocator: (e: Element) => unknown }).elementLocator(host);
  for (let i = 0; i < 16; i++) {
    await sleep(2000);
    await grab(loc, `${OUT}/zep-${String(i).padStart(2, "0")}.png`);
  }
  unmount(app);
  host.remove();
  window.history.replaceState(null, "", "?");
  feed.stop();
});

// A storm while the car drives (the rain slanting) and once it has stopped (upright).
test("the drive's rain, moving and stopped", { timeout: 60000 }, async () => {
  await page.viewport(960, 420);
  installTheme("dark");
  const feed = startVizFeed({ jitter: 1 });
  window.history.replaceState(null, "", "?weather=storm");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;overflow:hidden;background:#000";
  document.body.appendChild(host);
  const props = $state({ active: true });
  const app = mount(Drive, { target: host, props });
  const loc = (page as unknown as { elementLocator: (e: Element) => unknown }).elementLocator(host);
  await sleep(2500);
  for (let i = 0; i < 4; i++) {
    await sleep(400);
    await grab(loc, `${OUT}/rain-moving-${i}.png`);
  }
  props.active = false;
  await sleep(4500);
  await grab(loc, `${OUT}/rain-stopped.png`);
  unmount(app);
  host.remove();
  window.history.replaceState(null, "", "?");
  feed.stop();
});
