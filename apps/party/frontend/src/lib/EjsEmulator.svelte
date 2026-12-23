<script lang="ts">
  // EmulatorJS surface (self-hosted under /vendor/emulatorjs/) for C64 (vice)
  // and Amiga (puae). EmulatorJS shows its own themed "Start Game" button and
  // only downloads the core on that click, so it's already lazy + provides the
  // audio gesture — no separate launch button needed. We add Fullscreen + Stop.
  import "./emu-bar.css";

  import { Cpu, Maximize, Power, Sparkles, Trash2, Upload } from "@lucide/svelte";
  import { onDestroy, onMount, tick } from "svelte";

  import {
    crc32,
    ensureRomSW,
    KNOWN_ROMS,
    loadStoredRoms,
    removeRom,
    storeRom,
    userRomUrl,
  } from "./amigaRoms";
  import { autohideControls } from "./autohideControls";

  let {
    core,
    gameUrl,
    biosUrl,
    biosA500Url,
    biosA4000Url,
  }: {
    core: "c64" | "amiga";
    gameUrl: string;
    biosUrl?: string;
    /** A500 Kickstart 1.3 ROM — used instead of biosUrl for OCS/ECS disks. */
    biosA500Url?: string;
    /** A4000 Kickstart 3.1 ROM — used for (030)/(040) demos (an A4000/030|040).
     * It's a DIFFERENT ROM from the A1200 KS3.1; without it PUAE falls back to
     * AROS on the A4000 model and demos misbehave. */
    biosA4000Url?: string;
  } = $props();

  // Amiga disks tagged (A500)/(OCS)/(ECS) boot a 68000 + original chipset (see
  // the model block below); PUAE then needs the KS1.3 ROM, not the A1200 KS3.1.
  const amigaA500 = () => core === "amiga" && /\((?:a500|ocs|ecs)\)/i.test(gameUrl);
  // The AGA machine's default CPU, from the filename tag: (040)/(A4040) → an
  // A4000/040, (030)/(A4030) → an A4000/030, otherwise a stock A1200 68020. This is
  // only the DEFAULT — a per-demo user override (the CPU control) wins, see
  // effectiveCpu(). (A500/OCS/ECS is a different machine class; see amigaA500.)
  type AgaCpu = "020" | "030" | "040";
  const agaCpuTag = (): AgaCpu => {
    if (/\((?:040|a4040)\)/i.test(gameUrl)) return "040";
    if (/\((?:030|a4030)\)/i.test(gameUrl)) return "030";
    return "020";
  };
  // Per-demo CPU override (the CPU control), persisted keyed by the demo URL so it
  // sticks; null ⇒ follow the tag default above. The EFFECTIVE AGA CPU is the override
  // or that default — and null for the A500/OCS class (a 68000 machine; the CPU
  // control doesn't apply and cycle-exact timing is forced in launch()).
  const cpuKey = () => `party-ejs-cpu:${gameUrl}`;
  const readCpuOverride = (): AgaCpu | null => {
    try {
      const v = typeof localStorage === "undefined" ? null : localStorage.getItem(cpuKey());
      return v === "020" || v === "030" || v === "040" ? v : null;
    } catch {
      return null;
    }
  };
  let cpuOverride = $state<AgaCpu | null>(readCpuOverride());
  const effectiveCpu = (): AgaCpu | null => (amigaA500() ? null : (cpuOverride ?? agaCpuTag()));
  // The Kickstart the CURRENTLY-SELECTED machine needs: the exact PUAE ROM filename,
  // the server URL for it (undefined if the server doesn't ship it), and the expected
  // CRC/size for validating a user-supplied file. Keyed off the EFFECTIVE machine, so
  // switching to 030/040 asks for the A4000 ROM. PUAE reads the ROM by filename from
  // the emulator FS root, so a user ROM is injected there (see amigaRoms.ts).
  const neededRom = () => {
    if (core !== "amiga") return null;
    const cpu = effectiveCpu(); // null ⇒ A500/OCS class
    const name =
      cpu === null ? "kick34005.A500" : cpu === "020" ? "kick40068.A1200" : "kick40068.A4000";
    const backendUrl = cpu === null ? biosA500Url : cpu === "020" ? biosUrl : biosA4000Url;
    return { name, backendUrl, ...KNOWN_ROMS[name] };
  };
  // ROMs the visitor supplied in-browser (filename → bytes), loaded from IndexedDB
  // and served to EmulatorJS by a service worker (see amigaRoms.ts / launch()).
  let userRoms = $state<Record<string, Uint8Array>>({});
  let romError = $state<string | null>(null); // hard error (couldn't read the file)
  let romWarn = $state<string | null>(null); // soft note (ROM doesn't match — used anyway)
  // Show the upload control when the demo needs a ROM the server lacks and the user
  // hasn't provided it yet.
  const romMissing = () => {
    const r = neededRom();
    return !!r && !r.backendUrl && !userRoms[r.name];
  };
  const havingUserRom = () => {
    const r = neededRom();
    return !!r && !r.backendUrl && !!userRoms[r.name];
  };

  let host = $state<HTMLDivElement | null>(null);
  let error = $state<string | null>(null);
  // "Recommended settings" (on by default): ignore EmulatorJS's per-demo saved
  // settings and boot with the app defaults below — forgiving, so an accidental
  // setting that made a demo laggy doesn't stick. Toggle off to let your saved
  // settings apply/persist. The choice itself is stored globally (survives the
  // per-demo reset). See EJS_disableLocalStorage in launch().
  const FORCE_KEY = "party-ejs-force-defaults";
  const readForceDefaults = () =>
    typeof localStorage === "undefined" || localStorage.getItem(FORCE_KEY) !== "0";
  let forceDefaults = $state(readForceDefaults());
  // iOS Safari has no Fullscreen API on a <div>, so the real button no-ops; fall
  // back to a CSS "pseudo fullscreen" (fixed overlay), as the DOS surface does.
  let pseudoFs = $state(false);
  // In (pseudo-)fullscreen the toolbar auto-hides after inactivity and reappears
  // on any pointer/touch/key activity — driven by this flag (see autohideControls).
  let controlsHidden = $state(false);
  let scriptEl: HTMLScriptElement | null = null;

  // Boot watchdog.
  // EmulatorJS builds its (disabled) virtual-gamepad overlay in the SAME
  // constructor step that, on a degraded load, can throw before the Launch
  // button is ever created — stranding the user on a dead controller overlay
  // with no way to start (seen after toggling between the DOS and Amiga cores).
  // We treat EmulatorJS's own "ready" event (fired right after the Launch button
  // is built) as the success signal; if it never arrives, we tear the half-built
  // UI down and offer a manual Reload instead of leaving the overlay.
  let booting = false;
  let bootFailed = $state(false);
  let bootTimer: ReturnType<typeof setTimeout> | null = null;

  const w = () => window as unknown as Record<string, unknown>;

  function cssVar(name: string, fallback: string): string {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  // EmulatorJS caches the downloaded core in the "EmulatorJS-Cache" IndexedDB
  // keyed by core NAME — so swapping the vendored *.data (e.g. to a new build)
  // doesn't invalidate it and the old core keeps loading. Bump CORE_VERSION when
  // the vendored core changes to drop that cache ONCE (next load re-fetches +
  // re-caches the new one). Also clears cached BIOS (re-downloaded, small).
  const CORE_VERSION = "stock-2026-07";
  async function bustStaleCoreCache() {
    try {
      if (typeof indexedDB === "undefined") return;
      if (localStorage.getItem("party-ejs-core-ver") === CORE_VERSION) return;
      await new Promise<void>((res) => {
        const req = indexedDB.deleteDatabase("EmulatorJS-Cache");
        req.onsuccess = req.onerror = req.onblocked = () => res();
      });
      localStorage.setItem("party-ejs-core-ver", CORE_VERSION);
      console.log("[PUAE] cleared stale EmulatorJS core cache → fetching current core");
    } catch {
      /* storage/idb blocked — core just re-downloads */
    }
  }

  function clearBootTimer() {
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
  }
  // EmulatorJS's "ready" fires right after the Launch button exists → boot OK.
  function handleReady() {
    booting = false;
    bootFailed = false;
    clearBootTimer();
    preserveNipple(); // window.nipplejs is definitely present now — stash a copy
    if (core === "amiga") disableMmu();
  }
  // PUAE's A4030/A4040 presets emulate the MMU, which takes about a third of the
  // speed in WASM. No core option turns it off, but the core applies this file on
  // top of the preset. Write it once the saves folder is mounted: the mount hides
  // anything put there earlier.
  function disableMmu() {
    const emu = w().EJS_emulator as {
      on: (event: string, cb: () => void) => void;
      gameManager: { writeFile: (path: string, data: string) => void };
    };
    emu.on("saveDatabaseLoaded", () =>
      emu.gameManager.writeFile("/data/saves/PUAE/puae_libretro_global.uae", "mmu_model=0\n"),
    );
  }
  function startBootWatchdog() {
    clearBootTimer();
    booting = true;
    bootFailed = false;
    // Local assets only (the core downloads on the Launch click, not now), so a
    // healthy boot reaches "ready" in ~1–2s; 10s is generous headroom.
    bootTimer = setTimeout(() => {
      bootTimer = null;
      if (!booting) return; // ready already fired
      booting = false;
      bootFailed = true;
      teardown(); // clear the half-built overlay; retry() relaunches
    }, 10000);
  }
  // EmulatorJS bundles nipplejs and attaches it to `window` as a ONE-TIME side
  // effect of importing emulator.min.js; setVirtualGamepad then reads the bare
  // `nipplejs` global on EVERY construction. Since loader.js import()s the core
  // module once and caches it, a later relaunch that finds `window.nipplejs`
  // cleared throws "nipplejs is not defined" mid-construction (before the Launch
  // button) — the dead-overlay symptom. Keep a backup of the global once we've
  // seen it, and restore it before each launch so a relaunch can't be stranded.
  function preserveNipple() {
    const g = w();
    if (g.nipplejs) g.__partyNipplejs = g.nipplejs;
    else if (g.__partyNipplejs) g.nipplejs = g.__partyNipplejs;
  }
  function retry() {
    bootFailed = false;
    void launch();
  }

  async function launch() {
    if (!host) return;
    error = null;
    bootFailed = false;
    // Wait for Svelte to commit the keyed #ejs-player node before the loader's
    // querySelector('#ejs-player') runs — when this component is (re)mounted
    // inside the file browser, the loader can otherwise race the DOM.
    await tick();
    if (!host) return;
    await bustStaleCoreCache(); // one-time, before the loader reads the core cache
    if (!host) return;
    const g = w();
    // A previous emulator instance (navigating between productions) leaves a
    // global behind; drop it so the loader builds a clean one.
    g.EJS_emulator = undefined;
    // EmulatorJS calls querySelector on EJS_player, so it must be a selector.
    g.EJS_player = "#ejs-player";
    g.EJS_pathtodata = "/vendor/emulatorjs/";
    g.EJS_core = core;
    g.EJS_gameUrl = gameUrl;
    // Pick the ROM by machine: A500 disks → KS1.3; (030)/(040) → A4000 KS3.1;
    // everything else → A1200 KS3.1. The server ROM (if it ships one) wins; else a
    // ROM the visitor provided is served from IndexedDB by the service worker at
    // its exact Kickstart filename, so PUAE's model auto-selects it — the same path
    // a server ROM takes. PUAE matches by filename, so the model below must agree.
    const rom = neededRom();
    g.EJS_biosUrl = rom
      ? (rom.backendUrl ?? (userRoms[rom.name] ? userRomUrl(rom.name) : undefined))
      : (biosUrl ?? undefined);
    g.EJS_startOnLoaded = false; // its Start Game click is the audio gesture
    g.EJS_startButtonName = "Launch"; // override the default "Start Game"
    g.EJS_language = "en"; // vendored locales don't include fi
    g.EJS_ready = handleReady; // success signal for the boot watchdog
    // Worker-thread core ONLY for Amiga (PUAE) — it needs the worker to hold
    // ~50fps for cycle-exact AGA. VICE (C64) is light and runs on the main
    // thread, which is also where EmulatorJS's volume slider applies gain (it
    // walks Module.AL.currentCtx.sources): a threaded core leaves that slider
    // inert, so threading C64 would silently break its volume control.
    g.EJS_threads = core === "amiga" && window.crossOriginIsolated === true;
    // Recommended mode → tell EmulatorJS to ignore (and not write) its saved
    // per-demo settings, so EJS_defaultOptions below always win. Off → normal
    // persistence: saved settings override the defaults.
    g.EJS_disableLocalStorage = forceDefaults;
    g.EJS_volume = 1;
    g.EJS_color = cssVar("--accent", "#f78f08");
    g.EJS_backgroundColor = cssVar("--bg", "#0f0f0f");
    // Core option defaults — the INITIAL value only; a user's settings-menu
    // choice persists in localStorage and wins, unless "Recommended" above
    // forces these.
    //
    // Force the modern WebGL2 core build. EmulatorJS picks the "-legacy" (WebGL1)
    // core whenever `webgl2Enabled` is falsy, and that value defaults to null unless
    // a saved setting or the core's report JSON (options.defaultWebGL2) supplies one
    // — our vendored report has no such key, and it 404s under the backend's SPA
    // fallback in prod anyway. So a fresh origin (any real deployment) fell back to
    // the legacy WebGL1 core, which renders AGA demos black; dev only worked because
    // localhost's localStorage happened to have WebGL2 persisted. preGetSetting reads
    // this default when there's no saved value, so this pins WebGL2 on everywhere.
    const opts: Record<string, string> = {
      // Mobile default is "enabled", but these are keyboard/non-interactive
      // demos — the touch d-pad just covers the screen.
      "virtual-gamepad": "disabled",
      webgl2Enabled: "enabled",
    };
    if (core === "amiga") {
      // Machine by EFFECTIVE CPU (filename-tag default, overridable per demo via the
      // CPU control — see effectiveCpu). null ⇒ the A500/OCS class: a 68000 + original
      // chipset (State of the Art, Desert Dream, Enigma…) which needs authentic 68000
      // timing — a 68020/AGA machine runs it too fast or glitches.
      const cpu = effectiveCpu();
      if (cpu === null) {
        opts.puae_model = "A500"; // OCS, 68000, original chipset
        opts.puae_cpu_compatibility = "exact"; // 68000-accurate timing (demos need it)
        opts.puae_fastmem_size = "0"; // an A500 has no fast RAM
        opts.puae_bogomem_size = "2"; // + 512K slow RAM → 1 MB, what most 1990–93 OCS demos want
      } else if (cpu === "020") {
        // Stock A1200: AGA + 68020 (no FPU) + 2M Chip. Force 8 MB Zorro-II fast on: the
        // A1200 preset is "2M Chip + 8M Fast", but EmulatorJS writes the individual mem
        // options at the core default (fast = 0), and with no fast RAM sizable demos
        // abort on launch ("not enough memory / returncode 10", verified in UAE).
        opts.puae_model = "A1200";
        opts.puae_cpu_model = "68020";
        opts.puae_cpu_compatibility = "normal"; // faster, non-cycle-exact CPU emulation
        opts.puae_immediate_blits = "immediate";
        opts.puae_fastmem_size = "8";
      } else {
        // Accelerated A4000: a real 68030/68040 + FPU for demos that REQUIRE one (some
        // AGA demos need an 030/040/FPU to boot). Still AGA + 2M Chip + 8M Fast, KS3.1
        // A4000 (neededRom picks it). Much heavier to emulate on the interpreter than
        // the 020 - use only when a demo needs it. NOTE: needs kick40068.A4000, else
        // PUAE falls back to AROS.
        opts.puae_model = cpu === "040" ? "A4040" : "A4030";
        opts.puae_cpu_compatibility = "normal";
        opts.puae_immediate_blits = "immediate";
        opts.puae_fastmem_size = "8";
      }
      opts.puae_collision_level = "none"; // demos don't need collision — saves CPU
      if (cpu !== null) {
        // AGA (non-OCS) tuning. Lock PAL 50 Hz for our European 50 fps demos (rules
        // out an NTSC/auto 60 Hz mispacing), and drop the audio DSP the emulation would
        // otherwise spend on the emulation thread (nearest-neighbour resampling + no
        // Paula filter; inaudible on these AGA demos). OCS stays on its authentic
        // defaults.
        opts.puae_video_standard = "PAL";
        opts.puae_sound_interpol = "none";
        opts.puae_sound_filter = "off";
      }
    } else if (core === "c64") {
      // VICE models the 1541's motor noise faithfully and many demos keep the
      // drive spinning, so the sound would run on under the demo.
      opts.vice_drive_sound_emulation = "disabled";
      // Warp only while the (slow) 1541 loads, then drop to 1× — true drive
      // emulation stays on, so demos' fastloaders still work.
      opts.vice_autostart_warp = "enabled";
    }
    g.EJS_defaultOptions = opts;
    // Load the loader as a uniquely-URL'd ES module: a module's top-level
    // declarations are scoped to it (a classic <script> re-add would redeclare
    // loader.js's global `const debug` → "duplicate variable"), and the unique
    // query forces a fresh execution so re-launching actually re-runs it.
    scriptEl = document.createElement("script");
    scriptEl.type = "module";
    scriptEl.src = `/vendor/emulatorjs/loader.js?n=${Date.now()}`;
    scriptEl.onerror = () => {
      error = "failed to load emulator";
      booting = false;
      clearBootTimer();
    };
    preserveNipple(); // ensure the nipplejs global survives this (re)launch
    document.body.appendChild(scriptEl);
    startBootWatchdog();
  }

  // Let the visitor supply the Kickstart the server doesn't ship. Validated by
  // CRC32 + size (a wrong ROM would silently fall back to AROS), kept in IndexedDB
  // (never uploaded), then the emulator is relaunched so it loads the ROM via the
  // service worker's /amiga-rom/<name> URL.
  async function pickRom() {
    const r = neededRom();
    if (!r) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".rom,.a500,.a600,.a1200,.a4000,application/octet-stream";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
      // Validate by CRC32 + size (same identity check PUAE uses on a ROM) — but
      // only WARN, don't block: a visitor may have a valid alternative dump. If it's
      // genuinely wrong, PUAE will reject it and fall back to AROS.
      romWarn =
        bytes.length !== r.size || crc32(bytes) !== r.crc
          ? `Heads up: this doesn't match ${r.name} (${r.label}) — expected ${r.size} bytes / CRC ${hex(r.crc)}, ` +
            `got ${bytes.length} bytes / CRC ${hex(crc32(bytes))}. Using it anyway; if the demo won't boot, remove it and try the exact ROM.`
          : null;
      romError = null;
      // Store to IndexedDB FIRST so the service worker can serve it, then relaunch
      // so EmulatorJS loads it via /amiga-rom/<name>.
      try {
        await ensureRomSW();
        await storeRom(r.name, bytes);
      } catch {
        /* IDB/SW blocked — keep it for this session only */
      }
      userRoms = { ...userRoms, [r.name]: bytes };
      teardown();
      void launch();
    };
    input.click();
  }

  // Remove a user-supplied ROM (e.g. the wrong file was given), then relaunch so
  // the upload prompt returns.
  async function removeUserRom() {
    const r = neededRom();
    if (!r) return;
    romError = null;
    romWarn = null;
    try {
      await removeRom(r.name);
    } catch {
      /* ignore */
    }
    const { [r.name]: _drop, ...rest } = userRoms;
    userRoms = rest;
    teardown();
    void launch();
  }

  function teardown() {
    clearBootTimer();
    booting = false;
    const g = w();
    const emu = g.EJS_emulator as
      | {
          callEvent?: (e: string) => void;
          gameManager?: { Module?: { abort?: () => void; pauseMainLoop?: () => void } };
        }
      | undefined;
    // Fully RELEASE the previous core, don't just pause it. EmulatorJS's own teardown
    // is its "exit" event (save, stop the main loop, unmount the saves FS, then abort
    // the emscripten runtime) — so fire that. Its abort is deferred ~1s, which would
    // let the dying core's shared WASM memory overlap the next one; so we also abort
    // the Module synchronously here to free it BEFORE launch() allocates the
    // replacement. Without this, every relaunch (machine switch, Default-settings
    // toggle, navigating to another demo → onDestroy) strands a live core whose worker
    // threads keep its shared memory reserved — and WebKit reserves a shared
    // WebAssembly.Memory's whole maximum up front, so a few stranded cores exhaust the
    // address space → intermittent "RangeError: Out of memory" in initModule on the
    // next launch.
    try {
      emu?.callEvent?.("exit");
    } catch {
      /* never started / already gone */
    }
    try {
      emu?.gameManager?.Module?.pauseMainLoop?.();
      emu?.gameManager?.Module?.abort?.(); // throws "Aborted" once torn down — swallow it
    } catch {
      /* module gone or already aborted */
    }
    scriptEl?.remove();
    scriptEl = null;
    host?.replaceChildren();
    g.EJS_emulator = undefined;
    // Drop fullscreen too — the iOS CSS-overlay (`pseudoFs`) would otherwise
    // linger over the fresh Start-Game screen after a stop/relaunch.
    if (document.fullscreenElement) void document.exitFullscreen?.();
    pseudoFs = false;
  }

  function fullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
      return;
    }
    // Real Fullscreen API where it exists (desktop); CSS overlay fallback on iOS
    // Safari, where requestFullscreen is absent on a <div>. EmulatorJS's own
    // ResizeObserver refits the canvas when the container grows.
    if (host?.requestFullscreen) {
      host.requestFullscreen().catch(() => (pseudoFs = true));
    } else {
      pseudoFs = !pseudoFs;
    }
  }

  // Switch the AGA machine (per-demo, persisted). PUAE re-reads model/cpu only at
  // machine INIT (not on a warm restart), and the running core can't be reconfigured
  // from the page — so we relaunch (like the Default-settings toggle) and let
  // launch()'s opts init the core as the chosen machine. You'll re-click Launch after.
  function setCpu(cpu: AgaCpu) {
    if (effectiveCpu() === cpu) return; // already this machine — no pointless relaunch
    cpuOverride = cpu;
    try {
      localStorage.setItem(cpuKey(), cpu);
    } catch {
      /* storage blocked — session-only */
    }
    teardown();
    void launch();
  }

  // Flip Recommended-settings mode, persist the choice, and relaunch so
  // EJS_disableLocalStorage takes effect at core init.
  function toggleForceDefaults() {
    forceDefaults = !forceDefaults;
    try {
      localStorage.setItem(FORCE_KEY, forceDefaults ? "1" : "0");
    } catch {
      /* storage blocked — session-only */
    }
    teardown();
    void launch();
  }

  // Stop the running core and reset to a fresh Start Game screen.
  function stop() {
    teardown();
    void launch();
  }

  onMount(() => {
    // For Amiga, make the ROM service worker control the page and load any ROMs the
    // visitor supplied before, THEN launch — so launch() can point EJS_biosUrl at
    // /amiga-rom/<name> and the SW is ready to serve it (no reload race).
    void (async () => {
      if (core === "amiga") {
        await ensureRomSW();
        userRoms = await loadStoredRoms();
      }
      await launch();
    })();
  });
  onDestroy(() => teardown());
