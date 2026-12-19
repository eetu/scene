import { svelte } from "@sveltejs/vite-plugin-svelte";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// @scene/player ships source-only (apps transpile it); this config exists only
// for its own tests. Same split as the apps (see the testing skill):
//   unit    — *.test.ts        → node (pure logic)
//   browser — *.svelte.test.ts → real headless chromium (component render,
//                                 WebGL shader compile — needs a real GL context)
//   visual  — the screenshot suites, EXCLUDED from `yarn test` (see VISUAL below)
// A factory, not a shared constant: vitest names each browser instance in place
// (`<project> (chromium)`), so handing the same instance object to two projects
// makes the second collide with the name the first was given — and bare
// `vitest run` dies at startup with "project name browser (chromium) was
// already defined" before a single test loads.
const browser = () => ({
  enabled: true,
  headless: true,
  provider: playwright(),
  instances: [{ browser: "chromium" as const }],
});

// The screenshot suites: they render whole visualisers and capture frames. Kept OUT of
// the default `yarn test`, and therefore out of CI, on purpose.
//
// They need a GPU to mean anything. On a CI runner falling back to software WebGL they
// took 300–500 seconds apiece, blew their own timeouts, starved unrelated 15-second
// tests into failing, and threw unhandled "ResizeObserver loop completed with
// undelivered notifications" from mounting and unmounting scenes in quick succession —
// a red build that said nothing about the code. Their value is in being LOOKED at while
// working on an effect, which is exactly what CI cannot do.
//
// Run them with `yarn test:visual` (frames land in src/__tests__/viz-gallery/ and crt/).
const VISUAL = [
  "src/__tests__/viz-gallery.svelte.test.ts",
  "src/__tests__/crt.svelte.test.ts",
  "src/__tests__/crt-order.svelte.test.ts",
  "src/__tests__/crt-element-mode.svelte.test.ts",
  "src/__tests__/viz-layout.svelte.test.ts",
  "src/__tests__/nixie-shakedown.svelte.test.ts",
  "src/__tests__/drive-shakedown.svelte.test.ts",
  "src/__tests__/zeppelin-shakedown.svelte.test.ts",
  "src/__tests__/dancer-readout.svelte.test.ts",
  "src/__tests__/flip-dot-shakedown.svelte.test.ts",
  "src/__tests__/split-flap-shakedown.svelte.test.ts",
  "src/__tests__/vfd-shakedown.svelte.test.ts",
  "src/__tests__/vfd-plate.svelte.test.ts",
  "src/__tests__/hifi-deck.svelte.test.ts",
  "src/__tests__/scroller-board.svelte.test.ts",
  "src/__tests__/flip-board.svelte.test.ts",
  "src/__tests__/board-departures.svelte.test.ts",
];

export default defineConfig({
  plugins: [svelte()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.{test,spec}.{js,ts}"],
          exclude: ["src/**/*.svelte.{test,spec}.{js,ts}"],
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          include: ["src/**/*.svelte.{test,spec}.{js,ts}"],
          exclude: VISUAL,
          browser: browser(),
        },
      },
      {
        extends: true,
        test: {
          name: "visual",
          include: VISUAL,
          browser: browser(),
        },
      },
    ],
  },
});
