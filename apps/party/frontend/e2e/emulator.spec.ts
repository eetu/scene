import { expect, test } from "@playwright/test";

// Boots the real vendored PUAE core on a blank disk. No Kickstart: the core falls
// back to its built-in AROS.
const SLUG = "test-party";
const FILE = "Demo (AGA)(040).hdf";
const prod = {
  id: "d1",
  category: "Demo",
  compo: "Demo",
  platform: "amiga",
  medium: "demo",
  rank: 1,
  group: null,
  title: "Test Demo",
  points: null,
  primary_hash: "diskhash",
  primary_kind: "diskimage",
  primary_filename: FILE,
  n_files: 1,
  order: 0,
};

type Emulator = {
  on: (event: string, cb: (fs: { open: (...args: unknown[]) => unknown }) => void) => void;
  gameManager?: { getFrameNum: () => number };
};
type EmuWindow = { EJS_emulator?: Emulator; opened?: string[] };

test("an Amiga demo runs with the MMU off", async ({ context, page }) => {
  await context.route("**/status", (route) => route.fulfill({ json: { service: "party" } }));
  await context.route("**/api/parties", (route) => route.fulfill({ json: { parties: [] } }));
  await context.route("**/api/parties/*/productions", (route) =>
    route.fulfill({
      json: {
        productions: [prod],
        kickstart_url: null,
        kickstart_a500_url: null,
        kickstart_a4000_url: null,
      },
    }),
  );
  await context.route("**/api/production/*", (route) =>
    route.fulfill({
      json: {
        production: { ...prod, party_slug: SLUG, primary_rel: FILE },
        files: [
          {
            hash: "diskhash",
            rel_path: FILE,
            filename: FILE,
            ext: "hdf",
            kind: "diskimage",
            mime: "application/octet-stream",
            size: 1 << 20,
          },
        ],
        meta: null,
      },
    }),
  );
  await context.route("**/api/meta/*", (route) => route.fulfill({ status: 204, body: "" }));
  await context.route("**/api/file/**", (route) => route.fulfill({ body: Buffer.alloc(1 << 20) }));

  // WebKit sends requests past the mocks once the Kickstart service worker is up.
  // Playwright's own `serviceWorkers: "block"` leaves `ready` pending, and party
  // waits for that before it shows the launch button.
  await page.addInitScript(() => {
    navigator.serviceWorker.register = () => Promise.reject(new Error("refused"));
  });

  await page.goto(`/${SLUG}`);
  await page.locator("button.cathead").first().click();
  await page
    .locator(".catalog")
    .getByRole("button", { name: /Test Demo/ })
    .click();

  const launch = page.locator(".ejs_start_button");
  await expect(launch).toBeVisible();
  // Record what the core opens, not only what the page wrote: a renamed file or a
  // moved saves folder would leave the setting ignored.
  await page.evaluate(() => {
    const win = window as unknown as EmuWindow;
    win.opened = [];
    win.EJS_emulator?.on("saveDatabaseLoaded", (fs) => {
      const open = fs.open;
      fs.open = (...args) => {
        // flags: 0 is read-only
        if (typeof args[0] === "string" && !(Number(args[1]) & 3)) win.opened?.push(args[0]);
        return open.apply(fs, args);
      };
    });
  });
  await launch.click();

  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as EmuWindow).EJS_emulator?.gameManager?.getFrameNum() ?? 0,
        ),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(10);
  expect(await page.evaluate(() => (window as unknown as EmuWindow).opened)).toContainEqual(
    expect.stringMatching(/puae_libretro_global\.uae$/),
  );
});
