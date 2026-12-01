<script lang="ts">
  // Alternate pattern view: free-scrolling rows (current row auto-centred) with
  // per-channel VU bars in the sticky channel header. Toggle against the locked
  // centerline view (PatternView.svelte) in the player bar. Channels are windowed
  // (whole columns only, chevron/swipe paging) exactly like the locked view; only
  // the vertical behaviour differs (native row scroll here vs the centerline).
  import {
    cellFieldText,
    ChannelPager,
    ChannelScope,
    channelWindow,
    handleEditKey,
    hex2,
    isChannelSolo,
    moveCursor,
    pageSwipe,
    patternCells,
    playback,
    seekToCursor,
    setCursor,
    soloChannel,
    toggleChannelMute,
  } from "@scene/player";
  import { untrack } from "svelte";

  const FIELDS = [0, 1, 2, 3, 4]; // note, inst, vol, fx, param

  let scroller = $state<HTMLDivElement | null>(null);
  let vpW = $state(0); // viewport width, for the channel window

  const pattern = $derived(playback.song?.patterns?.[playback.pattern] ?? null);
  const editCells = $derived(playback.editing ? patternCells(playback.pattern) : null);
  const channels = $derived(playback.song?.channels ?? []);
  const vu = $derived(playback.vu);

  // Channel window (shared with PatternView) — whole channels only, page ±1.
  let offset = $state(0);
  const win = $derived(channelWindow(vpW, channels.length, offset));
  const stripW = $derived(channels.length * win.colW);
  const shiftX = $derived(-win.offset * win.colW);
  function page(dir: 1 | -1) {
    offset = win.offset + dir;
  }
  // In EDIT mode, follow the edit cursor's channel (tracks only cursorCh, reads
  // win/offset untracked) so it doesn't fight manual chevron/swipe paging.
  $effect(() => {
    if (!playback.editing) return;
    const c = playback.cursorCh;
    untrack(() => {
      if (c < win.offset) offset = c;
      else if (c >= win.offset + win.visible) offset = c - win.visible + 1;
    });
  });

  // Cursor nav — mirrors PatternView (stops handled keys from reaching the
  // app's global arrows; unhandled keys still bubble).
  function onGridKey(e: KeyboardEvent) {
    if (playback.editing && handleEditKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const d: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (e.key in d) {
      moveCursor(...d[e.key]);
    } else if (e.key === "Enter") {
      seekToCursor();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function onGridClick(e: MouseEvent) {
    const t = e.target as HTMLElement;
    const rowEl = t.closest?.("[data-r]");
    const cellEl = t.closest?.("[data-c]");
    if (!rowEl || !cellEl) return;
    const r = Number(rowEl.getAttribute("data-r"));
    const c = Number(cellEl.getAttribute("data-c"));
    if (playback.editing) {
      const fldEl = t.closest?.("[data-field]");
      setCursor(r, c); // place cursor, don't seek while editing
      if (fldEl) playback.cursorField = Number(fldEl.getAttribute("data-field"));
    } else {
      setCursor(r, c, true);
    }
  }

  // Focus the grid when entering edit mode so QWERTY note entry works at once.
  $effect(() => {
    if (playback.editing) scroller?.focus();
  });

  // Keep the tracked row centred as it advances. Direct scrollTop (not smooth)
  // so it tracks fast tempos without lagging behind. In edit mode this follows
  // the EDIT CURSOR (so entered notes stay in view); otherwise the playing row.
  // Between moves it doesn't re-run, so manual scrolling still works.
  $effect(() => {
    const r = playback.editing ? playback.cursorRow : playback.row;
    const el = scroller;
    if (!el) return;
    const rows = el.querySelectorAll<HTMLElement>(".prow");
    const target = rows[r];
    if (target) el.scrollTop = target.offsetTop - el.clientHeight / 2 + target.offsetHeight / 2;
  });
</script>

{#if pattern}
  <div class="pv-wrap" bind:clientWidth={vpW}>
    <div
      class="pv"
      role="grid"
      tabindex="0"
      bind:this={scroller}
      onkeydown={onGridKey}
      onclick={onGridClick}
      use:pageSwipe={{ onPage: page }}
    >
      <div class="phead">
        <span class="rownum" style:margin-left="{win.leftEdgeW}px">··</span>
        <div class="clip" style:width="{win.windowW}px">
          <div class="strip" style:width="{stripW}px" style:transform="translateX({shiftX}px)">
            {#each channels as ch, i (i)}
              <span
                class="cell head"
                class:muted={playback.channelMutes[i]}
                style:width="{win.colW}px"
              >
                <span class="hrow">
                  <span class="chname">{ch || `ch ${i + 1}`}</span>
                  {#if playback.canMuteChannels}
                    <span class="ms-wrap">
                      <button
                        class="ms m"
                        class:on={playback.channelMutes[i]}
                        aria-pressed={playback.channelMutes[i]}
                        title="mute channel {i + 1}"
                        onclick={() => toggleChannelMute(i)}
                      >
                        M
                      </button>
                      <button
                        class="ms s"
                        class:on={isChannelSolo(i)}
                        aria-pressed={isChannelSolo(i)}
                        title="solo channel {i + 1}"
                        onclick={() => soloChannel(i)}
                      >
                        S
                      </button>
                    </span>
                  {/if}
                </span>
                {#if playback.editing}
                  <ChannelScope ch={i} />
                {:else}
                  <span class="vu">
                    <span class="vu-fill" style:width="{(vu[i] ?? 0) * 100}%"></span>
                  </span>
                {/if}
              </span>
            {/each}
          </div>
        </div>
      </div>
      {#each pattern.rows as cells, r (r)}
        <div
          class="prow"
          class:active={r === playback.row}
          class:beat={r % 4 === 0}
          class:measure={r % 16 === 0}
          class:playhead={playback.seqPlaying && r === playback.seqRow}
          data-r={r}
        >
          <span class="rownum" style:margin-left="{win.leftEdgeW}px">{hex2(r)}</span>
          <div class="clip" style:width="{win.windowW}px">
            <div class="strip" style:width="{stripW}px" style:transform="translateX({shiftX}px)">
              {#each cells as cell, c (c)}{#if editCells}{@const ec = editCells[r]?.[c]}<span
                    class="cell ecell"
                    class:muted={playback.channelMutes[c]}
                    style:width="{win.colW}px"
                    data-c={c}
                  >
                    {#if ec}{#each FIELDS as f (f)}<span
                          class="fld"
                          class:cursor={r === playback.cursorRow &&
                            c === playback.cursorCh &&
                            f === playback.cursorField}
                          data-field={f}
                        >
                          {cellFieldText(ec, f)}
                        </span>{/each}{/if}
                  </span>{:else}<span
                    class="cell"
                    class:cursor={r === playback.cursorRow && c === playback.cursorCh}
                    class:muted={playback.channelMutes[c]}
                    style:width="{win.colW}px"
                    data-c={c}
                  >
                    {cell}
                  </span>{/if}{/each}
            </div>
          </div>
        </div>
      {/each}
    </div>
    <ChannelPager
      canLeft={win.canLeft}
      canRight={win.canRight}
      leftEdgeW={win.leftEdgeW}
      rightEdgeW={win.rightEdgeW}
      onPage={page}
    />
  </div>
{:else}
  <div class="pv-empty">{playback.current ? "decoding pattern…" : "nothing playing"}</div>
{/if}

<style>
  /* Outer box holds the scroller + the (non-scrolling) channel pager overlay. */
  .pv-wrap {
    position: relative;
    height: 100%;
    background: var(--surface);
  }
  .pv {
    height: 100%;
    overflow-x: hidden;
    overflow-y: auto;
    color: var(--surface-fg);
    /* The same chain the shared frame uses (TrackGrid): this is the free-scroll
       alternative to the same grid and must not drift from it. Never a bare
       var() — an undefined one drops to the default serif. */
    font-family: var(--tracker-font, var(--font-mono-retro, ui-monospace, monospace));
    font-size: 16px;
    line-height: 1.2;
    white-space: nowrap;
    -webkit-overflow-scrolling: touch;
    /* Rows scroll on y natively; horizontal swipe pages channels (pageSwipe). */
    touch-action: pan-y;
  }
  /* Clip/slide wrapper — same windowing as PatternView. */
  .clip {
    flex: 0 0 auto;
    overflow: hidden;
  }
  .strip {
    display: flex;
    transition: transform 0.18s ease;
  }
  .phead {
    position: sticky;
    top: 0;
    display: flex;
    background: var(--surface-bar);
    color: var(--accent);
    border-bottom: 1px solid var(--surface-line-2);
    z-index: 1;
  }
  .prow {
    display: flex;
    align-items: center;
  }
  /* Neutral rhythm steps (beat faint, measure medium) so they don't compete with
     the accent current-row band. */
  .prow.beat {
    background: var(--surface-2);
  }
  .prow.measure {
    background: color-mix(in srgb, var(--surface-fg) 14%, var(--surface-2));
  }
  /* Current (playing) row — the strongest cue: accent band + a bold left marker. */
  .prow.active {
    background: color-mix(in srgb, var(--accent) 34%, var(--surface-2));
    box-shadow: inset 3px 0 0 var(--accent);
    color: var(--surface-fg-active);
  }
  /* Sequencer playhead — a bold, sweeping row bar, distinct from the per-cell
     edit cursor box. */
  .prow.playhead {
    background: color-mix(in srgb, var(--accent) 34%, var(--surface-2));
    box-shadow: inset 3px 0 0 var(--accent);
    color: var(--surface-fg-active);
  }
  .rownum {
    flex: 0 0 auto;
    width: 30px;
    text-align: right;
    padding: 0 6px;
    /* --surface-fg (muted), not --surface-fg-dim which is near-invisible on light. */
    color: var(--surface-fg);
    background: inherit;
  }
  .cell {
    flex: 0 0 auto;
    padding: 0 8px;
    /* Single-line column divider (no dark bevel) — a clean --surface-line rule. */
    border-left: 1px solid var(--surface-line);
    letter-spacing: 0.02em;
  }
  .cell.cursor {
    box-shadow: inset 0 0 0 1px var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .cell.muted {
    opacity: 0.34;
  }
  /* Edit mode: per-field spans so the cursor can target note/inst/vol/fx/param. */
  .ecell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .fld {
    padding: 0 1px;
  }
  .fld.cursor {
    box-shadow: inset 0 0 0 1px var(--accent);
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .pv:focus-visible {
    outline: 1px solid color-mix(in srgb, var(--accent) 60%, transparent);
    outline-offset: -1px;
  }
  .cell.head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    justify-content: center;
    overflow: hidden;
  }
  .cell.head.muted .chname {
    opacity: 0.5;
  }
  .hrow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .chname {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ms-wrap {
    flex: 0 0 auto;
    display: flex;
    gap: 2px;
  }
  .ms {
    width: 18px;
    height: 15px;
    padding: 0;
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
    border: 1px solid var(--surface-line);
    border-radius: 2px;
    background: var(--surface);
    color: var(--surface-fg);
    cursor: pointer;
  }
  .ms:hover {
    color: var(--surface-fg-active);
  }
  .ms.m.on {
    background: color-mix(in srgb, #ff4136 70%, var(--surface));
    border-color: #ff4136;
    color: #fff;
  }
  .ms.s.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--bg);
  }
  .vu {
    height: 4px;
    background: var(--surface-line);
    overflow: hidden;
  }
  .vu-fill {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.08s linear;
  }
  .pv-empty {
    display: grid;
    place-items: center;
    height: 100%;
    color: var(--muted);
  }
</style>
