// bb-plugin-dock — frontend.
//
// Dock any chat from its thread menu (or several at once from a multi-select),
// then open the Dock page to work in all of them side by side. The grid picks
// its column count from the window size and the number of docked chats, so
// two chats sit side by side, four make a 2x2, nine a 3x3, and on a phone
// they stack.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as GROUPS,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useSidebarThreads as useSidebarThreads,
  ThreadChat,
  ThreadTitle,
  useBbNavigate,
  useRealtime,
  useRpc,
  type PluginRpcClient,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server";
import { getSidebarDrag, installSidebarDrag, onSidebarDrop, subscribeSidebarDrag } from "./sidebar-drag";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type DockRpc = PluginRpcClient<typeof rpcContract>;

/** Must match DOCK_CHANGED in server.ts (not imported: keeps zod out of the bundle). */
const DOCK_CHANGED = "dock-changed";
const MAX_DOCKED = 24;
const PANEL_PATH = "dock";

// Layout tuning. A pane narrower or shorter than this stops being usable.
const MIN_PANE_W = 380;
const MIN_PANE_H = 340;
const COMPACT_BELOW = 720;
const GAP = 8;
const COLUMNS_KEY = "bb-plugin-dock:columns";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The docked thread ids, kept current by the server's realtime signal. */
function useDock() {
  const rpc = useRpc<typeof rpcContract>();
  const [ids, setIds] = useState<readonly string[] | null>(null);
  const refetch = useCallback(() => {
    rpc.call("dock_get").then(
      (state) => setIds(state.threadIds),
      (error) => toast.error(`Dock: ${message(error)}`),
    );
  }, [rpc]);
  useEffect(() => {
    refetch();
  }, [refetch]);
  useRealtime(DOCK_CHANGED, refetch);
  return { rpc, ids, setIds, refetch };
}

async function runDock(
  rpc: DockRpc,
  method: "dock_add" | "dock_remove",
  threadIds: string[],
): Promise<boolean> {
  try {
    await rpc.call(method, { threadIds });
    return true;
  } catch (error) {
    toast.error(message(error));
    return false;
  }
}

// ---------------------------------------------------------------- layout

interface GridLayout {
  cols: number;
  /** Null: rows share the height evenly (no scroll). Number: fixed px rows. */
  rowHeight: number | null;
}

/**
 * Pick the column count that gives every pane the most usable room.
 * For each candidate column count, score = how far the smaller dimension of a
 * pane clears its minimum. The best score wins; ties go to fewer columns
 * (wider panes read better). If nothing fits on one screen, keep panes at a
 * usable size and let the grid scroll.
 */
export function computeLayout(
  n: number,
  width: number,
  height: number,
  forcedCols: number | null,
): GridLayout {
  if (n <= 0 || width <= 0 || height <= 0) return { cols: 1, rowHeight: null };
  if (width < COMPACT_BELOW) {
    return n === 1
      ? { cols: 1, rowHeight: null }
      : { cols: 1, rowHeight: Math.max(MIN_PANE_H, Math.round(height * 0.85)) };
  }
  const fits = (cols: number) => {
    const rows = Math.ceil(n / cols);
    const paneW = (width - GAP * (cols - 1)) / cols;
    const paneH = (height - GAP * (rows - 1)) / rows;
    return { rows, score: Math.min(paneW / MIN_PANE_W, paneH / MIN_PANE_H) };
  };
  if (forcedCols !== null) {
    const cols = Math.min(forcedCols, n);
    const { score } = fits(cols);
    return { cols, rowHeight: score >= 1 ? null : MIN_PANE_H };
  }
  let best = 1;
  let bestScore = -1;
  for (let cols = 1; cols <= n; cols += 1) {
    const { score } = fits(cols);
    if (score > bestScore + 1e-6) {
      best = cols;
      bestScore = score;
    }
  }
  if (bestScore >= 1) return { cols: best, rowHeight: null };
  // Too many to fit: as many usable columns as the width allows, then scroll.
  const cols = Math.max(
    1,
    Math.min(n, Math.floor((width + GAP) / (MIN_PANE_W + GAP))),
  );
  return { cols, rowHeight: MIN_PANE_H };
}

function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}

