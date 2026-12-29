<script lang="ts">
  // Slides side by side in a strip that the browser scrolls and snaps, so they
  // follow a finger or a trackpad. The host says which one to show; the slider
  // says which one it came to rest on.
  import { type Snippet, untrack } from "svelte";
  import { prefersReducedMotion } from "svelte/motion";

  let {
    count,
    index,
    locked = false,
    onmove,
    onsettle,
    slide,
  }: {
    count: number;
    index: number;
    /** Fingers and wheels don't move the strip; `step` still does. */
    locked?: boolean;
    /** Another slide is nearest the middle, perhaps only on the way past. */
    onmove?: (index: number) => void;
    /** The strip has come to rest on another slide than `index`. */
    onsettle: (index: number) => void;
    slide: Snippet<[number]>;
  } = $props();

  // `scrollend` would say this, but Safari has it only from 26.2.
  const REST_MS = 120;

  let strip = $state<HTMLElement | null>(null);
  let near = $state(untrack(() => index));
  let goal: number | null = null; // where `step` is taking the strip
  let told: number | null = null; // reported, and not back as `index` yet
  let width = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function position(el: HTMLElement): number {
    return (el.scrollLeft / el.scrollWidth) * count;
  }
  function scrollTo(to: number, behavior: "smooth" | "instant") {
    strip?.scrollTo({ left: (to * strip.scrollWidth) / count, behavior });
  }
  function moved(to: number) {
    if (to === near) return;
    near = to;
    onmove?.(to);
  }

  /** Glide to a neighbour. Quick calls add up. */
  export function step(dir: 1 | -1) {
    const from = goal ?? near;
    const to = Math.min(count - 1, Math.max(0, from + dir));
    if (to === from) return;
    clearTimeout(timer);
    goal = to;
    scrollTo(to, prefersReducedMotion.current ? "instant" : "smooth");
  }

  function jump(to: number) {
    goal = null;
    moved(to);
    scrollTo(to, "instant");
  }

  function onscroll() {
    // Resized: the browser may have lost the place, and the observer restores it.
    if (!strip || strip.clientWidth !== width) return;
    moved(Math.min(count - 1, Math.max(0, Math.round(position(strip)))));
    clearTimeout(timer);
    timer = setTimeout(settle, REST_MS);
  }

  function settle() {
    if (!strip || Math.abs(position(strip) - near) > 0.02) return; // held part-way
    goal = null;
    if (near === index) return;
    told = near;
    onsettle(near);
  }

  // Derived, so a host that re-renders with the same index doesn't move the strip.
  const wanted = $derived(index);
  $effect(() => {
    const to = wanted;
    untrack(() => {
      if (to !== told && to !== (goal ?? near)) jump(to);
      told = null;
    });
  });

  $effect(() => {
    if (!strip) return;
    const el = strip;
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || el.clientWidth === width) return;
      width = el.clientWidth;
      jump(goal ?? near);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  });
</script>

<div bind:this={strip} class="strip" class:locked tabindex="-1" {onscroll}>
  {#each { length: count }, i (i)}
    <div class="slide" aria-hidden={i !== near}>{@render slide(i)}</div>
  {/each}
</div>

<style>
  .strip {
    --gap: 16px; /* between two slides, seen only while they move */
    display: flex;
    width: calc(100% + var(--gap));
    height: 100%;
    margin-inline: calc(var(--gap) / -2);
    overflow: auto hidden;
    overscroll-behavior-x: contain; /* no "back" gesture from the first slide */
    outline: none;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
  }
  .strip.locked {
    overflow-x: hidden;
  }
  .slide {
    position: relative;
    display: flex;
    flex: 0 0 100%;
    align-items: center;
    justify-content: center;
    min-width: 0;
    padding-inline: calc(var(--gap) / 2);
    scroll-snap-align: center;
    scroll-snap-stop: always;
  }
</style>
