<script lang="ts">
  // Image viewer: pictures to slide through, with the tools (previous, next,
  // fullscreen) in a drawer that slides up from the bottom edge on pointer
  // movement or a tap, and away again when idle. The stage itself goes
  // fullscreen — or covers the viewport where the browser can't (iOS Safari) —
  // so the picture can change underneath without leaving it.
  import { ChevronLeft, ChevronRight, Maximize, Minimize } from "@lucide/svelte";
  import { onMount, untrack } from "svelte";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";

  import type { Picture } from "./api";
  import { screenShape } from "./screen-shape";
  import Slider from "./Slider.svelte";

  let {
    pictures,
    index,
    onshow,
  }: {
    pictures: Picture[];
    index: number;
    /** The user has moved on to another picture. */
    onshow: (index: number) => void;
  } = $props();

  let stage = $state<HTMLElement | null>(null);
  let slider = $state<Slider | null>(null);
  let native = $state(false); // OS fullscreen
  let pseudo = $state(false); // viewport overlay fallback
  const fs = $derived(native || pseudo);

  let current = $state(untrack(() => index));
  let dir = $state<1 | -1>(1);
  function onmove(to: number) {
    dir = to > current ? 1 : -1;
    current = to;
    // One that failed on its way in gets another try when it is opened.
    if (results.get(pictures[to]?.src)?.failed) results.delete(pictures[to].src);
  }

  // Pictures load one at a time, so that they don't compete: this one, then its
  // neighbours, the way the user is heading first. A format the browser can't show
  // takes the transcoder a while.
  const REACH = 2;
  type Result = { failed: boolean; shape: number | null };
  const results = new SvelteMap<string, Result>();
  const requested = new SvelteSet<string>();
  $effect(() => {
    const next = [0, dir, 2 * dir, -dir, -2 * dir]
      .map((by) => pictures[current + by]?.src)
      .find((src) => src && !results.has(src));
    if (next) requested.add(next);
  });
  const loading = $derived(!!pictures[current] && !results.has(pictures[current].src));

  function onLoad(e: Event, { src, raw }: Picture) {
    const { naturalWidth, naturalHeight } = e.currentTarget as HTMLImageElement;
    results.set(src, {
      failed: false,
      shape: raw ? screenShape(naturalWidth, naturalHeight) : null, // when not the file's own
    });
  }

  // Zoomed in with a pinch, a finger looks around the picture.
  let zoomed = $state(false);
  onMount(() => {
    const view = window.visualViewport;
    const check = () => (zoomed = (view?.scale ?? 1) > 1.01);
    check();
    view?.addEventListener("resize", check);
    return () => view?.removeEventListener("resize", check);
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
  // tap opens fullscreen; there, or zoomed in, it toggles the tools.
  let touch = false;
  async function onImageClick() {
    if (!touch) return void toggleFs();
    if (fs || zoomed) return shown ? hideTools() : showTools();
    await toggleFs();
    showTools(); // the way back out is in the drawer
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.("input, textarea, [contenteditable], [role=dialog]")) return;
    if (e.key === "ArrowLeft") slider?.step(-1);
    else if (e.key === "ArrowRight") slider?.step(1);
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
  aria-busy={loading}
  role="group"
  aria-label="image viewer"
  onpointerdowncapture={(e) => (touch = e.pointerType !== "mouse")}
  onpointermove={(e) => e.pointerType === "mouse" && showTools()}
>
  <Slider
    bind:this={slider}
    count={pictures.length}
    {index}
    locked={zoomed}
    {onmove}
    onsettle={onshow}
  >
    {#snippet slide(i)}
      {#if Math.abs(i - current) <= REACH}
        {@const picture = pictures[i]}
        {@const result = results.get(picture.src)}
        {#if result?.failed}
          <p class="err">could not decode image</p>
        {:else if requested.has(picture.src)}
          <!-- The fullscreen button in the drawer is the keyboard route. -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <img
            src={picture.src}
            alt={picture.alt}
            draggable="false"
            onclick={onImageClick}
            class:waiting={!result}
            class:shaped={result?.shape != null}
            style:--shape={result?.shape}
            onload={(e) => onLoad(e, picture)}
            onerror={() => results.set(picture.src, { failed: true, shape: null })}
          />
        {/if}
        {#if !result}<p class="wait" role="status">loading…</p>{/if}
      {/if}
    {/snippet}
  </Slider>
  <div
    class="tools"
    role="toolbar"
    tabindex="-1"
    aria-label="image tools"
    onpointerenter={(e) => (overTools = e.pointerType === "mouse")}
    onpointerleave={() => (overTools = false)}
    onpointerdown={showTools}
  >
    {#if pictures.length > 1}
      <button
        onclick={() => slider?.step(-1)}
        disabled={current === 0}
        aria-label="previous image"
        title="Previous (←)"
      >
        <ChevronLeft size={20} />
      </button>
      <span class="count">{current + 1} / {pictures.length}</span>
      <button
        onclick={() => slider?.step(1)}
        disabled={current === pictures.length - 1}
        aria-label="next image"
        title="Next (→)"
      >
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
    height: 100%;
    overflow: hidden;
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
  img.waiting {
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
