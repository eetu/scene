<script lang="ts">
  // Shared transport bar: seek strip + prev/play/next/shuffle/repeat, the
  // now-playing title/artist, and time + order/pattern/row readouts. Drives the
  // `playback` store. Layout-agnostic (no fixed positioning) — the host app
  // places it (tracker docks it at the bottom; party shows it inline).
  import {
    Maximize2,
    Pause,
    Play,
    Repeat,
    Shuffle,
    SkipBack,
    SkipForward,
    TriangleAlert,
    Volume2,
    VolumeX,
  } from "@lucide/svelte";

  import { fmtTime } from "./format";
  import type { Track } from "./host";
  import {
    playback,
    playNext,
    playPrev,
    seekSeconds,
    setMono,
    setMuted,
    setVolume,
    toggleRepeat,
    toggleShuffle,
    transportToggle,
  } from "./player.svelte";

  let {
    onOpenView,
    showPos = true,
    stepControls = true,
    shuffleControl = true,
  }: {
    /** If given, the title/artist becomes a button that calls this (e.g. open a
     *  full-screen pattern view). Otherwise it's static text. */
    onOpenView?: () => void;
    /** Show the order/pattern/row teaser (hidden on narrow screens anyway). */
    showPos?: boolean;
    /** Show prev/next. */
    stepControls?: boolean;
    /** Show shuffle. */
    shuffleControl?: boolean;
  } = $props();

  const hasPrev = $derived(playback.queueIndex > 0);
  const hasNext = $derived(
    playback.queueIndex >= 0 &&
      (playback.shuffle
        ? playback.queueLength > 1
        : playback.queueIndex + 1 < playback.queueLength),
  );
  // In edit mode the transport drives the pattern loop, so the play/pause glyph
  // reflects the sequencer, not the (suppressed) song.
  const playActive = $derived(
    playback.editing ? playback.seqPlaying : playback.playing && !playback.paused,
  );

  // Draggable seek head. Pointer events cover mouse + touch; while dragging we
  // preview the position locally (dragFrac) and commit the seek on release, so a
  // scrub doesn't thrash the decoder mid-drag. A plain tap seeks on release too.
  let seeking = $state(false);
  let dragFrac = $state(0);
  // Fill/head position: the live drag preview while scrubbing, else the playhead.
  const pct = $derived(
    (seeking ? dragFrac : playback.duration ? playback.position / playback.duration : 0) * 100,
  );

  function fracAt(clientX: number, el: HTMLElement): number {
    const rect = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  }
  function onPointerDown(e: PointerEvent) {
    if (!playback.duration) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    seeking = true;
    dragFrac = fracAt(e.clientX, el);
  }
  function onPointerMove(e: PointerEvent) {
    if (!seeking) return;
    dragFrac = fracAt(e.clientX, e.currentTarget as HTMLElement);
  }
  function onPointerUp(e: PointerEvent) {
    if (!seeking) return;
    dragFrac = fracAt(e.clientX, e.currentTarget as HTMLElement);
    if (playback.duration) seekSeconds(dragFrac * playback.duration);
    seeking = false;
  }
  function onSeekKey(e: KeyboardEvent) {
    if (!playback.duration) return;
    const step = e.shiftKey ? 10 : 5; // seconds
    if (e.key === "ArrowLeft") {
      seekSeconds(Math.max(0, playback.position - step));
      e.preventDefault();
    } else if (e.key === "ArrowRight") {
      seekSeconds(Math.min(playback.duration, playback.position + step));
      e.preventDefault();
    }
  }
</script>

