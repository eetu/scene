<script lang="ts">
  // Draws the open context menu (see menu.svelte.ts). Mount once, at the app root.
  import { closeMenu, menu, type MenuItem } from "./menu.svelte";

  let el = $state<HTMLElement | null>(null);
  let left = $state(0);
  let top = $state(0);

  // Keep the whole menu on screen, and take focus so the arrow keys work.
  $effect(() => {
    const m = menu.open;
    if (!m || !el) return;
    left = Math.max(8, Math.min(m.x, window.innerWidth - el.offsetWidth - 8));
    top = Math.max(8, Math.min(m.y, window.innerHeight - el.offsetHeight - 8));
    const before = document.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  });

  function pick(item: MenuItem) {
    closeMenu();
    item.run();
  }

  // Capture phase: while a menu is up, no key reaches the app behind it.
  function onKey(e: KeyboardEvent) {
    if (!menu.open || !el) return;
    e.stopPropagation();
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      closeMenu();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...el.querySelectorAll<HTMLElement>("button:not([disabled])")];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? at + 1 : at < 0 ? items.length - 1 : at - 1;
    items[(next + items.length) % items.length].focus();
  }
  function onOutside(e: Event) {
    if (menu.open && !el?.contains(e.target as Node)) closeMenu();
  }
</script>

<svelte:window
  onkeydowncapture={onKey}
  onpointerdowncapture={onOutside}
  onwheelcapture={onOutside}
  onresize={closeMenu}
  onblur={closeMenu}
/>

{#if menu.open}
  <div
    bind:this={el}
    class="menu"
    role="menu"
    tabindex="-1"
    aria-label={menu.open.title}
    style:left="{left}px"
    style:top="{top}px"
  >
    <div class="title">{menu.open.title}</div>
    {#each menu.open.items as item (item.label)}
      <button role="menuitem" disabled={item.disabled} onclick={() => pick(item)}>
        <span>{item.label}</span>
        {#if item.hint}<span class="hint">{item.hint}</span>{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .menu {
    position: fixed;
    z-index: 100;
    min-width: 180px;
    max-width: min(320px, calc(100vw - 16px));
    padding: 4px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
    outline: none;
  }
  .title {
    padding: 5px 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: 12px;
  }
  button {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  button:hover:not(:disabled),
  button:focus-visible {
    background: var(--accent-dim);
    outline: none;
  }
  button:disabled {
    color: var(--muted);
    cursor: default;
  }
  .hint {
    color: var(--muted);
    font-size: 12px;
  }
  button:is(:hover, :focus-visible):not(:disabled) .hint {
    color: var(--text);
  }
  @media (pointer: coarse) {
    button {
      padding: 11px 10px;
    }
  }
</style>
