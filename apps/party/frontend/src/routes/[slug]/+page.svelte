<script lang="ts">
  // A party's catalog: productions grouped by competition, ranked, with a
  // detail panel that dispatches to the right viewer by medium — music → the
  // libopenmpt Player, images/video native where possible, text → NfoView,
  // demos/intros → an emulator placeholder (Phase 3). Everything downloadable.
  import "@scene/design/modal.css";

  import {
    ChevronRight,
    CircleHelp,
    Film,
    Image as ImageIcon,
    Monitor,
    Music,
    PanelLeft,
    Search,
    X,
  } from "@lucide/svelte";
  import { trapFocus } from "@scene/design";
  import { cueInOrder, playback, stop as stopPlayback, type Track, Transport } from "@scene/player";
  import { untrack } from "svelte";

  import { api, imageUrl, type Production, type ProductionDetail } from "#lib/api.ts";
  import FileBrowser from "#lib/FileBrowser.svelte";
  import { listKeys } from "#lib/listkeys.ts";
  import Settings from "#lib/Settings.svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";

  const slug = $derived(page.params.slug ?? "");
  let prods = $state<Production[]>([]);
  let kickstart = $state<string | null>(null);
  let kickstartA500 = $state<string | null>(null);
  let kickstartA4000 = $state<string | null>(null);
  let error = $state<string | null>(null);
  // The productions fetch can block for a while when the backend is mid-scan (it
  // holds the single DB connection), so show a loading state instead of a bare
  // empty catalog on a deep link opened during indexing.
  let loading = $state(true);
  let selected = $state<Production | null>(null);
  let detail = $state<ProductionDetail | null>(null);

  // The URL is the single source of truth for the selection (?p=<prodId>&f=<rel
  // _path>). Reads are reactive off page.url; writes go through goto() (a real
  // same-route navigation that updates page.url reactively — unlike shallow
  // routing). replace:true keeps it out of the history stack; reset:false keeps
  // focus and scroll so the list isn't disturbed. Reload + back/forward + share
  // all "just work" because the view derives from the URL.
  const pid = $derived(page.url.searchParams.get("p"));
  const fileParam = $derived(page.url.searchParams.get("f"));
  function nav(updates: Record<string, string | null>) {
    const u = new URL(page.url.href);
    for (const [k, v] of Object.entries(updates)) {
      if (v == null) u.searchParams.delete(k);
      else u.searchParams.set(k, v);
    }
    void goto(u, { replace: true, reset: false });
  }

  // Mobile (≤640px): the catalog is a slide-over drawer, auto-closed on
  // selection so the detail/player gets the whole screen. Kept in step with the
  // FileBrowser's own ≤640px stacking, so a tablet never lands in a hybrid where
  // both the catalog drawer and the file-list drawer overlay at once.
  let isMobile = $state(false);
  $effect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 640px)");
    const update = () => (isMobile = mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  });

  // Fetch the productions for the current party.
  $effect(() => {
    const s = slug;
    loading = true;
    error = null;
    api
      .productions(s)
      .then((r) => {
        prods = r.productions;
        kickstart = r.kickstart_url;
        kickstartA500 = r.kickstart_a500_url;
        kickstartA4000 = r.kickstart_a4000_url;
      })
      .catch((e) => (error = String(e)))
      .finally(() => (loading = false));
  });

  // Pictures' details, kept so that stepping back and forth doesn't wait for them.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const pictureDetails = new Map<string, Promise<ProductionDetail>>();
  function loadDetail(p: Production): Promise<ProductionDetail> {
    if (p.primary_kind !== "image") return api.production(p.id);
    let d = pictureDetails.get(p.id);
    if (!d) {
      d = api.production(p.id);
      pictureDetails.set(p.id, d);
      d.catch(() => pictureDetails.delete(p.id)); // so it is tried again
    }
    return d;
  }

  // Selection is derived from the URL: this runs on click (goto changed ?p), on
  // load/reload (the param is already there), and on back/forward. Ignores a
  // stale response if ?p moved on while the fetch was in flight.
  $effect(() => {
    const id = pid;
    if (prods.length === 0) return;
    if (!id) {
      selected = null;
      detail = null;
      return;
    }
    if (selected?.id === id) return; // already loaded — don't refetch
    const prod = prods.find((x) => x.id === id);
    if (!prod) return;
    // Between two pictures, keep the old one up until the new one's files arrive,
    // so the viewer (and its fullscreen) stays mounted.
    if (selected?.primary_kind !== "image" || prod.primary_kind !== "image") detail = null;
    selected = prod;
    // On a phone, slide the catalog drawer away so the detail fills the screen.
    if (isMobile) navOpen = false;
    // Reveal it in the catalog (cards are collapsed by default; unranked
    // entries hide behind "+N more").
    open[prod.compo] = true;
    if (prod.rank == null) showRest[prod.compo] = true;
    // Music: cue the song, stopped — like a demo, it starts when you press play.
    // Its compo is the queue, so playback runs on down the list. Reopening the
    // song that is already playing leaves it alone.
    if (
      prod.primary_kind === "music" &&
      prod.primary_hash &&
      (playback.current?.hash !== prod.primary_hash || !playback.playing)
    ) {
      cueInOrder(compoTracks(prod.compo), toTrack(prod));
    }
    loadDetail(prod)
      .then((d) => {
        if (selected?.id === id) detail = d;
      })
      .catch((e) => {
        if (selected?.id !== id) return;
        error = String(e);
        detail = null;
      });
  });

  // When the queue moves on to another song, take the detail view with it — but
  // only if it was showing the song that just gave way.
  let followed: string | null = null;
  $effect(() => {
    const hash = playback.current?.hash ?? null;
    untrack(() => {
      const viewing = followed != null && selected?.primary_hash === followed;
      followed = hash;
      if (!viewing || !hash || selected?.primary_hash === hash) return;
      const prod = prods.find((p) => p.primary_hash === hash && p.compo === selected?.compo);
      if (prod) nav({ p: prod.id, f: null });
    });
  });

  // Catalog search: filters productions by title / group / compo. While a query
  // is active, every matching card is force-opened (see the template) so results
  // are visible without manual expansion.
  let query = $state("");
  const q = $derived(query.trim().toLowerCase());

  // Help / shortcuts overlay. `?` toggles it, Esc closes it (ignored while typing).
  let showHelp = $state(false);
  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
    if (e.key === "?") showHelp = !showHelp;
    else if (e.key === "Escape" && showHelp) showHelp = false;
  }
  function matches(p: Production): boolean {
    if (!q) return true;
    return (
      (p.title?.toLowerCase().includes(q) ?? false) ||
      (p.group?.toLowerCase().includes(q) ?? false) ||
      p.compo.toLowerCase().includes(q)
    );
  }

  // Group by compo. The party-info bits (Info, Misc) are surfaced first — handy
  // as an overview — then competitions in the order their categories are listed
  // in the party JSON (`order`), so the author controls the layout (e.g. music
  // compos together). Categories with no authored order fall to the end,
  // alphabetically. Empty groups (none of whose entries match the query) drop out.
  const FIRST = ["Info", "Misc"];
  const groups = $derived.by(() => {
    // Plain Map: a throwaway grouping recomputed each run, not reactive state.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const m = new Map<string, Production[]>();
    for (const p of prods) {
      if (!matches(p)) continue;
      const arr = m.get(p.compo);
      if (arr) arr.push(p);
      else m.set(p.compo, [p]);
    }
    const firstRank = (c: string) => (FIRST.includes(c) ? FIRST.indexOf(c) : FIRST.length);
    const ord = (es: Production[]) => es[0]?.order ?? Number.MAX_SAFE_INTEGER;
    return [...m.entries()].sort(
      ([a, ea], [b, eb]) =>
        firstRank(a) - firstRank(b) ||
        ord(ea) - ord(eb) ||
        a.localeCompare(b, undefined, { numeric: true }),
    );
  });

  // The transport's title doubles as "jump to the loaded song": select its
  // production, opening its player view. Offered only when that view isn't
  // already on screen, and only for a song from this party.
  const loadedProd = $derived.by(() => {
    const cur = playback.current;
    return cur ? prods.find((p) => p.primary_hash === cur.hash) : undefined;
  });
  const viewingLoaded = $derived.by(() => {
    if (!loadedProd || selected?.primary_hash !== loadedProd.primary_hash) return false;
    if (isMobile && navOpen) return false;
    if (!fileParam) return true;
    const file = detail?.files.find((f) => f.rel_path === fileParam);
    return !file || file.hash === loadedProd.primary_hash;
  });
  function openPlayingView() {
    if (!loadedProd) return;
    nav({ p: loadedProd.id, f: null });
    if (isMobile) navOpen = false;
  }

  // Collapsible category cards, closed by default — the left panel is a scannable
  // overview (Info/Misc first); open a card to see its entries.
  let open = $state<Record<string, boolean>>({});
  function toggle(compo: string) {
    open[compo] = !open[compo];
  }

  // The catalog left panel is a drawer — collapsible to give the detail/emulator
  // the full width.
  let navOpen = $state(true);

  // Within a card, show only the ranked entries (the competition top results)
  // by default; the unranked `rest/` productions hide behind "show more".
  let showRest = $state<Record<string, boolean>>({});

  function toTrack(p: Production): Track {
    return {
      hash: p.primary_hash as string,
      // Real filename (with extension) — the display prefers `title`, but the
      // player reads the extension off this to tune the boing ball's pixels.
      filename: p.primary_filename ?? p.title ?? "untitled",
      title: p.title,
      group: p.group,
    };
  }

  /** A compo in list order: ranked entries by placing, then the unranked. */
  function inListOrder(entries: Production[]): Production[] {
    const ranked = entries
      .filter((e) => e.rank != null)
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    return [...ranked, ...entries.filter((e) => e.rank == null)];
  }

  /** A compo's songs in list order, whatever the search box or "+N more" hides. */
  function compoTracks(compo: string): Track[] {
    return inListOrder(prods.filter((p) => p.compo === compo))
      .filter((p) => p.primary_kind === "music" && p.primary_hash)
      .map(toTrack);
  }

  // The pictures in the selected one's compo, for stepping through from the
  // viewer. None when it is the only one.
  const gallery = $derived.by(() => {
    const cur = selected;
    if (cur?.primary_kind !== "image") return undefined;
    const list = inListOrder(prods.filter((p) => p.compo === cur.compo)).filter(
      (p) => p.primary_kind === "image" && p.primary_hash,
    );
    const index = list.findIndex((p) => p.id === cur.id);
    if (index < 0 || list.length < 2) return undefined;
    const urls = (ps: Production[]) =>
      ps.flatMap((p) =>
        p.primary_hash && p.primary_filename ? [imageUrl(p.primary_hash, p.primary_filename)] : [],
      );
    const after = list.slice(index + 1, index + 3);
    const before = list.slice(Math.max(0, index - 2), index).reverse();
    return {
      index,
      total: list.length,
      pending: detail?.production.id !== cur.id,
      near: [...after, ...before],
      ahead: urls(after),
      behind: urls(before),
      step: (dir: 1 | -1) => {
        const next = list[index + dir];
        if (next) select(next);
      },
    };
  });

  $effect(() => {
    if (!gallery || gallery.pending) return;
    for (const p of gallery.near) loadDetail(p).catch(() => {}); // reported if opened
  });

  // ?f as it applies to the production on screen, which can briefly be the one
  // before the URL's (see the selection effect).
  let shownFile = $state<string | null>(null);
  $effect.pre(() => {
    if (!detail || detail.production.id === pid) shownFile = fileParam;
  });

  function select(p: Production) {
    // Write the selection to the URL; the effect above reacts and loads detail.
    nav({ p: p.id, f: null });
  }

  function clearSelection() {
    // Drop the selection from the URL (the effect clears selected/detail), stop
    // any playing music (the X closes the view, so the player goes with it), and
    // reveal the catalog drawer so you can pick another — forced open on both
    // desktop (if collapsed) and mobile (where it's the full-screen list).
    stopPlayback();
    nav({ p: null, f: null });
    navOpen = true;
  }

  function mediumIcon(m: string) {
    if (m === "music") return Music;
    if (m === "graphics") return ImageIcon;
    if (m === "animation") return Film;
    return Monitor;
  }