{#snippet trackTitle(t: Track)}
  <span class="t-title">{t.title || t.filename}</span>
{/snippet}
{#snippet trackMeta(t: Track)}
  <span class="t-meta">
    {t.group ?? ""}{t.artist ? ` · ${t.artist}` : ""}
  </span>
{/snippet}

{#if playback.current}
  <div class="transport">
    <div
      class="seek"
      class:seeking
      role="slider"
      tabindex="0"
      aria-label="seek"
      aria-valuemin="0"
      aria-valuemax={Math.round(playback.duration) || 0}
      aria-valuenow={Math.round(playback.position) || 0}
      aria-valuetext="{fmtTime(playback.position)} of {fmtTime(playback.duration)}"
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerUp}
      onkeydown={onSeekKey}
    >
      <div class="seek-fill" style:width="{pct}%"></div>
      <div class="seek-head" style:left="{pct}%"></div>
    </div>
    <div class="t-controls">
      {#if stepControls}
        <button class="t-btn" onclick={playPrev} disabled={!hasPrev} aria-label="previous">
          <SkipBack size={16} />
        </button>
      {/if}
      <button
        class="t-btn t-play"
        onclick={transportToggle}
        aria-label={playActive ? "pause" : "play"}
      >
        {#if playActive}<Pause size={16} />{:else}<Play size={16} />{/if}
      </button>
      {#if stepControls}
        <button class="t-btn" onclick={playNext} disabled={!hasNext} aria-label="next">
          <SkipForward size={16} />
        </button>
      {/if}
      {#if onOpenView}
        <button
          class="t-info t-info-btn"
          onclick={onOpenView}
          title="open player view"
          aria-label="open player view"
        >
          <span class="t-title-row">
            {@render trackTitle(playback.current)}
            <span class="t-open" aria-hidden="true"><Maximize2 size={12} /></span>
          </span>
          {@render trackMeta(playback.current)}
        </button>
      {:else}
        <div class="t-info">
          {@render trackTitle(playback.current)}
          {@render trackMeta(playback.current)}
        </div>
      {/if}
      {#if shuffleControl}
        <button
          class="t-btn t-mode"
          class:on={playback.shuffle}
          onclick={toggleShuffle}
          aria-label="shuffle"
          title="shuffle"
        >
          <Shuffle size={16} />
        </button>
      {/if}
      <button
        class="t-btn t-mode"
        class:on={playback.repeat}
        onclick={toggleRepeat}
        aria-label="repeat"
        title="repeat (loop)"
      >
        <Repeat size={16} />
      </button>
      <!-- Master level. The engine has always had the gain node — mute was the only thing
           driving it, and nothing in either app called even that, so until now there was no
           volume control anywhere. It lives here rather than only on the hi-fi visualiser's
           knob, which is the same state: a master volume you can reach only by switching to
           one visualiser is a volume control you cannot find. -->
      <div class="t-vol">
        <button
          class="t-btn t-mode"
          class:on={playback.muted}
          onclick={() => setMuted(!playback.muted)}
          aria-label={playback.muted ? "unmute" : "mute"}
          title={playback.muted ? "unmute" : "mute"}
        >
          {#if playback.muted}<VolumeX size={16} />{:else}<Volume2 size={16} />{/if}
        </button>
        <input
          class="t-vol-range"
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={playback.volume}
          aria-label="volume"
          title="volume"
          oninput={(e) => setVolume(Number(e.currentTarget.value))}
        />
      </div>
      <div class="t-seg" role="group" aria-label="output channels">
        <button
          type="button"
          class:on={!playback.mono}
          aria-pressed={!playback.mono}
          onclick={() => setMono(false)}
          title="stereo output"
        >
          stereo
        </button>
        <button
          type="button"
          class:on={playback.mono}
          aria-pressed={playback.mono}
          onclick={() => setMono(true)}
          title="mono — the full mix in one earphone (accessibility)"
        >
          mono
        </button>
      </div>
      <div class="t-time" data-testid="transport-time">
        {playback.duration
          ? `${fmtTime(playback.position)} / ${fmtTime(playback.duration)}`
          : fmtTime(playback.position)}
      </div>
      {#if showPos}
        <div class="t-pos">
          ord <span class="num">{playback.order}</span> · pat
          <span class="num">{playback.pattern}</span> · row
          <span class="num">{playback.row}</span>
        </div>
      {/if}
    </div>
    {#if playback.error}
      <div class="t-error" role="alert">
        <TriangleAlert size={13} /> Couldn't play this module — {playback.error}
      </div>
    {/if}
  </div>
{/if}

<style>
  .transport {
    display: flex;
    flex-direction: column;
    background: var(--panel);
    border-top: 1px solid var(--border);
  }
  .seek {
    position: relative;
    display: block;
    width: 100%;
    height: 8px;
    padding: 0;
    border: none;
    border-radius: 0;
    background: var(--panel-hi);
    cursor: pointer;
    touch-action: none; /* we handle the drag; don't let it scroll the page */
  }
  .seek:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .seek-fill {
    height: 100%;
    background: var(--accent);
    pointer-events: none;
  }
  /* Draggable head — a knob at the playhead; grows while scrubbing. */
  .seek-head {
    position: absolute;
    top: 50%;
    width: 12px;
    height: 12px;
    margin-left: -6px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 2px var(--panel);
    transform: translateY(-50%);
    transition:
      transform 0.1s ease,
      opacity 0.15s ease;
    pointer-events: none;
  }
  .seek.seeking .seek-head {
    transform: translateY(-50%) scale(1.35);
  }
  /* On pointer devices reveal the head only on hover/focus (or while scrubbing);
     touch devices (no hover) keep it visible so it's always grabbable. */
  @media (hover: hover) {
    .seek-head {
      opacity: 0;
    }
    .seek:hover .seek-head,
    .seek:focus-visible .seek-head,
    .seek.seeking .seek-head {
      opacity: 1;
    }
  }
  .t-controls {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 14px;
  }
  .t-btn {
    flex: 0 0 auto;
    min-width: 40px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 5px 10px;
    background: var(--panel-hi);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--halo-accent-ink);
    cursor: pointer;
    font: inherit;
  }
  .t-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .t-btn.on {
    color: var(--halo-on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }
  /* Play/pause is the primary control — accent-filled and a touch wider. */
  .t-play {
    color: var(--halo-on-accent);
    background: var(--accent);
    border-color: var(--accent);
    min-width: 48px;
  }
  /* Shuffle/repeat are secondary toggles — ghost buttons, accent only when on. */
  .t-mode {
    min-width: 0;
    background: none;
    border-color: transparent;
    color: var(--muted);
  }
  .t-mode.on {
    color: var(--halo-accent-ink);
    background: none;
    border-color: transparent;
  }
  /* Output-channel segmented control — shows both options, active one lit, so
     it's unambiguous which mode you're in (vs a single toggle's mystery label). */
  /* Mute button and level slider as one cluster, so they read as one control. The slider is
     narrow on purpose: this is a bar that already carries a seek strip, and a long second
     track next to it invites the wrong drag. */
  .t-vol {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .t-vol-range {
    width: 72px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  /* Narrow bars drop the slider and keep the mute button — the one that still works with a
     thumb, and the one you reach for in a hurry. */
  @media (max-width: 640px) {
    .t-vol-range {
      display: none;
    }
  }
  .t-seg {
    flex: 0 0 auto;
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: 4px;
    overflow: hidden;
  }
  .t-seg button {
    padding: 5px 9px;
    font: inherit;
    font-size: 11px;
    text-transform: lowercase;
    letter-spacing: 0.02em;
    background: var(--panel-hi);
    color: var(--text);
    border: 0;
    cursor: pointer;
  }
  .t-seg button + button {
    border-left: 1px solid var(--border);
  }
  .t-seg button.on {
    color: var(--halo-on-accent);
    background: var(--accent);
  }
  .t-seg button:not(.on):hover {
    color: var(--halo-accent-ink);
  }
  .t-btn :global(svg) {
    display: block;
    stroke-width: 2.5;
    stroke-linecap: square;
    stroke-linejoin: miter;
  }
  .t-info {
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
    color: inherit;
  }
  .t-title {
    display: block;
    font-family: var(--font-retro, ui-monospace, monospace);
    font-size: 13px;
    color: var(--halo-accent-ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t-meta {
    display: block;
    margin-top: 3px;
    font-family: var(--font-retro, ui-monospace, monospace);
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* When the title is a button (open player view), signal it's interactive:
     a trailing expand glyph + underline/accent on hover & keyboard focus. */
  .t-info-btn {
    display: block;
  }
  .t-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .t-title-row .t-title {
    min-width: 0;
  }
  .t-open {
    flex: 0 0 auto;
    display: inline-flex;
    color: var(--muted);
    opacity: 0.7;
    transition:
      color 0.15s ease,
      opacity 0.15s ease;
  }
  .t-info-btn:hover .t-open,
  .t-info-btn:focus-visible .t-open {
    color: var(--halo-accent-ink);
    opacity: 1;
  }
  .t-info-btn:hover .t-title {
    text-decoration: underline;
  }
  .t-info-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }
  /* Playback error — a full-width strip under the controls, not a whisper after
     the artist name, so a corrupt/unsupported module doesn't read as "muted". */
  .t-error {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 14px;
    font-size: 12px;
    color: var(--halo-error);
    background: color-mix(in srgb, var(--halo-error) 14%, transparent);
    border-top: 1px solid color-mix(in srgb, var(--halo-error) 35%, transparent);
  }
  .t-error :global(svg) {
    flex: 0 0 auto;
  }
  .t-time {
    flex: 0 0 auto;
    color: var(--muted);
    font-size: 13px;
    font-family: var(--font-mono-retro, ui-monospace, monospace);
    font-variant-numeric: tabular-nums;
  }
  .t-pos {
    flex: 0 0 auto;
    color: var(--muted);
    font-size: 12px;
    font-family: var(--font-mono-retro, ui-monospace, monospace);
    font-variant-numeric: tabular-nums;
  }
  .num {
    display: inline-block;
    /* Reserve the widest value (row runs 0–255, patterns/orders can pass 99) so
       the readout never reflows as digit counts change (1 → 10 → 100). */
    min-width: 3ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 640px) {
    /* Fatter strip + bigger head so the playhead is easy to grab by thumb. */
    .seek {
      height: 16px;
    }
    .seek-head {
      width: 20px;
      height: 20px;
      margin-left: -10px;
    }
    .t-pos {
      display: none;
    }
    .t-controls {
      flex-wrap: wrap;
      gap: 6px;
      row-gap: 8px;
      padding: 8px 8px;
    }
    .t-info {
      order: -1;
      flex-basis: 100%;
    }
    .t-controls .t-btn {
      flex: 1;
      min-width: 0;
      padding: 8px 0;
    }
    .t-time {
      order: 1;
      align-self: center;
      padding-left: 4px;
    }
  }
</style>
