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
 *  `body` is what every picture is. */
async function openPicture(
  context: BrowserContext,
  page: Page,
  { slow = {}, body = PNG }: { slow?: Record<string, Promise<void>>; body?: Buffer } = {},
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
        productions: prods,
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
const picture = (page: Page) => viewer(page).locator("img");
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

  /** Synthetic touch pointers: Playwright's touchscreen can only tap. */
  async function drag(page: Page, selector: string, dx: number, holdMs = 0) {
    await page
      .locator(selector)
      .first()
      .evaluate(
        async (el, { dx, holdMs }) => {
          const box = el.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const fire = (type: string, at: number) =>
            el.dispatchEvent(
              new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                pointerType: "touch",
                isPrimary: true,
                clientX: at,
                clientY: y,
              }),
            );
          fire("pointerdown", x);
          for (let i = 1; i <= 10; i++) if (dx) fire("pointermove", x + (dx * i) / 10);
          if (holdMs) await new Promise((done) => setTimeout(done, holdMs));
          fire("pointerup", x + dx);
        },
        { dx, holdMs },
      );
  }

  test("a swipe steps one picture, and a hold opens the file menu", async ({ context, page }) => {
    await openPicture(context, page);
    await drag(page, ".stage", -250);
    await expect(picture(page)).toHaveAttribute("alt", "Two.png");
    await page.waitForTimeout(500);
    await expect(picture(page)).toHaveAttribute("alt", "Two.png");
    await drag(page, ".stage", 120);
    await expect(picture(page)).toHaveAttribute("alt", "One.png");

    await drag(page, ".listpane .list button", 0, 700);
    await expect(page.getByRole("menuitem", { name: /Download/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("phone-menu.png") });
  });

  test("a tap brings up the drawer and another puts it away", async ({ context, page }) => {
    await openPicture(context, page);
    await expect(tools(page)).not.toBeInViewport({ timeout: 6000 });
    await picture(page).tap();
    await expect(tools(page)).toBeInViewport({ ratio: 0.9 });
    await page.screenshot({ path: test.info().outputPath("phone-drawer.png") });
    await picture(page).tap();
    await expect(tools(page)).not.toBeInViewport({ timeout: 1000 });
  });
});
