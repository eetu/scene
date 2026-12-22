// The app's one context menu. A row opts in with `use:contextMenu`, and the
// <ContextMenu /> mounted once at the app root draws whichever is open.

export type MenuItem = {
  /** A verb. */
  label: string;
  /** A fact about the item: a size, a count, or why it is disabled. */
  hint?: string;
  disabled?: boolean;
  run: () => void;
};
/** What was clicked on, named as the menu's heading, and what can be done to it. */
export type MenuSpec = { title: string; items: MenuItem[] };

export const menu = $state<{ open: (MenuSpec & { x: number; y: number }) | null }>({ open: null });

export function openMenu(x: number, y: number, spec: MenuSpec) {
  menu.open = { ...spec, x, y };
}
export function closeMenu() {
  menu.open = null;
}

const HOLD_MS = 500;
const HOLD_SLOP = 10; // px of travel before a press is a scroll, not a hold

/** Open a menu on right-click, the keyboard's menu key, or a touch hold. iOS
 *  Safari sends no `contextmenu` for a hold, so touch is timed here. */
export function contextMenu(node: HTMLElement, spec: () => MenuSpec) {
  let make = spec;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  let x0 = 0;
  let y0 = 0;

  function cancelHold() {
    if (timer) clearTimeout(timer);
    timer = null;
  }
  function onContextMenu(e: MouseEvent) {
    e.preventDefault();
    cancelHold();
    if (held) return; // Android sends its own after our hold has already opened one
    const box = node.getBoundingClientRect();
    const fromKeyboard = e.clientX === 0 && e.clientY === 0;
    openMenu(
      fromKeyboard ? box.left + 12 : e.clientX,
      fromKeyboard ? box.bottom : e.clientY,
      make(),
    );
  }
  // Rows may act on focus; a right-press must not focus them.
  function onMouseDown(e: MouseEvent) {
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) e.preventDefault();
  }
  function onPointerDown(e: PointerEvent) {
    held = false;
    cancelHold();
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    x0 = e.clientX;
    y0 = e.clientY;
    timer = setTimeout(() => {
      timer = null;
      held = true;
      openMenu(x0, y0, make());
    }, HOLD_MS);
  }
  function onPointerMove(e: PointerEvent) {
    if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > HOLD_SLOP) cancelHold();
  }
  // The click that ends a hold is not a tap on the row.
  function onClick(e: MouseEvent) {
    if (!held) return;
    held = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  node.style.setProperty("-webkit-touch-callout", "none");
  node.style.userSelect = "none";
  node.style.setProperty("-webkit-user-select", "none");
  node.addEventListener("contextmenu", onContextMenu);
  node.addEventListener("mousedown", onMouseDown);
  node.addEventListener("pointerdown", onPointerDown);
  node.addEventListener("pointermove", onPointerMove);
  node.addEventListener("pointerup", cancelHold);
  node.addEventListener("pointercancel", cancelHold);
  node.addEventListener("click", onClick, true);

  return {
    update(next: () => MenuSpec) {
      make = next;
    },
    destroy() {
      cancelHold();
      node.removeEventListener("contextmenu", onContextMenu);
      node.removeEventListener("mousedown", onMouseDown);
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerup", cancelHold);
      node.removeEventListener("pointercancel", cancelHold);
      node.removeEventListener("click", onClick, true);
    },
  };
}
