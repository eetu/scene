# scene — demoscene archive players (monorepo)

A monorepo for the scene-archive apps. Each app is a sibling-app (Rust axum
backend embedding a Svelte SPA); shared frontend code lives in `packages/*`.
Siblings: deploy via `../raspi`; media sidecar pattern from `../scribe`.

## Layout

```text
packages/        shared FRONTEND libs (yarn workspace members, source-only)
  player/          @scene/player  — libopenmpt (chiptune3) engine + store + transport UI
  design/          @scene/design  — halo tokens, fonts, theme store
crates/          shared BACKEND libs (cargo workspace members)
  scene-backend/   error/auth/CSP/SPA/scan plumbing shared by the app backends
apps/
  tracker/         MOD/tracker-music player
    backend/         tracker-backend (cargo member)
    frontend/        SvelteKit SPA (yarn member, deps @scene/*)
    integration/     spawned-binary integration crate
  party/           multi-party demoparty archive player
    backend/         party-backend (cargo member)
    frontend/        SvelteKit SPA (yarn member, deps @scene/*)
    parties/         editable copies of per-party config (compos + scraped
                     results); canonical home is each party folder's `.party.json`
                     in the data tree, which the backend reads at runtime
services/
  transcoder/      scene-transcoder — Rust axum ffmpeg sidecar for party media
                   (cargo member). Separate runtime; reached over loopback HTTP
                   with a bearer token.
Cargo.toml         one Rust workspace (all backends + integration + transcoder)
package.json       one yarn workspace (packages/* + apps/*/frontend)
justfile           task runner — `just dev party`, `just build`, `just lint`
```

## Conventions

- **Two workspaces, one repo.** Frontends → yarn (Berry, node-modules linker,
  vendored `.yarn/releases`). Backends → cargo workspace sharing
  `[workspace.dependencies]`, one `Cargo.lock`, one `target/`.
- **Shared packages export raw source** (`.svelte`/`.ts`); the consuming app's
  Vite transpiles them. No build step in `packages/*`. Import as `@scene/player`,
  `@scene/design`.
- **The transcoder is a separate runtime, reached only over loopback HTTP** (the
  party backend stays a clean scratch binary; ffmpeg lives behind the wall). It's
  a Rust crate in the workspace but ships as its own image (alpine + ffmpeg, like
  `../scribe`'s `press`) / native binary on `../mini`. One image per service.
- **Sprites are dab files: edit them in dab.** `packages/player/src/sprites/`
  is read through `@anarkisti/dab/core`; `just dev tracker` serves the editor
  at `/__dab/` and dab's MCP on `:3061`. No reader or editor of our own.
- **The frontend↔backend seam** is per app: SPA builds to `dist/`, the backend
  serves it with an SPA fallback; dev uses Vite's proxy for `/api`+`/status`.
  Manual type sharing (Rust `Serialize` ↔ hand-written TS), no codegen.

## Working on this repo

- `just dev party` / `just dev tracker` — whole service together: backend
  (bacon, auto-reloads on src + `.env`) + frontend (vite) + sidecars (party's
  transcoder). Per-component instead: `cd backend && bacon` (TUI), `yarn dev`,
  `uv run …` for a Python sidecar.
- `just build` — all frontends + the whole rust workspace.
- `just lint` — yarn lint/format + cargo clippy (whole workspace).
- Backend dev needs each app's `backend/.env` (see `backend/.env.example`);
  `PARTY_OPEN=1` / `DEV_AUTH` bypass forward-auth locally.

## Performance-testing Amiga demos

- **Count the pictures a demo draws, not the emulator's fps.** `getFrameNum()`
  counts emulated frames: ZIF reads a steady 50 while its heavy 3D part draws
  about 4 new pictures a second.
- To count them, hash the pixels of every frame the core uploads (wrap WebGL
  `texImage2D` / `texSubImage2D`) and count the changes per second.
- Report both numbers. Emulated fps below 50 means the demo runs slow; few
  pictures at 50 means the emulated CPU is too slow for the demo.
- Compare the same scene, matched by screenshot, and measure past the titles. A
  faster emulated CPU reaches scenes earlier, so neither time nor frame number
  lines two runs up.
- Run one measurement at a time, as parallel runs share the CPU.

## Out of scope

- Monorepo build daemons (Turborepo/Nx/Bazel) — plain workspaces + justfile.
- Cross-app runtime coupling: apps share UI code, not databases or services.