function useColumnsPreference(): [number | null, (value: number | null) => void] {
  const [value, setValue] = useState<number | null>(() => {
    const raw = Number(globalThis.localStorage?.getItem(COLUMNS_KEY));
    return Number.isInteger(raw) && raw >= 1 && raw <= 6 ? raw : null;
  });
  const update = useCallback((next: number | null) => {
    setValue(next);
    if (next === null) globalThis.localStorage?.removeItem(COLUMNS_KEY);
    else globalThis.localStorage?.setItem(COLUMNS_KEY, String(next));
  }, []);
  return [value, update];
}

// ---------------------------------------------------------------- page

function DockPage() {
  const { rpc, ids, setIds } = useDock();
  const { threads, status } = useSidebarThreads();
  const navigate = useBbNavigate();
  const byId = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread])),
    [threads],
  );
  const [maximised, setMaximised] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [forcedCols, setForcedCols] = useColumnsPreference();
  const grid = useElementSize<HTMLDivElement>();

  const docked = ids ?? [];
  const sidebarDrag = useSyncExternalStore(subscribeSidebarDrag, getSidebarDrag, getSidebarDrag);
  const [paneDrag, setPaneDrag] = useState<{ id: string; overId: string | null } | null>(null);

  // A chat dragged in from the sidebar and released on this page.
  const dockedRef = useRef(docked);
  dockedRef.current = docked;
  useEffect(
    () =>
      onSidebarDrop((threadId) => {
        if (dockedRef.current.includes(threadId)) {
          toast.message("That chat is already docked.");
          return;
        }
        setIds([...dockedRef.current, threadId]);
        void runDock(rpc, "dock_add", [threadId]);
      }),
    [rpc, setIds],
  );

  // NavAIgate rail rows use a native browser drag carrying this payload.
  const [railDrag, setRailDrag] = useState(false);
  const railDepth = useRef(0);
  const dockDropped = (raw: string) => {
    const threadIds = parseRailDrag(raw).filter((id) => !dockedRef.current.includes(id));
    if (threadIds.length === 0) {
      toast.message("Already docked.");
      return;
    }
    const room = MAX_DOCKED - dockedRef.current.length;
    if (room <= 0) {
      toast.error(`The Dock holds at most ${MAX_DOCKED} chats.`);
      return;
    }
    const added = threadIds.slice(0, room);
    setIds([...dockedRef.current, ...added]);
    void runDock(rpc, "dock_add", added);
  };

  const moveTo = (id: string, targetId: string) => {
    const from = docked.indexOf(id);
    const to = docked.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...docked];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setIds(next);
    rpc.call("dock_set_order", { threadIds: next }).catch((error) => toast.error(message(error)));
  };
  const shown = maximised !== null && docked.includes(maximised) ? [maximised] : docked;
  const layout = computeLayout(shown.length, grid.width, grid.height, forcedCols);

  const reorder = (id: string, delta: number) => {
    const from = docked.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= docked.length) return;
    const next = [...docked];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setIds(next); // optimistic; the realtime refetch confirms
    rpc.call("dock_set_order", { threadIds: next }).catch((error) => toast.error(message(error)));
  };
  const undock = (id: string) => {
    if (maximised === id) setMaximised(null);
    setIds(docked.filter((other) => other !== id));
    void runDock(rpc, "dock_remove", [id]);
  };

  return (
    <div
      data-dock-drop
      className="relative flex h-full min-h-0 flex-1 flex-col"
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes(RAIL_MIME)) return;
        railDepth.current += 1;
        setRailDrag(true);
      }}
      onDragLeave={(event) => {
        if (!event.dataTransfer.types.includes(RAIL_MIME)) return;
        railDepth.current = Math.max(0, railDepth.current - 1);
        if (railDepth.current === 0) setRailDrag(false);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(RAIL_MIME)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(RAIL_MIME)) return;
        event.preventDefault();
        railDepth.current = 0;
        setRailDrag(false);
        dockDropped(event.dataTransfer.getData(RAIL_MIME));
      }}
    >
      {railDrag ? <SidebarDropOverlay label="" over /> : null}
      {sidebarDrag !== null && !railDrag ? <SidebarDropOverlay label={sidebarDrag.label} over={sidebarDrag.over} /> : null}
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {ids === null ? "Loading" : `${docked.length} of ${MAX_DOCKED} chats docked`}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {docked.length > 1 && maximised === null ? (
            <ColumnsControl value={forcedCols} max={Math.min(6, docked.length)} onChange={setForcedCols} />
          ) : null}
          {maximised !== null ? (
            <Button variant="ghost" size="sm" onClick={() => setMaximised(null)}>
              <Icon name="Minimize2" className="size-4" />
              Show all
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => setPicking((open) => !open)} aria-expanded={picking}>
            <Icon name="Plus" className="size-4" />
            Add chats
          </Button>
          {docked.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMaximised(null);
                setIds([]);
                rpc.call("dock_clear").catch((error) => toast.error(message(error)));
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>
      </header>

      {picking ? (
        <ThreadPicker
          threads={threads}
          loading={status === "loading"}
          docked={docked}
          onAdd={(threadIds) => void runDock(rpc, "dock_add", threadIds)}
          onClose={() => setPicking(false)}
        />
      ) : null}

      <div ref={grid.ref} className="relative min-h-0 flex-1 overflow-y-auto p-2">
        {ids === null ? null : docked.length === 0 ? (
          <EmptyDock onAdd={() => setPicking(true)} />
        ) : (
          <div
            className="grid min-h-0"
            style={{
              gap: GAP,
              gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
              gridAutoRows: layout.rowHeight === null ? "minmax(0, 1fr)" : `${layout.rowHeight}px`,
              height: layout.rowHeight === null ? "100%" : undefined,
            }}
          >
            {shown.map((id, index) => (
              <DockPane
                key={id}
                threadId={id}
                thread={byId.get(id) ?? null}
                threadsLoading={status === "loading"}
                isFirst={index === 0}
                isLast={index === shown.length - 1}
                isMaximised={maximised === id}
                canReorder={maximised === null && docked.length > 1}
                onMove={(delta) => reorder(id, delta)}
                onToggleMaximise={() => setMaximised((current) => (current === id ? null : id))}
                onOpen={() => navigate.toThread(id)}
                onUndock={() => undock(id)}
                dragState={
                  paneDrag === null ? "none" : paneDrag.id === id ? "dragging" : paneDrag.overId === id ? "target" : "none"
                }
                onPaneDragStart={() => setPaneDrag({ id, overId: null })}
                onPaneDragOver={() => setPaneDrag((current) => (current === null || current.overId === id ? current : { ...current, overId: id }))}
                onPaneDrop={(sourceId) => {
                  moveTo(sourceId, id);
                  setPaneDrag(null);
                }}
                onPaneDragEnd={() => setPaneDrag(null)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ColumnsControl({
  value,
  max,
  onChange,
}: {
  value: number | null;
  max: number;
  onChange: (value: number | null) => void;
}) {
  const options: (number | null)[] = [null, ...Array.from({ length: max }, (_, i) => i + 1)];
  return (
    <div role="group" aria-label="Columns" className="mr-1 hidden items-center rounded-md border border-border p-0.5 md:flex">
      {options.map((option) => (
        <button
          key={option ?? "auto"}
          type="button"
          aria-pressed={value === option}
          title={option === null ? "Fit columns to the window" : `${option} column${option === 1 ? "" : "s"}`}
          onClick={() => onChange(option)}
          className={cn(
            "h-6 min-w-6 rounded px-1.5 text-xs text-muted-foreground hover:text-foreground",
            value === option && "bg-accent text-foreground",
          )}
        >
          {option ?? "Auto"}
        </button>
      ))}
    </div>
  );
}

function IconButton({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <span title={label} className="inline-flex shrink-0">
      <Button
        variant="ghost"
        size="icon"
        className="size-6 text-muted-foreground hover:text-foreground"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} className="size-3.5" />
      </Button>
    </span>
  );
}

function DockPane({
  threadId,
  thread,
  threadsLoading,
  isFirst,
  isLast,
  isMaximised,
  canReorder,
  onMove,
  onToggleMaximise,
  onOpen,
  onUndock,
  dragState,
  onPaneDragStart,
  onPaneDragOver,
  onPaneDrop,
  onPaneDragEnd,
}: {
  threadId: string;
  thread: PluginSidebarThread | null;
  threadsLoading: boolean;
  isFirst: boolean;
  isLast: boolean;
  isMaximised: boolean;
  canReorder: boolean;
  onMove: (delta: number) => void;
  onToggleMaximise: () => void;
  onOpen: () => void;
  onUndock: () => void;
  dragState: "none" | "dragging" | "target";
  onPaneDragStart: () => void;
  onPaneDragOver: () => void;
  onPaneDrop: (sourceId: string) => void;
  onPaneDragEnd: () => void;
}) {
  // A thread the sidebar does not know (archived or deleted) gets a stub
  // with an Undock button, never a blank box.
  const missing = thread === null && !threadsLoading;
  return (
    <section
      aria-label={thread?.displayTitle ?? threadId}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card transition-opacity",
        dragState === "dragging" && "opacity-40",
        dragState === "target" && "ring-2 ring-primary",
      )}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(PANE_MIME)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onPaneDragOver();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(PANE_MIME)) return;
        event.preventDefault();
        const sourceId = event.dataTransfer.getData(PANE_MIME);
        if (sourceId !== "") onPaneDrop(sourceId);
      }}
    >
      <div
        draggable={canReorder}
        onDragStart={(event) => {
          event.dataTransfer.setData(PANE_MIME, threadId);
          event.dataTransfer.effectAllowed = "move";
          onPaneDragStart();
        }}
        onDragEnd={onPaneDragEnd}
        title={canReorder ? "Drag to move this chat" : undefined}
        className={cn(
          "flex h-8 shrink-0 items-center gap-1 border-b border-border px-2",
          canReorder && "cursor-grab active:cursor-grabbing",
        )}
      >
        {canReorder ? <span aria-hidden="true" className="shrink-0 select-none text-[10px] leading-none tracking-[-2px] text-muted-foreground">⋮⋮</span> : null}
        {thread !== null ? (
          <ThreadStatusGlyph indicator={thread.indicator} archived={thread.isArchived} size="compact" />
        ) : null}
        <button
          type="button"
          onClick={onOpen}
          title="Open this chat full size"
          className="min-w-0 flex-1 truncate text-left text-xs font-medium hover:underline"
        >
          {thread !== null ? <ThreadTitle threadId={threadId} /> : missing ? "Chat not found" : threadId}
        </button>
        {canReorder ? (
          <>
            <IconButton label="Move left" icon="ChevronLeft" disabled={isFirst} onClick={() => onMove(-1)} />
            <IconButton label="Move right" icon="ChevronRight" disabled={isLast} onClick={() => onMove(1)} />
          </>
        ) : null}
        <IconButton
          label={isMaximised ? "Show all chats" : "Maximise"}
          icon={isMaximised ? "Minimize2" : "Maximize2"}
          onClick={onToggleMaximise}
        />
        <IconButton label="Open in thread view" icon="ExternalLink" onClick={onOpen} />
        <IconButton label="Undock" icon="X" onClick={onUndock} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {missing ? (
          <div className="m-auto max-w-xs p-4 text-center text-xs text-muted-foreground">
            This chat is archived, deleted or on another bb. Undock it to free the slot.
          </div>
        ) : (
          <ThreadChat threadId={threadId} variant="compact" layout="contained" className="min-h-0 flex-1" />
        )}
      </div>
    </section>
  );
}

const PANE_MIME = "application/x-bb-dock-pane";
/** Set by the NavAIgate skin's rail rows: {"id","projectId","title","ids"?}. */
const RAIL_MIME = "application/x-nav-thread";
const THREAD_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function parseRailDrag(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as { id?: unknown; ids?: unknown };
    const ids = Array.isArray(value.ids) ? value.ids : [value.id];
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && THREAD_ID.test(id)))];
  } catch {
    return [];
  }
}

