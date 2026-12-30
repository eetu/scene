import { type BrowserContext, expect, type Page, test } from "@playwright/test";

// The graphics viewer: stepping through a category, its tools drawer, and the
// file list's context menu. Backend mocked; three entries, all in one compo.
const SLUG = "test-party";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A black one-bit BMP. */
function bmp(width: number, height: number): Buffer {
  const stride = Math.ceil(width / 32) * 4;
  const b = Buffer.alloc(62 + stride * height);
  b.write("BM");
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(62, 10); // where the pixels start
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(width, 18);
  b.writeInt32LE(height, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(1, 28); // bits per pixel
  return b;
}

const prods = ["One", "Two", "Three"].map((title, i) => ({
  id: `g${i + 1}`,
  category: "Graphics",
  compo: "Graphics",
  platform: "na",
  medium: "graphics",
  rank: i + 1,
  group: null,
  title,
  points: null,
  primary_hash: `hash${i + 1}`,
  primary_kind: "image",
  primary_filename: `${title}.png`,
  n_files: 2,
  order: 0,
}));

const imageFile = (hash: string, name: string) => ({
  hash,
  rel_path: `gfx/${name}`,
  filename: name,
  ext: "png",
  kind: "image",
  mime: "image/png",
  size: PNG.length,
});

/** `slow` holds a picture back, by hash, as the transcoder does on a first view;
 *  `body` is what every picture is; `entries` is the party. */
async function openPicture(
  context: BrowserContext,
  page: Page,
  {
    slow = {},
    body = PNG,
    entries = prods,
  }: { slow?: Record<string, Promise<void>>; body?: Buffer; entries?: typeof prods } = {},
) {
  const requested: string[] = [];
  await context.route("**/api/file/*", async (r) => {
    const hash = r.request().url().split("/").pop()!;
    requested.push(hash);
    await slow[hash];
    await r.fulfill({ contentType: "application/octet-stream", body });
  });
  await context.route("**/api/parties/*/productions", (r) =>
    r.fulfill({
      json: {
        productions: entries,
        kickstart_url: null,
        kickstart_a500_url: null,
        kickstart_a4000_url: null,
      },
    }),
  );
  await context.route("**/api/production/*", async (r) => {
    const prod = prods.find((p) => r.request().url().endsWith(`/${p.id}`))!;
    await new Promise((done) => setTimeout(done, 150)); // a visible gap between entries
    await r.fulfill({
      json: {
        production: { ...prod, party_slug: SLUG, primary_rel: null },
        files: [
          imageFile(prod.primary_hash, prod.primary_filename),
          imageFile(`${prod.primary_hash}wip`, `${prod.title}-wip.png`),
        ],
        meta: null,
      },
    });
  });
  await page.goto(`/${SLUG}?p=g1`);
  await expect(picture(page)).toHaveAttribute("alt", "One.png");
  return requested;
}

function gate() {
  let open = () => {};
  const until = new Promise<void>((done) => (open = done));
  return { until, open };
}

const viewer = (page: Page) => page.getByRole("group", { name: "image viewer" });
/** The one on show; its neighbours in the strip are hidden from assistive tech. */
const picture = (page: Page) => viewer(page).getByRole("img");
const strip = (page: Page) => viewer(page).locator(".strip");
/** How many pictures into the category the strip is scrolled. */
const position = (page: Page) =>
  strip(page).evaluate((el) => (el.scrollLeft / el.scrollWidth) * el.children.length);
const tools = (page: Page) => page.getByRole("toolbar", { name: "image tools" });

test("arrow keys and the drawer step through the category, stopping at its ends", async ({
  context,
  page,
}) => {
  await openPicture(context, page);
  await page.keyboard.press("ArrowRight");
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
  await expect(page).toHaveURL(/p=g2/);

  await viewer(page).hover();
  await expect(tools(page)).toBeInViewport({ ratio: 0.9 });
  await tools(page).getByRole("button", { name: "next image" }).click();
  await expect(picture(page)).toHaveAttribute("alt", "Three.png");
  await expect(tools(page)).toContainText("3 / 3");
  await expect(tools(page).getByRole("button", { name: "next image" })).toBeDisabled();

  await page.keyboard.press("ArrowLeft");
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
});

test("a category's only entry steps through its own pictures", async ({ context, page }) => {
  await openPicture(context, page, { entries: prods.slice(0, 1) });
  await page.keyboard.press("ArrowRight");
  await expect(picture(page)).toHaveAttribute("alt", "One-wip.png");
  await expect(page).toHaveURL(/f=.*One-wip/);
  await expect(tools(page)).toContainText("2 / 2");
  await expect(tools(page).getByRole("button", { name: "next image" })).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await expect(picture(page)).toHaveAttribute("alt", "One.png");
});

test("quick presses add up, and the URL gets only the last picture", async ({ context, page }) => {
  await openPicture(context, page);
  const visited: string[] = [];
  page.on("framenavigated", (f) => visited.push(new URL(f.url()).searchParams.get("p") ?? ""));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/p=g3/);
  await expect(picture(page)).toHaveAttribute("alt", "Three.png");
  expect(visited).toEqual(["g3"]);
});

