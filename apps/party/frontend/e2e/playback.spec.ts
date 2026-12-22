import { type BrowserContext, expect, type Page, test } from "@playwright/test";

// Shared, worklet-level assertion + the /api/file mock live with @scene/player
// (same guard the tracker uses; both apps embed the same worklet).
import {
  expectPlaybackAdvances,
  mockModuleFile,
} from "../../../../packages/player/testing/playback-smoke";

// End-to-end playback guard for party: real built SPA + real vendored WASM
// worklet in a real browser, backend mocked. Party reaches playback through a
// different UI than the tracker (party → compo → music entry), but the engine
// and the assertion are identical — this is the shared-spec reuse in action.
const SLUG = "test-party";

// One music competition entry the catalog will show, wired to the fixture bytes.
const musicProd = {
  id: "p1",
  category: "Music",
  compo: "Music",
  platform: "amiga",
  medium: "music",
  rank: 1,
  group: "Testers",
  title: "Test Song",
  points: 100,
  primary_hash: "testhash",
  primary_kind: "music",
  primary_filename: "test.xm",
  n_files: 1,
  order: 0,
};
const secondProd = {
  ...musicProd,
  id: "p2",
  rank: 2,
  title: "Other Song",
  primary_hash: "otherhash",
};

/** Mock the backend, open the party and expand its music compo. */
async function openMusicCompo(context: BrowserContext, page: Page) {
  await mockModuleFile(context);
  await context.route("**/status", (route) =>
    route.fulfill({
      json: {
        service: "party",
        version: "e2e",
        db_healthy: true,
        file_count: 1,
        production_count: 1,
        party_count: 1,
        root: null,
        kiosk: false,
        scanning: false,
        scan_total: 0,
        scan_processed: 0,
        scan_hashed: 0,
      },
    }),
  );
  await context.route("**/api/parties", (route) => route.fulfill({ json: { parties: [] } }));
  await context.route("**/api/parties/*/productions", (route) =>
    route.fulfill({
      json: {
        productions: [musicProd, secondProd],
        kickstart_url: null,
        kickstart_a500_url: null,
        kickstart_a4000_url: null,
      },
    }),
  );
  await context.route("**/api/production/*", (route) => {
    const prod = route.request().url().endsWith("/p2") ? secondProd : musicProd;
    return route.fulfill({
      json: {
        production: { ...prod, party_slug: SLUG, primary_rel: "test.xm" },
        files: [
          {
            hash: prod.primary_hash,
            rel_path: "test.xm",
            filename: "test.xm",
            ext: "xm",
            kind: "music",
            mime: "audio/x-mod",
            size: 6279,
          },
        ],
        meta: null,
      },
    });
  });
  await context.route("**/api/meta/*", (route) => route.fulfill({ status: 204, body: "" }));

  await page.goto(`/${SLUG}`);

  // The compo cards start collapsed.
  await page.locator("button.cathead").first().click();
}

const song = (page: Page, name: RegExp) => page.locator(".catalog").getByRole("button", { name });
const play = (page: Page) => page.getByRole("button", { name: "play", exact: true });
const pause = (page: Page) => page.getByRole("button", { name: "pause", exact: true });
const clock = (page: Page) => page.getByTestId("transport-time");

test("plays a music production: decodes and the transport clock advances", async ({
  context,
  page,
}) => {
  await openMusicCompo(context, page);
  await song(page, /Test Song/).click();
  await play(page).click();
  await expectPlaybackAdvances(page);
});

test("selecting a song waits for play, whether the last one was playing or paused", async ({
  context,
  page,
}) => {
  await openMusicCompo(context, page);
  await song(page, /Test Song/).click();
  await expect(play(page)).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(clock(page)).toHaveText(/^0:00/);

  await play(page).click();
  await expectPlaybackAdvances(page);
  await song(page, /Other Song/).click();
  await expect(play(page)).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(clock(page)).toHaveText(/^0:00/);

  await play(page).click();
  await expectPlaybackAdvances(page);
  await pause(page).click();
  await song(page, /Test Song/).click();
  await expect(clock(page)).toHaveText(/^0:00/);

  // One press starts it, and the icon agrees with the audio.
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await expectPlaybackAdvances(page);
});

test("the bar steps through the category, without shuffle or a view button for the open song", async ({
  context,
  page,
}) => {
  await openMusicCompo(context, page);
  await song(page, /Test Song/).click();
  await expect(play(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "previous", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "next", exact: true })).toBeEnabled();
  for (const name of ["shuffle", "open player view"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
});

test("playing runs on down the category, and the view follows", async ({ context, page }) => {
  // A stored shuffle preference must not reorder the category.
  await page.addInitScript(() => localStorage.setItem("player:shuffle", "1"));
  await openMusicCompo(context, page);
  const title = page.locator(".detail h2");
  await song(page, /Test Song/).click();
  await play(page).click();
  await expectPlaybackAdvances(page);

  // Seek to the end; the next song down starts by itself.
  const seek = page.getByRole("slider", { name: "seek" });
  const box = (await seek.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.98, box.y + box.height / 2);
  await expect(title).toHaveText("Other Song", { timeout: 15_000 });
  await expect(pause(page)).toBeVisible();
  await expectPlaybackAdvances(page);
  await expect(page.getByRole("button", { name: "next", exact: true })).toBeDisabled();

  await page.getByRole("button", { name: "previous", exact: true }).click();
  await expect(title).toHaveText("Test Song");
  await expect(pause(page)).toBeVisible();
});
