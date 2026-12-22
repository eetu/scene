<script lang="ts">
  // Image viewer: the picture on a stage, with its tools (previous, next,
  // fullscreen) in a drawer that slides up from the bottom edge on pointer
  // movement or a tap, and away again when idle. The stage itself goes
  // fullscreen — or covers the viewport where the browser can't (iOS Safari) —
  // so the picture can change underneath without leaving it.
  import { ChevronLeft, ChevronRight, Maximize, Minimize } from "@lucide/svelte";
  import { pageSwipe } from "@scene/player";
  import { onMount } from "svelte";

  let {
    src,
    alt = "",
    onprev,
    onnext,
    navLabel = "",
  }: {
    src: string;
    alt?: string;
    /** Step to the neighbouring image; leave out at an end. */
    onprev?: () => void;
    onnext?: () => void;
    /** Position readout, e.g. "3 / 12". Its presence shows prev/next at all. */
    navLabel?: string;
  } = $props();

  let stage = $state<HTMLElement | null>(null);
  let native = $state(false); // OS fullscreen
  let pseudo = $state(false); // viewport overlay fallback
  const fs = $derived(native || pseudo);
  let failedSrc = $state<string | null>(null);

  const IDLE_MS = 2500;
  let shown = $state(false);
  let overTools = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function hideTools() {
    if (timer) clearTimeout(timer);
    timer = null;
    shown = false;
  }
  function showTools() {
    if (timer) clearTimeout(timer);
    shown = true;
    timer = setTimeout(() => (overTools ? showTools() : hideTools()), IDLE_MS);
  }
  onMount(() => {
    showTools(); // a glimpse on opening, so they can be found
    return hideTools;
  });

  async function toggleFs() {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (pseudo) return void (pseudo = false);
    try {
      if (!stage?.requestFullscreen) throw new Error("unsupported");
      await stage.requestFullscreen();
    } catch {
      pseudo = true;
    }
  }

  // Mouse: movement reveals the tools and a click toggles fullscreen. Touch: a
  // tap toggles the tools and a swipe steps.
  let touch = false;
  function onImageClick() {
    if (!touch) void toggleFs();
    else if (shown) hideTools();
    else showTools();
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.("input, textarea, [contenteditable], [role=dialog]")) return;
    if (e.key === "ArrowLeft") onprev?.();
    else if (e.key === "ArrowRight") onnext?.();
    else if (e.key === "f" || e.key === "F") void toggleFs();
    else if (e.key === "Escape" && pseudo) pseudo = false;
    else return;
    e.preventDefault();
  }
</script>

<svelte:window onkeydown={onKey} />
<svelte:document
  onfullscreenchange={() => (native = !!stage && document.fullscreenElement === stage)}
/>

<div
  bind:this={stage}
  class="stage"
  class:fs
  class:pseudo
  class:shown
  role="group"
  aria-label="image viewer"
  onpointerdowncapture={(e) => (touch = e.pointerType !== "mouse")}
  onpointermove={(e) => e.pointerType === "mouse" && showTools()}
  use:pageSwipe={{ once: true, onPage: (dir) => (dir > 0 ? onnext?.() : onprev?.()) }}
>
  {#if failedSrc === src}
    <p class="err">could not decode image</p>
  {:else}
    <!-- The fullscreen button in the drawer is the keyboard route. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <img {src} {alt} draggable="false" onclick={onImageClick} onerror={() => (failedSrc = src)} />
  {/if}
  <div
    class="tools"
    role="toolbar"
    tabindex="-1"
    aria-label="image tools"
    onpointerenter={(e) => (overTools = e.pointerType === "mouse")}
    onpointerleave={() => (overTools = false)}
    onpointerdown={showTools}
  >
    {#if navLabel}
      <button onclick={onprev} disabled={!onprev} aria-label="previous image" title="Previous (←)">
        <ChevronLeft size={20} />
      </button>
      <span class="count">{navLabel}</span>
      <button onclick={onnext} disabled={!onnext} aria-label="next image" title="Next (→)">
        <ChevronRight size={20} />
      </button>
    {/if}
    <button
      onclick={toggleFs}
      aria-label={fs ? "exit fullscreen" : "fullscreen"}
      title={fs ? "Exit fullscreen (F)" : "Fullscreen (F)"}
    >
      {#if fs}<Minimize size={18} />{:else}<Maximize size={18} />{/if}
    </button>
  </div>
</div>

<style>
  .stage {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    overflow: hidden;
    /* Horizontal drags are swipes; the browser keeps vertical pans and pinches. */
    touch-action: pan-y pinch-zoom;
  }
  img {
    display: block;
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    image-rendering: pixelated;
    cursor: zoom-in;
    -webkit-user-select: none;
    user-select: none;
  }
  .fs {
    background: #000;
    cursor: none;
  }
  .fs.shown {
    cursor: auto;
  }
  .fs img {
    width: 100%;
    height: 100%;
    cursor: none;
  }
  .fs.shown img {
    cursor: zoom-out;
  }
  .pseudo {
    position: fixed;
    inset: 0;
    z-index: 60;
    height: auto;
  }
  .err {
    color: var(--halo-error);
  }
  .tools {
    position: absolute;
    left: 50%;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    background: var(--panel);
    border-radius: 8px 8px 0 0;
    transform: translate(-50%, 100%);
    transition: transform 0.2s ease;
  }
  .fs .tools {
    padding-bottom: calc(6px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .shown .tools,
  .tools:has(:focus-visible) {
    transform: translate(-50%, 0);
  }
  .tools button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 40px;
    height: 36px;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: var(--panel-hi);
    color: var(--text);
    cursor: pointer;
  }
  .tools button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .tools button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .count {
    min-width: 7ch;
    color: var(--muted);
    font-family: var(--font-mono-retro, ui-monospace, monospace);
    font-size: 13px;
    text-align: center;
  }
  @media (pointer: coarse) {
    .tools button {
      min-width: 52px;
      height: 44px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tools {
      transition: none;
    }
  }
</style>