test("a sideways push on a trackpad moves one picture on", async ({ context, page }) => {
  await openPicture(context, page);
  await picture(page).hover();
  const { width } = (await viewer(page).boundingBox())!;
  await page.mouse.wheel(width * 0.7, 0);
  await expect(page).toHaveURL(/p=g2/);
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
});

test("a pick from the catalog shows at once, without sliding past the rest", async ({
  context,
  page,
}) => {
  await openPicture(context, page);
  await page.evaluate(() => {
    const el = document.querySelector(".strip")!;
    const seen = ((window as unknown as { seen: number[] }).seen = [] as number[]);
    el.addEventListener("scroll", () =>
      seen.push((el.scrollLeft / el.scrollWidth) * el.children.length),
    );
  });
  await page.getByRole("button", { name: /Three/ }).click();
  await expect(picture(page)).toHaveAttribute("alt", "Three.png");
  await expect(page).toHaveURL(/p=g3/);
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  for (const at of seen) expect(at).toBeCloseTo(2, 1);
});

test("the strip keeps its place through a resize and fullscreen", async ({ context, page }) => {
  await openPicture(context, page);
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/p=g2/);
  for (const [width, height] of [
    [1600, 900],
    [700, 800],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300); // for the browser to lose the place, if it will
    expect(await position(page)).toBeCloseTo(1, 2);
  }
  for (const on of [true, false]) {
    await page.keyboard.press("f");
    await expect(viewer(page)).toHaveClass(on ? /\bfs\b/ : /^(?!.*\bfs\b)/);
    await page.waitForTimeout(300);
    expect(await position(page)).toBeCloseTo(1, 2);
  }
  await expect(page).toHaveURL(/p=g2/);
});

test("the next pictures load ahead, once each", async ({ context, page }) => {
  const requested = await openPicture(context, page);
  await expect.poll(() => requested).toEqual(["hash1", "hash2", "hash3"]);
  await page.keyboard.press("ArrowRight");
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
  await page.keyboard.press("ArrowRight");
  await expect(picture(page)).toHaveAttribute("alt", "Three.png");
  await expect(viewer(page)).toHaveAttribute("aria-busy", "false");
  expect(requested.filter((h) => h !== "hash1")).toEqual(["hash2", "hash3"]);
});

test("a slow picture clears the old one away, and is asked for once", async ({ context, page }) => {
  const second = gate();
  const requested = await openPicture(context, page, { slow: { hash2: second.until } });
  await expect.poll(() => requested).toEqual(["hash1", "hash2"]); // already on its way
  await page.keyboard.press("ArrowRight");
  await expect(viewer(page).getByRole("status")).toHaveText("loading…");
  await expect(picture(page)).toHaveCSS("opacity", "0", { timeout: 1000 });
  await page.screenshot({ path: test.info().outputPath("loading.png") });

  second.open();
  await expect(picture(page)).toHaveCSS("opacity", "1");
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
  await expect(viewer(page).getByRole("status")).toHaveCount(0);
  expect(requested.filter((h) => h === "hash2")).toHaveLength(1);
});

test("a 320x200 picture fills a 4:3 shape, in the pane and in fullscreen", async ({
  context,
  page,
}) => {
  await openPicture(context, page, { body: bmp(320, 200) });
  const shape = async () => {
    const { width, height } = (await picture(page).boundingBox())!;
    return width / height;
  };
  await expect.poll(shape).toBeCloseTo(4 / 3, 2);
  await page.keyboard.press("f");
  await expect(viewer(page)).toHaveClass(/\bfs\b/);
  await expect.poll(shape).toBeCloseTo(4 / 3, 2);
  const [pic, stage] = [await picture(page).boundingBox(), await viewer(page).boundingBox()];
  expect(pic!.height).toBeCloseTo(stage!.height, 0); // the window is wider than 4:3
});

test("the drawer slides away when the pointer rests", async ({ context, page }) => {
  await openPicture(context, page);
  await picture(page).hover();
  await expect(tools(page)).toBeInViewport({ ratio: 0.9 });
  await expect(tools(page)).not.toBeInViewport({ timeout: 6000 });
});

test("fullscreen stays open while stepping", async ({ context, page }) => {
  await openPicture(context, page);
  await page.keyboard.press("f");
  await expect(viewer(page)).toHaveClass(/\bfs\b/);
  await page.keyboard.press("ArrowRight");
  await expect(picture(page)).toHaveAttribute("alt", "Two.png");
  await expect(viewer(page)).toHaveClass(/\bfs\b/);
  await page.keyboard.press("f");
  await expect(viewer(page)).not.toHaveClass(/\bfs\b/);
});