</script>

<div
  class="emu"
  class:fs={pseudoFs}
  class:controls-hidden={controlsHidden}
  use:autohideControls={{ pseudo: pseudoFs, onVisibility: (h) => (controlsHidden = h) }}
>
  {#if error}<p class="err">{error}</p>{/if}
  {#if romError}<p class="err">{romError}</p>{/if}
  {#if romWarn}<p class="warn">{romWarn}</p>{/if}
  {#if bootFailed}
    <div class="boot-failed" role="alert">
      <p>
        The emulator didn't start — usually the browser ran low on memory after another demo. Reload
        to try again.
      </p>
      <button onclick={retry}>Reload emulator</button>
    </div>
  {/if}
  <div class="bar">
    <!-- settings toggles (left): pressed = on -->
    <div class="grp">
      <button
        class="tgl"
        class:on={forceDefaults}
        aria-pressed={forceDefaults}
        onclick={toggleForceDefaults}
        title={forceDefaults
          ? "Settings source: booting the app's tuned defaults, ignoring any options you changed in the menu (fixes a laggy or broken setup). Click to use your own saved settings instead. Independent of the CPU setting."
          : "Settings source: using your own saved settings. Click to boot the app's tuned defaults instead. Restarts the demo. Independent of the CPU setting."}
      >
        <Sparkles size={15} /> Default settings
      </button>
      {#if core === "amiga" && !amigaA500()}
        {@const cpu = effectiveCpu()}
        <div class="seg" role="group" aria-label="Amiga CPU / machine">
          <span class="seg-label"><Cpu size={14} /> CPU</span>
          <button
            class="seg-btn"
            class:on={cpu === "020"}
            aria-pressed={cpu === "020"}
            onclick={() => setCpu("020")}
            title="Stock A1200 — 68020, AGA, 2M Chip + 8M Fast, Kickstart 3.1. The default and lightest to emulate. Restarts the demo."
          >
            020
          </button>
          <button
            class="seg-btn"
            class:on={cpu === "030"}
            aria-pressed={cpu === "030"}
            onclick={() => setCpu("030")}
            title="A4000/030 — 68030 + FPU + 8M Fast, heavier to emulate (slower); use only for demos that need an 030/FPU. Needs the A4000 Kickstart 3.1 (an upload prompt appears if the server doesn't ship it). Restarts the demo."
          >
            030
          </button>
          <button
            class="seg-btn"
            class:on={cpu === "040"}
            aria-pressed={cpu === "040"}
            onclick={() => setCpu("040")}
            title="A4000/040 — 68040 @ 40 MHz + FPU + 8M Fast, heaviest to emulate (slowest); use only for demos that need an 040/FPU. Needs the A4000 Kickstart 3.1. Restarts the demo."
          >
            040
          </button>
        </div>
      {/if}
      {#if romMissing()}
        <button
          class="rom-need"
          onclick={pickRom}
          title="This demo needs the {neededRom()
            ?.label} Kickstart ROM, which this server doesn't provide. Load your own ROM file — it stays in your browser (never uploaded) and is remembered for next time."
        >
          <Upload size={15} /> Provide {neededRom()?.label}
        </button>
      {:else if havingUserRom()}
        <span
          class="rom-ok"
          title="Using your {neededRom()?.label} ROM, stored in this browser (never uploaded)."
        >
          {neededRom()?.label}: your ROM ✓
          <button
            class="rom-del"
            onclick={removeUserRom}
            title="Remove this ROM from your browser (e.g. if you uploaded the wrong file), then upload another."
            aria-label="Remove uploaded {neededRom()?.label} ROM"
          >
            <Trash2 size={13} />
          </button>
        </span>
      {/if}
    </div>
    <!-- session actions (right) -->
    <div class="grp">
      <button onclick={fullscreen} title="Fullscreen">
        <Maximize size={15} /> Fullscreen
      </button>
      <button class="exit" onclick={stop} title="Stop and reset to the Launch screen">
        <Power size={15} /> Stop
      </button>
    </div>
  </div>
  <div id="ejs-player" class="screen" bind:this={host}></div>
</div>

<style>
  .emu {
    display: flex;
    flex-direction: column;
    gap: 8px;
    height: 100%;
    min-height: 0;
  }
  /* iOS fallback fullscreen (no native Fullscreen API on a <div>). Pad past the
     iOS/iPadOS status bar, notch, and home indicator so the toolbar stays clear. */
  .emu.fs {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: #000;
    padding: calc(8px + var(--safe-top, env(safe-area-inset-top, 0px)))
      calc(8px + var(--safe-right, env(safe-area-inset-right, 0px)))
      calc(8px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))
      calc(8px + var(--safe-left, env(safe-area-inset-left, 0px)));
  }
  .emu:fullscreen {
    background: #000;
    padding: calc(8px + var(--safe-top, env(safe-area-inset-top, 0px)))
      calc(8px + var(--safe-right, env(safe-area-inset-right, 0px)))
      calc(8px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))
      calc(8px + var(--safe-left, env(safe-area-inset-left, 0px)));
  }
  .err {
    color: var(--halo-danger);
  }
  .warn {
    color: var(--halo-accent-ink);
    font-size: 12px;
  }
  /* Degraded-boot fallback: a clear "reload" affordance instead of leaving the
     user on EmulatorJS's half-built, dead controller overlay. */
  .boot-failed {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-left: 3px solid var(--halo-danger);
    border-radius: 8px;
    background: var(--panel);
    color: var(--text);
    font-size: 13px;
  }
  .boot-failed p {
    margin: 0;
  }
  .boot-failed button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid var(--accent);
    border-radius: 6px;
    background: var(--accent);
    color: var(--halo-on-accent);
    font-size: 12px;
    cursor: pointer;
  }
  .bar {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
    transition: opacity 0.2s ease;
  }
  /* Immersive idle: fade the toolbar out and hide the cursor; any activity
     re-reveals them (autohideControls). Only reached in pseudo-fullscreen. */
  .emu.controls-hidden {
    cursor: none;
  }
  .emu.controls-hidden .bar {
    opacity: 0;
    pointer-events: none;
  }
  .grp {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  /* Button chrome comes from the shared emu-bar.css. */
  /* Toggles read as switches: dotted when off, solid-filled when on. */
  .bar button.tgl {
    border-style: dashed;
  }
  .bar button.tgl.on {
    background: var(--accent);
    border-color: var(--accent);
    border-style: solid;
    color: var(--halo-on-accent);
  }
  /* Segmented CPU/machine picker: a label + joined buttons, active one accent-filled. */
  .seg {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .seg-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--muted, #8a8);
  }
  .bar .seg-btn {
    border-radius: 0;
    margin-left: -1px;
  }
  .bar .seg-btn:first-of-type {
    border-radius: 6px 0 0 6px;
    margin-left: 0;
  }
  .bar .seg-btn:last-of-type {
    border-radius: 0 6px 6px 0;
  }
  .bar .seg-btn.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--halo-on-accent);
    position: relative;
    z-index: 1;
  }
  /* "Provide ROM" stands out (a required action), like the on-toggle accent. */
  .bar button.rom-need {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--halo-on-accent);
    font-weight: 600;
  }
  .rom-ok {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    font-size: 12px;
    color: var(--muted, #8a8);
  }
  .rom-ok .rom-del {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border: none;
    background: none;
    color: inherit;
    cursor: pointer;
    opacity: 0.7;
  }
  .rom-ok .rom-del:hover {
    color: var(--halo-danger);
    opacity: 1;
  }
  .screen {
    width: 100%;
    flex: 1;
    min-height: 0;
    background: #000;
    border-radius: 6px;
    overflow: hidden;
  }
</style>