</script>

<svelte:window onkeydown={onKey} />

<header>
  <button
    class="navtoggle"
    onclick={() => (navOpen = !navOpen)}
    title="Toggle list"
    aria-label="Toggle list"
  >
    <PanelLeft size={18} />
  </button>
  <!-- The party name is the way home — click it to return to the parties list. -->
  <a class="title" href="/" title="Back to parties">{slug}</a>
  <span class="sub">{prods.length} productions</span>
  <button class="navtoggle" onclick={() => (showHelp = true)} title="Help (?)" aria-label="Help">
    <CircleHelp size={18} />
  </button>
  <Settings />
</header>

<main>
  {#if error}
    <p class="error">{error}</p>
  {:else if loading && prods.length === 0}
    <p class="loading">Loading the archive… (if it's still indexing, this can take a moment.)</p>
  {/if}

  <div class="cols" class:nav-hidden={!navOpen}>
    <section class="catalog">
      <div class="catalog-inner">
        <div class="searchbar">
          <Search size={14} />
          <input
            type="search"
            placeholder="Search title, group, compo…"
            bind:value={query}
            aria-label="Search productions"
          />
          {#if q}
            <button class="clearq" onclick={() => (query = "")} aria-label="Clear search">
              <X size={14} />
            </button>
          {/if}
        </div>
        {#each groups as [compo, entries] (compo)}
          {@const isOpen = open[compo] || !!q}
          <div class="cat" class:open={isOpen}>
            <button class="cathead" onclick={() => toggle(compo)} aria-expanded={isOpen}>
              <ChevronRight class="chev" size={14} />
              {#key entries[0]?.medium}
                {@const Icon = mediumIcon(entries[0]?.medium ?? "")}
                <Icon class="catkind" size={14} />
              {/key}
              <span class="catname">{compo}</span>
              <span class="catcount">{entries.length}</span>
            </button>
            {#if isOpen}
              {@const all = inListOrder(entries)}
              {@const ranked = all.filter((e) => e.rank != null)}
              {@const rest = all.filter((e) => e.rank == null)}
              {@const list = q || showRest[compo] || ranked.length === 0 ? all : ranked}
              <ul use:listKeys>
                {#each list as p (p.id)}
                  <li>
                    <button
                      class:sel={selected?.id === p.id}
                      class:playing={p.primary_hash != null &&
                        p.primary_hash === playback.current?.hash}
                      class:missing={p.missing}
                      disabled={p.missing}
                      title={p.missing
                        ? "Not archived — entry placed in the compo but the file was never uploaded"
                        : undefined}
                      onclick={() => select(p)}
                    >
                      <span class="rank">{p.rank ?? ""}</span>
                      <span class="name">
                        {#if p.group}<b>{p.group}</b>&nbsp;—&nbsp;{/if}{p.title ?? "(untitled)"}
                        {#if p.missing}<span class="tag">not archived</span>{/if}
                      </span>
                      {#if p.points != null}
                        <span class="pts">{p.points}p</span>
                      {/if}
                    </button>
                  </li>
                {/each}
              </ul>
              {#if !q && ranked.length > 0 && rest.length > 0}
                <button class="more" onclick={() => (showRest[compo] = !showRest[compo])}>
                  {showRest[compo] ? "Show less" : `+${rest.length} more`}
                </button>
              {/if}
            {/if}
          </div>
        {:else}
          <p class="noresults">No productions match “{query}”.</p>
        {/each}
      </div>
    </section>

    <section class="detail">
      {#if !selected}
        <p class="muted">Select a production.</p>
      {:else}
        {@const prod = selected}
        <div class="dhead">
          <div class="dhead-info">
            <h2>{prod.title ?? "(untitled)"}</h2>
            <p class="credit">
              {prod.group ? `${prod.group} · ` : ""}{prod.compo}
              {#if prod.rank}· #{prod.rank}{/if}
              {#if prod.points != null}· {prod.points} pts{/if}
            </p>
            {#if detail?.meta}
              <p class="meta">
                {detail.meta.type_long ?? ""}
                {#if detail.meta.channels}· {detail.meta.channels} ch{/if}
                {#if detail.meta.instruments}· {detail.meta.instruments} ins{/if}
                {#if detail.meta.tracker}· {detail.meta.tracker}{/if}
              </p>
            {/if}
          </div>
          <button class="unselect" onclick={clearSelection} title="Close" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <!-- One unified two-pane browser handles every production type: the
				     primary file (auto-selected) opens its "star" viewer — emulator
				     (DOS/C64/Amiga), music player, image or video — and the other
				     files (NFO, screenshots) open in the same pane. -->
        {#if detail}
          <FileBrowser
            files={detail.files}
            primary={detail.production.primary_hash}
            platform={detail.production.platform}
            prodId={detail.production.id}
            {gallery}
            {kickstart}
            {kickstartA500}
            {kickstartA4000}
            initialFile={shownFile}
            onfile={(relPath) => nav({ f: relPath })}
          />
        {/if}
      {/if}
    </section>
  </div>

  <!-- Global now-playing bar: spans both panes and stays visible whenever a
	     track is loaded, so music keeps its controls even after you navigate to
	     another production. The title jumps back to the playing entry. -->
  {#if showHelp}
    <div class="modal-bg">
      <button class="modal-scrim" aria-label="close" onclick={() => (showHelp = false)}></button>
      <div
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-label="help and shortcuts"
        tabindex="-1"
        use:trapFocus
      >
        <div class="help-head">
          <h3>Help &amp; shortcuts</h3>
          <button class="navtoggle" onclick={() => (showHelp = false)} aria-label="close">
            <X size={16} />
          </button>
        </div>
        <dl class="keys">
          <dt><kbd>?</kbd></dt>
          <dd>toggle this help</dd>
          <dt><kbd>Esc</kbd></dt>
          <dd>close this dialog</dd>
          <dt><kbd>←</kbd> <kbd>→</kbd></dt>
          <dd>previous / next picture (or swipe)</dd>
          <dt><kbd>F</kbd></dt>
          <dd>picture fullscreen</dd>
        </dl>
        <ul class="tips">
          <li>Click a production to open it — its main file opens automatically.</li>
          <li>Pick other files (screenshots, NFO) from the list beside the viewer.</li>
          <li>Right-click a file, or hold it on a touch screen, to download it.</li>
          <li>
            For DOS / Amiga / C64 entries, press <strong>Launch</strong> to run the emulator, then click
            the screen and type — many demos wait for a keypress.
          </li>
          <li>
            Click the <strong>now-playing title</strong> in the bar to jump back to the loaded song.
          </li>
          <li>A song starts when you press play, then its category plays on down the list.</li>
          <li>Click the party name (top-left) to return to all parties.</li>
          <li>Search filters productions by title, group, or compo.</li>
        </ul>
      </div>
    </div>
  {/if}

  <div class="musicbar">
    <Transport
      onOpenView={loadedProd && !viewingLoaded ? openPlayingView : undefined}
      showPos={false}
      stepControls={playback.queueLength > 1}
      shuffleControl={false}
    />
  </div>
</main>

<style>
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    /* Clear the iOS status bar (translucent, full-bleed under viewport-fit=cover)
       + the landscape notch. env() is 0 where there's no inset. */
    padding: calc(14px + var(--safe-top, env(safe-area-inset-top, 0px)))
      calc(20px + var(--safe-right, env(safe-area-inset-right, 0px))) 14px
      calc(20px + var(--safe-left, env(safe-area-inset-left, 0px)));
    border-bottom: 1px solid var(--border);
  }
  .navtoggle {
    color: var(--text);
    display: grid;
    place-items: center;
    background: none;
    border: 0;
    cursor: pointer;
    padding: 0;
  }
  .navtoggle:hover {
    color: var(--halo-accent-ink);
  }
  .title {
    margin: 0;
    font-family: var(--font-retro);
    font-size: 18px;
    color: var(--accent);
    text-decoration: none;
  }
  .title:hover {
    text-decoration: underline;
  }
  .sub {
    color: var(--muted);
    font-size: 13px;
    margin-right: auto;
  }
  /* Help overlay — shell from @scene/design/modal.css; sits above the viewer
     chrome and runs a touch wider/roomier than the settings card. */
  .modal-bg {
    --modal-z: 30;
    --modal-max-w: 460px;
    --modal-gap: 12px;
  }
  .help-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .help-head h3 {
    margin: 0;
    font-size: 14px;
  }
  .keys {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px 12px;
    margin: 0;
    font-size: 13px;
  }
  .keys dt {
    display: flex;
    gap: 4px;
  }
  .keys dd {
    margin: 0;
    align-self: center;
    color: var(--muted);
  }
  kbd {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    line-height: 1;
    padding: 3px 6px;
    background: var(--panel-hi);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text);
  }
  .tips {
    margin: 0;
    padding-left: 18px;
    font-size: 13px;
    line-height: 1.6;
    color: var(--muted);
  }
  .tips strong {
    color: var(--text);
  }
  main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    padding: 0;
    /* Positioning context for the mobile catalog drawer (see @media below). */
    position: relative;
  }
  /* The now-playing bar is main's last child, i.e. the screen bottom — keep its
     controls above the iOS home indicator; the panel fill spans the inset so the
     bar still meets the edge. */
  .musicbar {
    padding-bottom: var(--safe-bottom, env(safe-area-inset-bottom, 0px));
    background: var(--panel);
  }
  .cols {
    display: grid;
    grid-template-columns: 340px 1fr;
    flex: 1;
    min-height: 0;
    transition: grid-template-columns 0.22s ease;
  }
  .cols.nav-hidden {
    grid-template-columns: 0px 1fr;
  }
  .cols.nav-hidden .catalog {
    border-right-color: transparent;
  }
  /* The grid item only clips; the fixed-width inner keeps its layout so the
	   shrinking track slides it out cleanly instead of reflowing/wrapping its
	   text. (Same trick the FileBrowser list drawer uses.) */
  .catalog {
    overflow: hidden;
    border-right: 1px solid var(--border);
  }
  .catalog-inner {
    width: 340px;
    height: 100%;
    overflow-x: hidden;
    overflow-y: auto;
    padding: 12px 14px;
  }
  .cat {
    border: 1px solid var(--border);
    border-radius: 6px;
    margin-bottom: 6px;
    overflow: hidden;
  }
  .cathead {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 7px 9px;
    border: 0;
    background: var(--panel);
    color: var(--text);
    cursor: pointer;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .cathead:hover {
    background: var(--panel-hi);
  }
  .cathead :global(.chev) {
    transition: transform 0.12s ease;
    color: var(--muted);
  }
  .cat.open .cathead :global(.chev) {
    transform: rotate(90deg);
  }
  .cathead :global(.catkind) {
    flex: 0 0 auto;
    color: var(--muted);
  }
  .catname {
    flex: 1;
    text-align: left;
    font-weight: 600;
  }
  .catcount {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .catalog ul {
    list-style: none;
    margin: 0;
    padding: 4px;
    border-top: 1px solid var(--border);
  }
  .catalog ul button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    text-align: left;
    padding: 5px 8px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text);
    cursor: pointer;
    font-size: 13px;
  }
  .catalog ul button:hover {
    background: var(--panel-hi);
  }
  .catalog ul button.playing {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .catalog ul button.playing .name {
    color: var(--halo-accent-ink);
  }
  .catalog ul button.sel {
    background: var(--accent-dim);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .searchbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    margin-bottom: 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--muted);
  }
  .searchbar input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    outline: none;
  }
  .clearq {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .clearq:hover {
    color: var(--halo-accent-ink);
  }
  .noresults {
    color: var(--muted);
    font-size: 13px;
    padding: 8px 4px;
  }
  .more {
    width: 100%;
    padding: 5px;
    border: 0;
    border-top: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  .more:hover {
    background: var(--panel-hi);
    color: var(--text);
  }
  .rank {
    flex: 0 0 22px;
    text-align: right;
    color: var(--muted);
    font-family: var(--font-mono-retro);
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pts {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--muted);
    font-size: 11px;
  }
  /* Muted text is too faint on a tinted row. */
  .catalog ul button:is(:hover, .sel) :is(.rank, .pts) {
    color: var(--text);
  }
  /* Ranked but never archived — shown for completeness, not playable. */
  .catalog ul button.missing {
    opacity: 0.65;
    cursor: default;
  }
  .tag {
    margin-left: 6px;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--muted);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    vertical-align: middle;
  }
  .detail {
    overflow: hidden;
    min-height: 0;
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .dhead {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .dhead-info {
    flex: 1;
    min-width: 0;
  }
  .unselect {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    cursor: pointer;
  }
  .unselect:hover {
    border-color: var(--accent);
    color: var(--halo-accent-ink);
  }
  .dhead h2 {
    margin: 0;
    font-size: 20px;
  }
  .credit {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 13px;
  }
  .meta {
    color: var(--muted);
    font-size: 13px;
    margin: 0;
  }
  .error {
    color: var(--halo-danger);
    padding: 0 20px;
  }
  .loading {
    color: var(--muted);
    padding: 12px 20px;
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
  }
  @media (max-width: 640px) {
    /* Single-pane: the detail fills the screen; the catalog is an off-canvas
		   drawer that slides in over it, toggled by the header list button and
		   auto-closed on selection (so the player/emulator gets the whole phone). */
    .cols,
    .cols.nav-hidden {
      grid-template-columns: 1fr;
    }
    .catalog {
      position: absolute;
      inset: 0;
      z-index: 8;
      width: 100%;
      background: var(--bg);
      border-right: 0;
      transform: translateX(0);
      transition: transform 0.22s ease;
    }
    .cols.nav-hidden .catalog {
      transform: translateX(-100%);
      border-right-color: var(--border);
      box-shadow: none;
    }
    .catalog-inner {
      width: 100%;
    }
    .detail {
      padding: 12px;
    }
  }
</style>
