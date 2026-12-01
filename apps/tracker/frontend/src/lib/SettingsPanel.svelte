<script lang="ts">
  // Settings overlay. Everything it shows is shared rune state read directly — no
  // props beyond onClose: theme (@scene/design), patternMode (#lib/settings), and
  // the library scan/enrich state + actions (#lib/library.svelte).
  import {
    Copy,
    FolderPlus,
    Monitor,
    Moon,
    RefreshCw,
    ScanLine,
    Sun,
    Trash2,
  } from "@lucide/svelte";
  import { setAccent, setTheme, theme } from "@scene/design";

  import {
    cancelEnrich,
    enrichLibrary,
    library,
    rescanLibrary,
    unEnriched,
  } from "#lib/library.svelte.ts";
  import Modal from "#lib/Modal.svelte";
  import { setFrameRate, setPatternMode, setScope, settings } from "#lib/settings.svelte.ts";
  import { STANDALONE } from "#lib/standalone.ts";
  import { pickFiles, pickFolder } from "#lib/standalone/intake.ts";
  import { clearAll } from "#lib/standalone/store.svelte.ts";

  let { onClose, onDupes }: { onClose: () => void; onDupes: () => void } = $props();

  async function clearLibrary() {
    if (confirm("Remove all loaded modules from this browser? Favourites and playlists go too.")) {
      await clearAll();
    }
  }
</script>

<Modal label="settings" {onClose}>
  <h3>settings</h3>
  <div class="setting">
    <span class="setting-label">theme</span>
    <div class="seg">
      <button class:on={theme.mode === "light"} onclick={() => setTheme("light")}>
        <Sun size={15} /> light
      </button>
      <button class:on={theme.mode === "dark"} onclick={() => setTheme("dark")}>
        <Moon size={15} /> dark
      </button>
      <button class:on={theme.mode === "auto"} onclick={() => setTheme("auto")}>
        <Monitor size={15} /> auto
      </button>
    </div>
  </div>
  <div class="setting">
    <span class="setting-label">accent</span>
    <div class="seg">
      <button class:on={theme.accent === "orange"} onclick={() => setAccent("orange")}>
        <span class="swatch" style="background:#f78f08"></span> orange
      </button>
      <button class:on={theme.accent === "purple"} onclick={() => setAccent("purple")}>
        <span class="swatch" style="background:#a370f0"></span> purple
      </button>
    </div>
  </div>
  <div class="setting">
    <span class="setting-label">pattern view</span>
    <div class="seg">
      <button class:on={settings.patternMode === "locked"} onclick={() => setPatternMode("locked")}>
        <ScanLine size={15} /> centerline
      </button>
      <button class:on={settings.patternMode === "scroll"} onclick={() => setPatternMode("scroll")}>
        free scroll
      </button>
    </div>
  </div>
  <div class="setting">
    <span class="setting-label">visualiser frame rate</span>
    <div class="seg">
      <button class:on={settings.frameRate === "auto"} onclick={() => setFrameRate("auto")}>
        auto
      </button>
      <button class:on={settings.frameRate === "smooth"} onclick={() => setFrameRate("smooth")}>
        smooth
      </button>
      <button class:on={settings.frameRate === "battery"} onclick={() => setFrameRate("battery")}>
        battery
      </button>
    </div>
    <span class="setting-hint">
      Auto adapts to the device; smooth favours 60fps, battery caps at 30. Reduced-motion always
      uses the low rate.
    </span>
  </div>
  <div class="setting">
    <span class="setting-label">oscilloscope</span>
    <div class="seg">
      <button class:on={settings.scope} onclick={() => setScope(true)}>on</button>
      <button class:on={!settings.scope} onclick={() => setScope(false)}>off</button>
    </div>
    <span class="setting-hint">
      The master scope strip above the pattern grid. Turn off to skip its per-frame draw while
      playing.
    </span>
  </div>
  {#if STANDALONE}
    <div class="setting">
      <span class="setting-label">library</span>
      <div class="seg">
        <button onclick={pickFiles}><FolderPlus size={15} /> add files</button>
        <button onclick={pickFolder}><FolderPlus size={15} /> add folder</button>
        <button onclick={clearLibrary} disabled={library.tracks.length === 0}>
          <Trash2 size={15} /> clear
        </button>
      </div>
      <span class="setting-hint">
        {library.tracks.length.toLocaleString()} module{library.tracks.length === 1 ? "" : "s"} in this
        browser · drag &amp; drop works too
      </span>
    </div>
  {:else}
    <div class="setting">
      <span class="setting-label">library</span>
      <div class="seg">
        <button onclick={rescanLibrary} disabled={library.scanning}>
          <RefreshCw size={15} />
          {library.scanning ? "scanning…" : "rescan"}
        </button>
        {#if library.enriching}
          <button onclick={cancelEnrich}>cancel {library.enrichDone}/{library.enrichTotal}</button>
        {:else}
          <button onclick={enrichLibrary} disabled={library.scanning || unEnriched() === 0}>
            {unEnriched() > 0 ? `enrich ${unEnriched()}` : "all enriched"}
          </button>
        {/if}
      </div>
      <span class="setting-hint">
        {#if library.scanning}
          scanning… {(
            library.status?.scan_processed ?? 0
          ).toLocaleString()}{#if (library.status?.scan_total ?? 0) > 0}/{(
              library.status?.scan_total ?? 0
            ).toLocaleString()}{/if}
        {:else}
          {(library.status?.track_count ?? 0).toLocaleString()} modules{#if unEnriched() > 0}
            · {unEnriched().toLocaleString()} need metadata{/if}
        {/if}
      </span>
    </div>
    <div class="setting">
      <span class="setting-label">cleanup</span>
      <div class="seg">
        <button onclick={onDupes} disabled={library.scanning}>
          <Copy size={15} /> find duplicates
        </button>
      </div>
      <span class="setting-hint">Review identical / same-named modules and delete extras.</span>
    </div>
  {/if}
  <div class="modal-actions">
    <button onclick={onClose}>close</button>
  </div>
</Modal>

<style>
  .setting {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .setting-label {
    font-size: 12px;
    color: var(--muted);
  }
  /* Status line under a setting's controls (library counts / scan state). */
  .setting-hint {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .seg {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .seg button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 10px;
    white-space: nowrap;
  }
  .seg button.on {
    color: var(--bg);
    background: var(--accent);
    border-color: var(--accent);
  }
  .swatch {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
  }
</style>