test("the file list's context menu downloads without opening the file", async ({
  context,
  page,
}) => {
  await openPicture(context, page);
  const row = page.locator(".listpane").getByRole("button", { name: /One-wip/ });
  await row.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "One-wip.png" });
  await expect(menu).toBeVisible();
  await expect(picture(page)).toHaveAttribute("alt", "One.png");

  const download = page.waitForEvent("download");
  await menu.getByRole("menuitem", { name: /Download/ }).click();
  expect((await download).suggestedFilename()).toBe("One-wip.png");
  await expect(menu).toHaveCount(0);

  await row.click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  /** A finger, as the browser's own scrolling sees it. Chromium only. */
  async function finger(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    const { x, y, width, height } = (await viewer(page).boundingBox())!;
    const from = { x: x + width * 0.8, y: y + height / 2 };
    const send = (type: "touchStart" | "touchMove" | "touchEnd", dx = 0) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: from.x + dx, y: from.y }],
      });
    return {
      down: () => send("touchStart"),
      async drag(dx: number) {
        for (let i = 1; i <= 10; i++) {
          await send("touchMove", (dx * i) / 10);
          await page.waitForTimeout(16);
        }
      },
      up: () => send("touchEnd"),
    };
  }

  test("the picture follows a finger, and falls back from a short drag", async ({
    context,
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Playwright can only drag a finger in Chromium");
    await openPicture(context, page);
    const touch = await finger(page);
    await touch.down();
    await touch.drag(-120);
    const held = await position(page);
    expect(held).toBeGreaterThan(0.15);
    expect(held).toBeLessThan(0.45);
    await page.screenshot({ path: test.info().outputPath("phone-drag.png") });
    await page.waitForTimeout(300); // at rest, so that letting go isn't a flick
    await expect(page).toHaveURL(/p=g1/);
    await touch.up();
    await expect.poll(() => position(page)).toBeCloseTo(0, 2);

    await touch.down();
    await touch.drag(-220);
    await touch.up();
    await expect(page).toHaveURL(/p=g2/);
    await expect(picture(page)).toHaveAttribute("alt", "Two.png");
    expect(await position(page)).toBeCloseTo(1, 2);
  });

  test("the strip is locked while the page is zoomed in", async ({
    context,
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Playwright can only zoom the page in Chromium");
    await openPicture(context, page);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect(strip(page)).toHaveCSS("overflow-x", "hidden");

    await expect(tools(page)).not.toBeInViewport({ timeout: 6000 });
    // A tap while looking around. Synthetic: Playwright's own hangs when zoomed.
    await picture(page).dispatchEvent("pointerdown", { bubbles: true, pointerType: "touch" });
    await picture(page).dispatchEvent("click");
    await expect(viewer(page)).toHaveClass(/\bshown\b/);
    await page.waitForTimeout(300); // for fullscreen to open, if it will
    await expect(viewer(page)).not.toHaveClass(/\bfs\b/);

    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await expect(strip(page)).toHaveCSS("overflow-x", "auto");
  });

  test("a hold on a file opens its menu", async ({ context, page }) => {
    await openPicture(context, page);
    // Synthetic pointers: Playwright's touchscreen can only tap.
    const row = page.locator(".listpane .list button").first();
    const init = {
      bubbles: true,
      pointerType: "touch",
      isPrimary: true,
      clientX: 60,
      clientY: 200,
    };
    await row.dispatchEvent("pointerdown", init);
    await page.waitForTimeout(700);
    await row.dispatchEvent("pointerup", init);
    await expect(page.getByRole("menuitem", { name: /Download/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("phone-menu.png") });
  });

  for (const [where, native] of [
    ["fullscreen", true],
    ["the viewport overlay an iPhone gets", false],
  ] as const) {
    test(`a tap opens ${where}, and more taps toggle the drawer`, async ({ context, page }) => {
      if (!native) {
        await page.addInitScript(() => {
          Object.assign(Element.prototype, { requestFullscreen: undefined });
        });
      }
      await openPicture(context, page);
      await expect(tools(page)).not.toBeInViewport({ timeout: 6000 });
      await picture(page).tap();
      await expect(viewer(page)).toHaveClass(native ? /\bfs\b/ : /\bpseudo\b/);
      await expect(tools(page)).toBeInViewport({ ratio: 0.9 });
      await page.screenshot({ path: test.info().outputPath("phone-drawer.png") });
      await picture(page).tap();
      await expect(tools(page)).not.toBeInViewport({ timeout: 1000 });
      await expect(viewer(page)).toHaveClass(/\bfs\b/);
      await picture(page).tap();
      await tools(page).getByRole("button", { name: "exit fullscreen" }).tap();
      await expect(viewer(page)).not.toHaveClass(/\bfs\b/);
    });
  }
});