function SidebarDropOverlay({ label, over }: { label: string; over: boolean }) {
  return (
    <div
      aria-live="polite"
      className={cn(
        "pointer-events-none absolute inset-2 z-[1000] flex items-center justify-center rounded-xl border-2 border-dashed transition-colors",
        over ? "border-primary bg-primary/10" : "border-border bg-background/40",
      )}
    >
      <div className="rounded-lg bg-card px-4 py-2 text-sm shadow-lg">
        {over ? "Drop to dock" : "Drag here to dock"}
        {label !== "" ? <span className="font-medium"> {label}</span> : " this chat"}
      </div>
    </div>
  );
}

function EmptyDock({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-lg border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">
      <Icon name="GridView" className="mx-auto mb-3 size-6" />
      <p className="text-foreground">Nothing docked yet.</p>
      <p className="mt-1">
        Drag a chat here from the sidebar, or pick Dock from any chat's menu.
      </p>
      <Button variant="outline" size="sm" className="mt-4" onClick={onAdd}>
        <Icon name="Plus" className="size-4" />
        Add chats
      </Button>
    </div>
  );
}

function ThreadPicker({
  threads,
  loading,
  docked,
  onAdd,
  onClose,
}: {
  threads: readonly PluginSidebarThread[];
  loading: boolean;
  docked: readonly string[];
  onAdd: (threadIds: string[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const available = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return threads
      .filter((thread) => !thread.isArchived && !docked.includes(thread.id))
      .filter((thread) => needle === "" || thread.displayTitle.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt)
      .slice(0, 40);
  }, [threads, docked, query]);
  const pinned = threads.filter(
    (thread) => thread.isPinned && !thread.isArchived && !docked.includes(thread.id),
  );
  const room = MAX_DOCKED - docked.length;
  return (
    <div className="border-b border-border bg-card px-3 py-2">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
          }}
          placeholder="Search chats to dock"
          aria-label="Search chats to dock"
          className="h-8"
        />
        {pinned.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            disabled={room <= 0}
            onClick={() => onAdd(pinned.slice(0, room).map((thread) => thread.id))}
          >
            <Icon name="Pin" className="size-4" />
            Dock pinned ({Math.min(pinned.length, room)})
          </Button>
        ) : null}
        <IconButton label="Close" icon="X" onClick={onClose} />
      </div>
      <ul className="mt-2 max-h-64 overflow-y-auto">
        {loading ? <PickerNote>Loading chats</PickerNote> : null}
        {!loading && available.length === 0 ? <PickerNote>No matching chats.</PickerNote> : null}
        {available.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              disabled={room <= 0}
              onClick={() => onAdd([thread.id])}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50"
            >
              <ThreadStatusGlyph indicator={thread.indicator} size="compact" />
              <span className="min-w-0 flex-1 truncate">{thread.displayTitle}</span>
              {thread.isPinned ? <Icon name="Pin" className="size-3 text-muted-foreground" /> : null}
              <Icon name="Plus" className="size-3.5 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PickerNote({ children }: { children: ReactNode }) {
  return <li className="px-2 py-1.5 text-sm text-muted-foreground">{children}</li>;
}

