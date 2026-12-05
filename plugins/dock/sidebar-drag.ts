// Drag a chat from bb's sidebar onto the Dock page to dock it.
//
// bb's sidebar rows use a custom pointer drag (not HTML5 drag and drop) whose
// drop targets are private to bb. This content script watches the same
// pointer gesture from outside: it notes which sidebar row was pressed, and
// once the pointer is over the Dock page (any element marked data-dock-drop)
// it cancels bb's own drag with a pointercancel, so bb shows no split overlay
// and does not replace the page. Releasing there docks the chat. Releasing
// anywhere else does nothing. Docked chats' composers are left alone, so a
// row dropped on a composer still becomes an @-mention as usual.

const ROW = "[data-sidebar-thread-id]";
const SIDEBAR = '[data-sidebar="sidebar"]';
const DROP = "[data-dock-drop]";
const COMPOSER = "[data-app-composer]";

export interface SidebarDragState {
  threadId: string;
  label: string;
  /** True while the pointer is over a Dock drop zone. */
  over: boolean;
}

let state: SidebarDragState | null = null;
const listeners = new Set<() => void>();
const dropHandlers = new Set<(threadId: string) => void>();

function set(next: SidebarDragState | null): void {
  if (next?.threadId === state?.threadId && next?.over === state?.over) return;
  state = next;
  for (const listener of listeners) listener();
}

export function getSidebarDrag(): SidebarDragState | null {
  return state;
}

export function subscribeSidebarDrag(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The Dock page registers here while it is mounted. */
export function onSidebarDrop(handler: (threadId: string) => void): () => void {
  dropHandlers.add(handler);
  return () => dropHandlers.delete(handler);
}

function overDropZone(x: number, y: number): boolean {
  let zone = false;
  for (const element of document.elementsFromPoint(x, y)) {
    if (element.closest(COMPOSER) !== null) return false;
    if (element.closest(DROP) !== null) zone = true;
  }
  return zone;
}

/** Installs the window listeners; returns the cleanup. */
export function installSidebarDrag(signal: AbortSignal): void {
  let pressed: { threadId: string; label: string; edge: number } | null = null;
  let cancelledHost = false;
  let sendingCancel = false;
  const options = { capture: true, signal } as const;

  const reset = () => {
    pressed = null;
    cancelledHost = false;
    set(null);
  };

  window.addEventListener(
    "pointerdown",
    (event) => {
      reset();
      if (event.button !== 0 || dropHandlers.size === 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest(ROW);
      const sidebar = row?.closest(SIDEBAR);
      const threadId = row?.getAttribute("data-sidebar-thread-id");
      if (!row || !sidebar || !threadId) return;
      pressed = {
        threadId,
        label: row.getAttribute("title") ?? row.getAttribute("aria-label")?.split(", ")[0] ?? threadId,
        edge: sidebar.getBoundingClientRect().right,
      };
    },
    options,
  );

  window.addEventListener(
    "pointermove",
    (event) => {
      if (pressed === null) return;
      // Like bb, the drag starts once the pointer leaves the sidebar.
      if (event.clientX <= pressed.edge) {
        if (state !== null) set({ threadId: pressed.threadId, label: pressed.label, over: false });
        return;
      }
      const over = overDropZone(event.clientX, event.clientY);
      if (over && !cancelledHost) {
        cancelledHost = true;
        sendingCancel = true;
        try {
          window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: event.pointerId }));
        } finally {
          sendingCancel = false;
        }
      }
      set({ threadId: pressed.threadId, label: pressed.label, over });
    },
    options,
  );

  window.addEventListener(
    "pointerup",
    (event) => {
      const current = state;
      const dropped = pressed !== null && current !== null && overDropZone(event.clientX, event.clientY);
      reset();
      if (dropped && current !== null) {
        for (const handler of dropHandlers) handler(current.threadId);
      }
    },
    options,
  );

  window.addEventListener(
    "pointercancel",
    () => {
      if (!sendingCancel) reset();
    },
    options,
  );

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") reset();
    },
    options,
  );
}
