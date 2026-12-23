<script lang="ts">
  // Image viewer: the picture on a stage, with its tools (previous, next,
  // fullscreen) in a drawer that slides up from the bottom edge on pointer
  // movement or a tap, and away again when idle. The stage itself goes
  // fullscreen — or covers the viewport where the browser can't (iOS Safari) —
  // so the picture can change underneath without leaving it.
  import { ChevronLeft, ChevronRight, Maximize, Minimize } from "@lucide/svelte";
  import { pageSwipe } from "@scene/player";
  import { onMount } from "svelte";

  import { screenShape } from "./screen-shape";

  let {
    src,
    alt = "",
    raw = false,
    onprev,
    onnext,
    navLabel = "",
    pending = false,
    ahead = [],
    behind = [],
  }: {
    src: string;
    alt?: string;
    /** `src` is the file itself, not the transcoder's square-pixel PNG. */
    raw?: boolean;
    /** Step to the neighbouring image; leave out at an end. */
    onprev?: () => void;
    onnext?: () => void;
    /** Position readout, e.g. "3 / 12". Its presence shows prev/next at all. */
    navLabel?: string;
    /** The host is still finding out what to show: `src` is the picture before. */
    pending?: boolean;
    /** Pictures either side of this one, nearest first, to load before they are
     *  asked for. A format the browser can't show takes the transcoder a while. */
    ahead?: string[];
    behind?: string[];
  } = $props();

  let stage = $state<HTMLElement | null>(null);
  let native = $state(false); // OS fullscreen
  let pseudo = $state(false); // viewport overlay fallback
  const fs = $derived(native || pseudo);
  let failedSrc = $state<string | null>(null);
  let loadedSrc = $state<string | null>(null);
  let shape = $state<number | null>(null); // width over height, when not the file's own
  function onLoad(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    shape = raw ? screenShape(img.naturalWidth, img.naturalHeight) : null;
    loadedSrc = src;
  }
  const failed = $derived(!pending && failedSrc === src);
  // An <img> goes on showing its old picture until the new one has arrived.
  const loading = $derived(pending || (loadedSrc !== src && failedSrc !== src));

  let dir = $state<1 | -1>(1);
  function step(d: 1 | -1) {
    dir = d;
    if (d > 0) onnext?.();
    else onprev?.();
  }

  // Load the neighbours once this picture is up, one at a time so they don't
  // compete with it, the way the user is heading first. Joined into a string so
  // that a new array of the same URLs doesn't start over.
  const queue = $derived(
    (dir > 0 ? [...ahead, ...behind.slice(0, 1)] : [...behind, ...ahead.slice(0, 1)]).join("\n"),
  );
  let preloaded: HTMLImageElement[] = []; // held, so the browser keeps them
  $effect(() => {
    if (loading || !queue) return;
    const urls = queue.split("\n");
    let stale = false;
    void (async () => {
      const kept = preloaded;
      preloaded = [];
      for (const url of urls) {
        if (stale) return;
        const had = kept.find((i) => i.getAttribute("src") === url);
        const img = had ?? new Image();
        preloaded.push(img);
        if (!had) img.src = url;
        await img.decode().catch(() => {}); // a bad one is reported when it is opened
      }
    })();
    return () => (stale = true);
  });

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
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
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
  class:loading
  aria-busy={loading}
  role="group"
  aria-label="image viewer"
  onpointerdowncapture={(e) => (touch = e.pointerType !== "mouse")}
  onpointermove={(e) => e.pointerType === "mouse" && showTools()}
  use:pageSwipe={{ once: true, onPage: step }}
>
  {#if failed}
    <p class="err">could not decode image</p>
  {:else}
    <!-- The fullscreen button in the drawer is the keyboard route. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <img
      {src}
      {alt}
      draggable="false"
      onclick={onImageClick}
      class:shaped={shape != null}
      style:--shape={shape}
      onload={onLoad}
      onerror={() => (failedSrc = src)}
    />
  {/if}
  {#if loading}<p class="wait" role="status">loading…</p>{/if}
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
      <button
        onclick={() => step(-1)}
        disabled={!onprev}
        aria-label="previous image"
        title="Previous (←)"
      >
        <ChevronLeft size={20} />
      </button>
      <span class="count">{navLabel}</span>
      <button onclick={() => step(1)} disabled={!onnext} aria-label="next image" title="Next (→)">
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
  /* The delay lets a picture that is already loaded replace the old one without a
     blink. */
  .loading img {
    opacity: 0;
    transition: opacity 0.1s 0.12s;
  }
  .wait {
    position: absolute;
    margin: 0;
    color: var(--muted);
    pointer-events: none;
    animation: appear 0.1s 0.22s backwards;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .fs .wait {
    color: #a0a0a0; /* on black in both themes */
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
  img.shaped {
    aspect-ratio: var(--shape);
    object-fit: fill;
  }
  /* As large as fits: object-fit would go by the file's own shape. */
  .fs {
    container-type: size;
  }
  .fs img.shaped {
    width: min(100cqw, 100cqh * var(--shape));
    height: auto;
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