// ---------------------------------------------------------------- thread menu

interface DockActionData {
  docked: ReadonlySet<string>;
  rpc: DockRpc;
}

function useDockActionData(): DockActionData {
  const { rpc, ids } = useDock();
  const docked = useMemo(() => new Set(ids ?? []), [ids]);
  return { docked, rpc };
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "sidebar-drag",
    mount({ signal }) {
      installSidebarDrag(signal);
    },
  });
  app.slots.navPanel({
    id: "dock",
    title: "Dock",
    icon: "GridView",
    path: PANEL_PATH,
    component: DockPage,
  });

  app.slots.experimental_threadAction<DockActionData>({
    id: "dock",
    title: "Dock",
    icon: "GridView",
    group: GROUPS.organize,
    order: 5,
    useData: useDockActionData,
    item: ({ thread, data, navigate }) => {
      if (data === undefined) return null;
      const isDocked = data.docked.has(thread.id);
      return isDocked
        ? {
            label: "Undock",
            detail: "Remove from the Dock",
            icon: "PinOff",
            run: async () => {
              await runDock(data.rpc, "dock_remove", [thread.id]);
            },
          }
        : {
            label: "Dock",
            detail: "Work on it side by side in the Dock",
            icon: "GridView",
            run: async () => {
              if (!(await runDock(data.rpc, "dock_add", [thread.id]))) return;
              toast.success("Docked", {
                action: { label: "Open Dock", onClick: () => navigate.toPluginPanel(PANEL_PATH) },
              });
            },
          };
    },
    experimental_bulkItem: ({ threads, data, navigate }) => {
      if (data === undefined) return null;
      const ids = threads.map((thread) => thread.id);
      const allDocked = ids.every((id) => data.docked.has(id));
      return allDocked
        ? {
            label: `Undock ${ids.length} chats`,
            icon: "PinOff",
            run: async () => {
              await runDock(data.rpc, "dock_remove", ids);
            },
          }
        : {
            label: `Dock ${ids.length} chats`,
            icon: "GridView",
            run: async () => {
              if (await runDock(data.rpc, "dock_add", ids)) navigate.toPluginPanel(PANEL_PATH);
            },
          };
    },
  });
});
