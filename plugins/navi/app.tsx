// bb-plugin-navi frontend.
//
// Surfaces:
//  - Rail panel "Navi": meeting library + detail with actions
//  - Navi dropdown in the thread header: recorder and transcript picker
//  - Composer: live-call banner, "+" menu rows, and a meeting picker popup
//  - Upcoming calendar meetings: listed in the dropdown, and offered for
//    recording above the message box when one starts
//
// Attaching a meeting inserts a plugin mention pill (provider "meeting"); the
// server's mention provider resolves it to the notes and transcript at send.
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  definePluginApp,
  Markdown,
  useBbNavigate,
  useComposer,
  useComposers,
  useRealtime,
  useRpc,
  type ComposerInsertPart,
  type ExperimentalBadge,
  type PluginComposerApi,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { ActionRun, LibraryState, Meeting, MeetingDetailDto, NaviStatus, rpcContract, SpeakersState } from "./server";
import type { RecordingState, UpcomingState } from "./lib/navi-recording";
import { describeUpcoming, planUpcoming, pruneDismissed, type UpcomingItem, type UpcomingPlan } from "./lib/navi-upcoming";
import { MENTION_PROVIDER, NAVI_CHANGED, PANEL_PATH } from "./lib/shared";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import "./thread-rail.css";

const ICON = (name: string) => `navi/${name}`;

// ---------------------------------------------------------------------------
// Actions: each attaches the meeting and drafts a prompt for the agent.
// Every one is preview-only; the skill in skills/navi-meetings repeats that.
// ---------------------------------------------------------------------------
interface Action {
  id: string;
  label: string;
  icon: string;
  prompt: string;
  /** Needs other meetings or tools, so it always opens a chat and never runs on the meeting's page. */
  chatOnly?: boolean;
}
const MEETING_ACTIONS: Action[] = [
  { id: "chat", label: "Chat about this", icon: ICON("chat"), prompt: "What came out of this meeting, and what do I owe people?" },
  { id: "email", label: "Draft follow-up email", icon: ICON("mail"), prompt: "Draft a follow-up email to the attendees of this meeting. Preview only; do not send." },
  { id: "decisions", label: "Log decisions and risks", icon: ICON("decisions"), prompt: "Pull the decisions and risks from this meeting and list them as a preview of log entries. Show me the preview and write nothing until I say yes." },
  { id: "tracker", label: "Preview tracker rows", icon: ICON("tracker"), prompt: "List this meeting's action items and decisions as tracker rows you would add or update, and show them to me. Preview only; do not write to any tracker." },
  { id: "brief", label: "Add to brief", icon: ICON("brief"), prompt: "Pull anything from this meeting that belongs in my next brief: wins, decisions, escalations, resources, and roadblocks. Preview only." },
  { id: "wins", label: "Find wins to log", icon: ICON("win"), prompt: "Find any wins for me in this meeting and propose short entries for my wins log. Show them before adding anything." },
  { id: "compare", label: "Compare with last call", icon: ICON("compare"), prompt: "Find the previous meeting with the same people or topic with navi_search and compare: what changed, what is still open, and what slipped.", chatOnly: true },
];
const LIVE_ACTIONS: Action[] = [
  { id: "catchup", label: "Catch me up", icon: ICON("live"), prompt: "Catch me up on this call: what we have covered, decisions so far, open questions, and actions with owners. Keep it short enough to read mid-call." },
  { id: "just-said", label: "What was just said", icon: ICON("chat"), prompt: "What was said in the last five minutes of this call? Use navi_live with lastMin 5." },
  { id: "prep", label: "Prep me from past calls", icon: ICON("history"), prompt: "Using navi_search, find my earlier meetings with the people or topic on this call and tell me what we decided last time and what is still open." },
];

// ---------------------------------------------------------------------------
// Data hooks
// ---------------------------------------------------------------------------
let latestStatus: NaviStatus | null = null;

function useNaviStatus(): NaviStatus | null {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<NaviStatus | null>(latestStatus);
  const refetch = useCallback(() => {
    rpc.call("navi_status").then(
      (s) => {
        latestStatus = s;
        setStatus(s);
      },
      () => undefined,
    );
  }, [rpc]);
  useEffect(() => {
    refetch();
    const t = setInterval(refetch, 60_000);
    return () => clearInterval(t);
  }, [refetch]);
  useRealtime(NAVI_CHANGED, refetch);
  return status;
}

// The unfiltered meeting list from the last read, so a view that opens again
// shows its rows in the first frame while the fresh read is on its way.
let latestMeetings: Meeting[] | null = null;
let latestMeetingsText = "";

function shownMeetings(all: Meeting[]): Meeting[] {
  return all.filter((m) => m.hasContent || m.live);
}

/** Keeps the unfiltered list. An unchanged read returns the list already held, so no row is drawn again. */
function keepMeetings(all: Meeting[]): Meeting[] {
  const next = shownMeetings(all);
  const text = JSON.stringify(next);
  if (latestMeetings && text === latestMeetingsText) return latestMeetings;
  latestMeetings = next;
  latestMeetingsText = text;
  return next;
}

function useMeetings(query: string): { meetings: Meeting[] | null; error: string | null } {
  const rpc = useRpc<typeof rpcContract>();
  const [meetings, setMeetings] = useState<Meeting[] | null>(query ? null : latestMeetings);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may land, so a slow answer to an older search
  // cannot replace the rows of the current one.
  const newest = useRef(0);
  const refetch = useCallback(() => {
    const request = ++newest.current;
    rpc.call("navi_list", { query, limit: 2000 }).then(
      (r) => {
        if (request !== newest.current) return;
        setMeetings(query ? shownMeetings(r.meetings) : keepMeetings(r.meetings));
        setError(null);
      },
      (e: unknown) => {
        if (request === newest.current) setError(e instanceof Error ? e.message : String(e));
      },
    );
  }, [rpc, query]);
  useEffect(() => {
    const t = setTimeout(refetch, query ? 150 : 0);
    return () => clearTimeout(t);
  }, [refetch, query]);
  useRealtime(NAVI_CHANGED, refetch);
  return { meetings, error };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// The shared Navi library (folders, memberships). Null until first read.
let latestLibrary: LibraryState | null = null;

function useLibrary(): { lib: LibraryState | null; refetch: () => void } {
  const rpc = useRpc<typeof rpcContract>();
  const [lib, setLib] = useState<LibraryState | null>(latestLibrary);
  const refetch = useCallback(() => {
    rpc.call("navi_library").then(
      (s) => {
        latestLibrary = s;
        setLib(s);
      },
      (e: unknown) => setLib({ available: false, reason: errText(e), folders: [], memberships: [] }),
    );
  }, [rpc]);
  useEffect(() => {
    refetch();
  }, [refetch]);
  // Folder changes made elsewhere (another window, the CLI) show up on focus
  // and every 30s while this view is visible.
  useEffect(() => {
    const onFocus = () => refetch();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, 30_000);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [refetch]);
  useRealtime(NAVI_CHANGED, refetch);
  return { lib, refetch };
}

function useMeeting(id: string | null): {
  meeting: MeetingDetailDto | null | undefined;
  error: string | null;
  refetch: () => void;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [meeting, setMeeting] = useState<MeetingDetailDto | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    if (!id) return;
    rpc.call("navi_get", { id }).then(
      (r) => {
        setMeeting(r.meeting);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [rpc, id]);
  useEffect(() => {
    setMeeting(undefined);
    refetch();
  }, [refetch]);
  useRealtime(NAVI_CHANGED, refetch);
  return { meeting, error, refetch };
}

// ---------------------------------------------------------------------------
// Composer bridge: every composer mounts a tiny banner component that
// registers its handle against its DOM root, so a drop can find the exact
// composer under the pointer and a new thread can be seeded after navigation.
// ---------------------------------------------------------------------------
const composerRegistry = new Map<HTMLElement, PluginComposerApi>();
let pendingNewThreadParts: ComposerInsertPart[] | null = null;

function pillFor(m: Pick<Meeting, "id" | "title" | "createdAt" | "live">): ComposerInsertPart {
  const title = m.title.length > 60 ? `${m.title.slice(0, 57)}...` : m.title;
  return {
    provider: MENTION_PROVIDER,
    id: m.live ? "live" : m.id,
    label: m.live ? `Live call: ${title}` : `${title} (${m.createdAt.slice(0, 10)})`,
  };
}

function partsFor(m: Pick<Meeting, "id" | "title" | "createdAt" | "live">, prompt?: string): ComposerInsertPart[] {
  return [pillFor(m), prompt ? ` ${prompt}` : " "];
}

function transcriptParts(m: Pick<Meeting, "id" | "title" | "live">, prompt?: string): ComposerInsertPart[] {
  const title = m.title.length > 60 ? `${m.title.slice(0, 57)}...` : m.title;
  // A saved draft follows this recording even after a different meeting starts.
  return [
    { provider: MENTION_PROVIDER, id: m.id, label: `${m.live ? "Live transcript" : "Transcript"}: ${title}` },
    prompt ? ` ${prompt}` : " ",
  ];
}

function attach(composer: PluginComposerApi, parts: ComposerInsertPart[]): void {
  composer.insert(parts, { at: "end", block: true });
  composer.focus();
}

function applyPending(composer: PluginComposerApi): void {
  if (pendingNewThreadParts && composer.scope.kind === "new-thread") {
    const parts = pendingNewThreadParts;
    pendingNewThreadParts = null;
    // Let the compose screen settle its project selection first.
    setTimeout(() => attach(composer, parts), 150);
  }
}

function ComposerBridge() {
  const composer = useComposer();
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (composer.scope.kind === "queued-message") return;
    const root = ref.current?.closest<HTMLElement>("[data-app-composer]") ?? null;
    if (root) composerRegistry.set(root, composer);
    applyPending(composer);
    return () => {
      if (root && composerRegistry.get(root) === composer) composerRegistry.delete(root);
    };
  }, [composer]);
  return <span ref={ref} aria-hidden="true" className="hidden" />;
}

function composerAt(x: number, y: number): { element: HTMLElement; composer: PluginComposerApi | null } | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const root = el.closest<HTMLElement>("[data-app-composer]");
    if (root) return { element: root, composer: composerRegistry.get(root) ?? null };
  }
  return null;
}

/** Open a new thread with the meeting attached and the prompt drafted. */
function useStartThread() {
  const nav = useBbNavigate();
  const status = useNaviStatus();
  return useCallback(
    (m: Meeting, prompt?: string) => {
      pendingNewThreadParts = partsFor(m, prompt);
      nav.toCompose({ projectId: status?.projectId ?? undefined, focusPrompt: true });
      // If the compose screen's composer is already mounted (split view), apply now.
      for (const c of composerRegistry.values()) {
        if (c.scope.kind === "new-thread") {
          applyPending(c);
          break;
        }
      }
    },
    [nav, status?.projectId],
  );
}

// ---------------------------------------------------------------------------
// Pointer drag: drag a meeting row onto any composer on screen.
// ---------------------------------------------------------------------------
function useDragToComposer(m: Meeting, fallback: (() => PluginComposerApi | null) | null) {
  const dragged = useRef(false);
  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button, a, input")) return;
      const sx = e.clientX;
      const sy = e.clientY;
      let ghost: HTMLDivElement | null = null;
      let lit: HTMLElement | null = null;
      dragged.current = false;
      const light = (el: HTMLElement | null) => {
        if (el === lit) return;
        if (lit) {
          lit.style.outline = "";
          lit.style.outlineOffset = "";
        }
        lit = el;
        if (lit) {
          lit.style.outline = "2px solid var(--brand)";
          lit.style.outlineOffset = "2px";
        }
      };
      const move = (ev: PointerEvent) => {
        if (!ghost) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
          dragged.current = true;
          ghost = document.createElement("div");
          ghost.setAttribute("data-bb-plugin", "navi");
          ghost.textContent = m.live ? `Live call: ${m.title}` : m.title;
          Object.assign(ghost.style, {
            position: "fixed",
            left: "0px",
            top: "0px",
            zIndex: "99999",
            pointerEvents: "none",
            maxWidth: "280px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            padding: "4px 10px",
            borderRadius: "6px",
            fontSize: "12px",
            background: "var(--popover)",
            color: "var(--popover-foreground)",
            border: "1px solid var(--border)",
            boxShadow: "var(--shadow-md)",
          } satisfies Partial<CSSStyleDeclaration>);
          document.body.appendChild(ghost);
          document.body.style.cursor = "grabbing";
        }
        ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 10}px)`;
        light(composerAt(ev.clientX, ev.clientY)?.element ?? null);
      };
      const done = (ev: PointerEvent, drop: boolean) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        light(null);
        ghost?.remove();
        document.body.style.cursor = "";
        if (!drop || !ghost) return;
        const hit = composerAt(ev.clientX, ev.clientY);
        const target = hit?.composer ?? (hit ? fallback?.() ?? null : null);
        if (target) attach(target, partsFor(m));
      };
      const up = (ev: PointerEvent) => done(ev, true);
      const cancel = (ev: PointerEvent) => done(ev, false);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
    },
    [m, fallback],
  );
  return { onPointerDown, wasDragged: () => dragged.current };
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------
function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
function groupOf(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  if (days < 14) return "Last week";
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function LiveDot() {
  return (
    <span className="relative inline-flex size-2 shrink-0">
      <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-60" />
      <span className="relative inline-flex size-2 rounded-full bg-destructive" />
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function ActionChips({
  actions,
  onRun,
  busy,
}: {
  actions: Action[];
  onRun: (a: Action) => void;
  /** Ids of actions that are running; their chips wait. */
  busy?: ReadonlySet<string>;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={busy?.has(a.id)}
          onClick={() => onRun(a)}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground hover:border-ring hover:bg-state-hover disabled:cursor-default disabled:opacity-60"
        >
          <Icon name={a.icon} className="size-3.5" />
          {busy?.has(a.id) ? "Working…" : a.label}
        </button>
      ))}
    </div>
  );
}

type ActionMode = "here" | "chat";
const ACTION_MODE_STORE = "navi.actions.mode";

function storedActionMode(): ActionMode {
  try {
    return window.localStorage.getItem(ACTION_MODE_STORE) === "chat" ? "chat" : "here";
  } catch {
    return "here";
  }
}

/**
 * "Act on it" on a finished meeting. The user chooses where an action runs:
 * here (Claude Code answers with no window and no tools, and the answer shows
 * on this page) or in a new chat with the meeting attached, as before.
 */
function MeetingActions({ meeting, actions, onStart }: {
  meeting: MeetingDetailDto;
  actions: Action[];
  onStart: (m: Meeting, prompt?: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [mode, setMode] = useState<ActionMode>(storedActionMode);
  const [runs, setRuns] = useState<ActionRun[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const noteId = meeting.id;

  const call = useCallback(
    async (action: "list" | "run" | "discard", item?: Action) => {
      try {
        const out = await rpc.call("navi_action", {
          noteId,
          action,
          ...(item ? { actionId: item.id, prompt: item.prompt } : {}),
        });
        setRuns(out.runs);
        setError(null);
      } catch (failure: unknown) {
        setError(errText(failure));
      }
    },
    [rpc, noteId],
  );
  useEffect(() => {
    setRuns([]);
    setError(null);
    void call("list");
  }, [call]);
  const working = runs.some((run) => run.state === "working");
  useEffect(() => {
    if (!working) return;
    const poll = window.setInterval(() => void call("list"), 3_000);
    return () => window.clearInterval(poll);
  }, [working, call]);

  const choose = (next: ActionMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(ACTION_MODE_STORE, next);
    } catch {
      // The choice then lasts until reload.
    }
  };
  const busy = useMemo(() => new Set(runs.filter((run) => run.state === "working").map((run) => run.actionId)), [runs]);
  const byId = useMemo(() => new Map(actions.map((action) => [action.id, action])), [actions]);
  const tab = (value: ActionMode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === value}
      onClick={() => choose(value)}
      className={cn(
        "rounded-md px-2.5 py-1 text-xs",
        mode === value ? "bg-state-active text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Act on it</h3>
        <div role="group" aria-label="Where actions run" className="inline-flex gap-0.5 rounded-lg border border-border p-0.5">
          {tab("here", "Run here")}
          {tab("chat", "Open in a chat")}
        </div>
      </div>
      <ActionChips
        actions={actions}
        busy={busy}
        onRun={(action) => {
          if (mode === "chat" || action.chatOnly) onStart(meeting, action.prompt);
          else void call("run", action);
        }}
      />
      <p className="text-xs text-muted-foreground">
        {mode === "here"
          ? "Each runs here with Claude Code and shows its answer below. It reads this meeting only, has no tools, and writes and sends nothing. “Compare with last call” needs your other meetings, so it opens a chat."
          : "Each opens a new thread with this meeting attached and the request drafted. You press send; anything outward stays a preview until you say yes."}
      </p>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {runs.map((run) => {
        const action = byId.get(run.actionId);
        const label = action?.label ?? run.actionId;
        return (
          <section key={run.actionId} aria-label={label} className="navi-rise space-y-2 rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13px] font-medium">{label}</p>
              {run.state === "ready" ? (
                <p className="text-[11px] text-muted-foreground">
                  {run.model} · {run.seconds} s · {fmtTime(run.finishedAt)}
                </p>
              ) : null}
            </div>
            {run.state === "working" ? (
              <p role="status" className="text-xs text-muted-foreground">Working on it. A long call takes a minute or two. You can leave this page.</p>
            ) : run.state === "failed" ? (
              <p role="alert" className="text-xs text-destructive">{run.error}</p>
            ) : (
              <div className="text-sm">
                <Markdown content={run.text} />
              </div>
            )}
            {run.state === "working" ? null : (
              <div className="flex flex-wrap gap-2">
                {run.state === "ready" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(run.text).then(() => {
                        setCopied(run.actionId);
                        window.setTimeout(() => setCopied((current) => (current === run.actionId ? null : current)), 1_500);
                      });
                    }}
                  >
                    {copied === run.actionId ? "Copied" : "Copy"}
                  </Button>
                ) : null}
                {action ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => void call("run", action)}>
                    {run.state === "failed" ? "Try again" : "Run again"}
                  </Button>
                ) : null}
                {action ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => onStart(meeting, action.prompt)}>
                    Open in a chat
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void call("discard", action ?? { id: run.actionId, label, icon: "", prompt: "-" })}
                >
                  Discard
                </Button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function MeetingRow({
  m,
  active,
  onOpen,
  onAdd,
  dragFallback,
  addLabel,
}: {
  m: Meeting;
  active?: boolean;
  onOpen: () => void;
  onAdd?: () => void;
  dragFallback: (() => PluginComposerApi | null) | null;
  addLabel: string;
}) {
  const drag = useDragToComposer(m, dragFallback);
  const sub = m.live
    ? `Recording · ${m.durationMin} min so far`
    : [
        groupOf(m.createdAt) === "Today" ? fmtTime(m.createdAt) : `${fmtDay(m.createdAt)}, ${fmtTime(m.createdAt)}`,
        `${m.durationMin} min`,
        m.attendees.slice(0, 2).join(", "),
      ]
        .filter(Boolean)
        .join(" · ");
  return (
    <div
      role="button"
      tabIndex={0}
      data-navi-row=""
      data-navi-active-row={active ? "" : undefined}
      onPointerDown={drag.onPointerDown}
      onClick={() => {
        if (!drag.wasDragged()) onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      title="Drag into a message box, or click to open"
      className={cn(
        "group relative cursor-grab select-none rounded-lg border px-2.5 py-2 text-left active:cursor-grabbing",
        active ? "border-ring bg-state-active" : "border-border bg-card hover:border-ring",
        m.live && "border-destructive/60",
      )}
    >
      <div className="flex items-start gap-2 pr-6">
        {m.live ? <span className="mt-1.5"><LiveDot /></span> : null}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium leading-snug">{m.title}</div>
          <div className="truncate text-[11px] text-muted-foreground">{sub}</div>
        </div>
      </div>
      {onAdd ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAdd();
          }}
          aria-label={`${addLabel}: ${m.title}`}
          title={addLabel}
          className="absolute right-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="Plus" className="size-4" />
        </button>
      ) : null}
      {m.source ? (
        <span className="absolute bottom-1.5 right-2 text-[10px] text-muted-foreground" title={`Imported from ${m.source.provider}`}>
          {m.source.provider}
        </span>
      ) : !m.live && !m.filedPath ? (
        <span className="absolute bottom-1.5 right-2 text-[10px] text-muted-foreground" title="Not filed in the workspace yet">
          not filed
        </span>
      ) : null}
    </div>
  );
}

// Rows drawn at first, and added each time the reader nears the end. Drawing
// every meeting at once froze bb for a third of a second on open and on close.
const MEETING_FIRST_PAGE = 20;
const MEETING_PAGE = 30;

function MeetingList({
  meetings,
  activeId,
  onOpen,
  onAdd,
  dragFallback,
  addLabel,
  resetKey = "",
}: {
  meetings: Meeting[];
  activeId?: string | null;
  onOpen: (m: Meeting) => void;
  onAdd?: (m: Meeting) => void;
  dragFallback: (() => PluginComposerApi | null) | null;
  addLabel: string;
  /** A new value (a new search or filter) starts again from the first page. */
  resetKey?: string;
}) {
  const [page, setPage] = useState({ key: resetKey, count: MEETING_FIRST_PAGE });
  const count = page.key === resetKey ? page.count : MEETING_FIRST_PAGE;
  const more = meetings.length > count;
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !more) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        // A transition lets a scroll in progress keep its frames while the page is drawn.
        startTransition(() => setPage({ key: resetKey, count: count + MEETING_PAGE }));
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [more, count, resetKey]);
  const groups = useMemo(() => {
    const out: { label: string; items: Meeting[] }[] = [];
    for (const m of meetings.slice(0, count)) {
      const label = m.live ? "Now" : groupOf(m.createdAt);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(m);
      else out.push({ label, items: [m] });
    }
    return out;
  }, [meetings, count]);
  return (
    <div className="relative space-y-3">
      {/* Reaches 400px up from the end, so the next page is drawn before the reader arrives. */}
      {more ? (
        <div
          ref={sentinel}
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 w-px"
          // No scroll anchoring: as an anchor it would follow the end of the list
          // and load every page in a row.
          style={{ height: 400, maxHeight: "100%", overflowAnchor: "none" }}
        />
      ) : null}
      {groups.map((g) => (
        <section key={g.label} className="space-y-1.5">
          <h3 className="px-0.5 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">{g.label}</h3>
          {g.items.map((m) => (
            <MeetingRow
              key={m.id}
              m={m}
              active={activeId === m.id}
              onOpen={() => onOpen(m)}
              onAdd={onAdd ? () => onAdd(m) : undefined}
              dragFallback={dragFallback}
              addLabel={addLabel}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <Icon name="Search" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search meetings, people, topics"
        aria-label="Search meetings"
        className="h-8 pl-8 text-[13px]"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rail panel
// ---------------------------------------------------------------------------
function mmss(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Inline editor for one line's speaker. Enter saves, Escape cancels, empty resets. */
function SpeakerEdit({
  initial,
  listId,
  onSave,
  onCancel,
}: {
  initial: string;
  listId: string;
  onSave: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <input
      autoFocus
      list={listId}
      value={value}
      disabled={busy}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (!busy) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
        if (e.key === "Enter") {
          e.preventDefault();
          setBusy(true);
          onSave(value).finally(() => setBusy(false));
        }
      }}
      placeholder="Name (empty resets)"
      aria-label="Speaker name for this line"
      className="h-5 w-32 shrink-0 rounded border border-input bg-transparent px-1 text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

function TranscriptView({
  d,
  editable,
  onLabel,
}: {
  d: MeetingDetailDto;
  /** True when the shared library can save speaker names. */
  editable: boolean;
  onLabel: (lineIndex: number, name: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = useMemo(
    () => [...new Set([...d.attendees, ...d.transcript.map((l) => l.speaker ?? "")].filter(Boolean))].sort(),
    [d.attendees, d.transcript],
  );
  if (d.transcript.length === 0) return <p className="text-sm text-muted-foreground">No transcript.</p>;
  const listId = `navi-speakers-${d.id}`;
  const shown = open ? d.transcript : d.transcript.slice(0, 40);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {d.source
          ? `${d.transcriptLineCount} lines from ${d.source.provider}, with speaker names as recorded`
          : `${d.transcriptLineCount} lines · ${d.echoDropped} echo duplicates hidden · "You" is you, "Them" is everyone else`}
        {d.labelledLines ? ` · ${d.labelledLines} named by you` : ""}
        {editable ? " · Click a speaker to name that line" : ""}
      </p>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <datalist id={listId}>
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <div className="max-h-[480px] space-y-1 overflow-y-auto rounded-lg border border-border bg-card p-3 text-[13px] leading-relaxed">
        {shown.map((l, i) => {
          const label = l.speaker ?? (l.who === "you" ? "You" : "Them");
          const idx = l.lineIndex;
          return (
            <div key={idx ?? `i${i}`} className="flex gap-2">
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{mmss(l.atMs)}</span>
              {editable && idx !== undefined && editing === idx ? (
                <SpeakerEdit
                  initial={l.speaker ?? ""}
                  listId={listId}
                  onCancel={() => setEditing(null)}
                  onSave={(name) =>
                    onLabel(idx, name).then(
                      () => {
                        setError(null);
                        setEditing(null);
                      },
                      (e: unknown) => setError(errText(e)),
                    )
                  }
                />
              ) : editable && idx !== undefined ? (
                <button
                  type="button"
                  onClick={() => setEditing(idx)}
                  title="Name the speaker of this line"
                  className={cn(
                    "shrink-0 rounded text-[11px] font-medium hover:underline",
                    l.who === "you" ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {label}
                </button>
              ) : (
                <span className={cn("shrink-0 text-[11px] font-medium", l.who === "you" ? "text-foreground" : "text-muted-foreground")}>
                  {label}
                </span>
              )}
              <span className="min-w-0">{l.text}</span>
            </div>
          );
        })}
      </div>
      {d.transcript.length > 40 ? (
        <Button variant="ghost" size="sm" onClick={() => setOpen(!open)}>
          {open ? "Show less" : `Show all ${d.transcript.length} lines`}
        </Button>
      ) : null}
      {d.transcriptTruncated ? <p className="text-xs text-muted-foreground">Long call: agents read the full transcript in windows.</p> : null}
    </div>
  );
}

const SECTION_LABEL = "text-xs font-medium uppercase tracking-wide text-muted-foreground";

/** Folder chips with remove, add, new folder and suggestions for one meeting. */
function FoldersSection({ noteId }: { noteId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { lib, refetch } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [suggestions, setSuggestions] = useState<{ id: number; name: string; reason: string }[] | null>(null);
  useEffect(() => {
    setSuggestions(null);
    setError(null);
    setCreating(false);
  }, [noteId]);
  if (!lib) return null;
  if (!lib.available) {
    return <p className="text-xs text-muted-foreground">Folders: {lib.reason ?? "unavailable."}</p>;
  }
  const inIds = new Set(lib.memberships.filter((m) => m.noteId === noteId).map((m) => m.folderId));
  const mine = lib.folders.filter((f) => inIds.has(f.id));
  const others = lib.folders.filter((f) => !inIds.has(f.id));
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      refetch();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const assign = (folderId: number, assigned: boolean) => rpc.call("navi_folder_assign", { noteId, folderId, assigned });
  return (
    <div className="space-y-1.5">
      <h3 className={SECTION_LABEL}>Folders</h3>
      <div className="flex flex-wrap items-center gap-1.5">
        {mine.map((f) => (
          <span key={f.id} className="inline-flex items-center gap-1 rounded-md bg-secondary py-0.5 pl-2 pr-1 text-xs text-secondary-foreground">
            {f.name}
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove from ${f.name}`}
              title={`Remove from ${f.name}`}
              onClick={() => act(() => assign(f.id, false))}
              className="rounded text-muted-foreground hover:text-foreground"
            >
              <Icon name="X" className="size-3" />
            </button>
          </span>
        ))}
        {others.length ? (
          <select
            value=""
            disabled={busy}
            aria-label="Add to folder"
            onChange={(e) => {
              const id = Number(e.target.value);
              if (e.target.value !== "") act(() => assign(id, true));
            }}
            className="h-6 rounded-md border border-input bg-transparent px-1.5 text-xs text-muted-foreground"
          >
            <option value="">Add to folder…</option>
            {others.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        ) : null}
        {creating ? (
          <form
            className="inline-flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newName.trim();
              if (!name) return;
              act(async () => {
                const r = await rpc.call("navi_folder_create", { name });
                await assign(r.folder.id, true);
                setNewName("");
                setCreating(false);
              });
            }}
          >
            <Input
              autoFocus
              value={newName}
              disabled={busy}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setCreating(false);
              }}
              placeholder="Folder name"
              aria-label="New folder name"
              className="h-6 w-36 px-1.5 text-xs"
            />
            <Button type="submit" size="sm" variant="outline" disabled={busy || !newName.trim()} className="h-6 px-2">
              Create
            </Button>
          </form>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Plus" className="size-3" /> New folder
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const r = await rpc.call("navi_folder_suggest", { noteId });
              setSuggestions(r.suggestions);
            })
          }
          className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          Suggest
        </button>
      </div>
      {suggestions ? (
        suggestions.filter((sg) => !inIds.has(sg.id)).length ? (
          <ul className="space-y-1">
            {suggestions
              .filter((sg) => !inIds.has(sg.id))
              .map((sg) => (
                <li key={sg.id} className="flex items-start gap-2 text-xs">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act(() => assign(sg.id, true))}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 hover:border-ring hover:bg-state-hover"
                  >
                    <Icon name="Plus" className="size-3" /> {sg.name}
                  </button>
                  <span className="min-w-0 pt-0.5 text-muted-foreground">{sg.reason}</span>
                </li>
              ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No other folder suggestions.</p>
        )
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

type SpeakerTags = { matches: { lineIndex: number; name: string; cueStartMs: number; cueEndMs: number; reason: string }[]; applied: boolean | number };

/** Paste a WebVTT with named speakers, preview Navi's line matches, then confirm to save them. */
/**
 * Separate speakers: sends this call's kept audio to ElevenLabs when the user
 * confirms, then lets them put a name to each voice before anything is saved.
 * Shows nothing for a call the Navi app holds no audio for.
 */
function SpeakersSection({ noteId, onApplied }: { noteId: string; onApplied: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<SpeakersState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = useCallback(
    async (action: "status" | "start" | "apply" | "discard", send?: Record<string, string>) => {
      try {
        const next = await rpc.call("navi_speakers", { noteId, action, ...(send ? { names: send } : {}) });
        setState(next);
        setError(null);
        return next;
      } catch (failure: unknown) {
        setError(errText(failure));
        return null;
      }
    },
    [rpc, noteId],
  );

  useEffect(() => {
    setState(null);
    setConfirming(false);
    setNames({});
    setError(null);
    void act("status");
  }, [act]);
  // While ElevenLabs works, look again every few seconds.
  const working = state?.state === "working";
  useEffect(() => {
    if (!working) return;
    const poll = window.setInterval(() => void act("status"), 4_000);
    return () => window.clearInterval(poll);
  }, [working, act]);

  if (!state || (!state.audio && state.state === "idle")) return null;
  const frame = "space-y-2 rounded-lg border border-border bg-card p-3 text-xs";

  if (state.state === "ready") {
    return (
      <section aria-label="Separate speakers" className={frame}>
        <p className="font-medium text-[13px]">
          {state.speakers.length === 1 ? "One voice found" : `${state.speakers.length} voices found`}
        </p>
        <p className="text-muted-foreground">
          Put a name to each voice, then save. A voice left blank keeps its “Speaker” label.
          {state.side === "them" ? " Your own lines stay “You”." : ""}
        </p>
        {state.speakers.map((speaker) => (
          <div key={speaker.id} className="space-y-1 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
              <Input
                value={names[speaker.id] ?? ""}
                onChange={(event) => setNames((current) => ({ ...current, [speaker.id]: event.target.value }))}
                placeholder={speaker.label}
                aria-label={`Name for ${speaker.label}`}
                maxLength={120}
                className="h-7 max-w-56 text-xs"
              />
              <span className="text-muted-foreground">
                {speaker.lines} {speaker.lines === 1 ? "line" : "lines"}
              </span>
            </div>
            {speaker.samples.map((sample, index) => (
              <p key={index} className="truncate text-muted-foreground">“{sample}”</p>
            ))}
          </div>
        ))}
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const saved = await act("apply", names);
              setBusy(false);
              if (saved) onApplied();
            }}
          >
            {busy ? "Saving…" : "Save names"}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void act("discard")}>
            Discard
          </Button>
        </div>
      </section>
    );
  }

  if (working) {
    return (
      <section aria-label="Separate speakers" role="status" className={frame}>
        <p className="font-medium text-[13px]">Separating speakers…</p>
        <p className="text-muted-foreground">ElevenLabs is working on this call. A long call takes a few minutes. You can leave this page.</p>
      </section>
    );
  }

  const audio = state.audio;
  return (
    <section aria-label="Separate speakers" className={frame}>
      {state.state === "failed" ? <p role="alert" className="text-destructive">{state.error}</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      {!audio ? null : !state.hasKey ? (
        <p className="text-muted-foreground">
          Navi kept this call’s audio. To tell the speakers apart, add an ElevenLabs API key in the Navi plugin settings.
        </p>
      ) : confirming ? (
        <>
          <p>
            Send {state.side === "them" ? "the other side of this call" : "this call’s audio"} ({audio.minutes} min) to
            ElevenLabs? It costs about ${audio.costUsd.toFixed(2)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setConfirming(false);
                void act("start");
              }}
            >
              Send to ElevenLabs
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-muted-foreground">
            Navi kept this call’s audio
            {audio.deletedOn ? ` until ${fmtDay(audio.deletedOn)}` : ""}. Nothing is sent until you ask.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
            {state.state === "failed" ? "Try again" : "Separate speakers"}
          </Button>
        </div>
      )}
    </section>
  );
}

function VttSection({ noteId, onApplied }: { noteId: string; onApplied: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const [vtt, setVtt] = useState("");
  const [offset, setOffset] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SpeakerTags | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    setOpen(false);
    setVtt("");
    setOffset("");
    setPreview(null);
    setDone(null);
    setError(null);
  }, [noteId]);
  const offsetMs = offset.trim() === "" ? undefined : Math.round(Number(offset));
  const offsetBad = offsetMs !== undefined && !Number.isFinite(offsetMs);
  const run = (apply: boolean) => {
    setBusy(true);
    setError(null);
    rpc
      .call("navi_speaker_tags", { noteId, vtt, apply, ...(offsetMs !== undefined ? { offsetMs } : {}) })
      .then(
        (r) => {
          if (apply) {
            setDone(`Saved ${typeof r.applied === "number" ? r.applied : r.matches.length} speaker names.`);
            setPreview(null);
            onApplied();
          } else {
            setPreview(r);
            setDone(null);
          }
        },
        (e: unknown) => setError(errText(e)),
      )
      .finally(() => setBusy(false));
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
        Name speakers from a WebVTT transcript…
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">Name speakers from WebVTT</span>
        <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="text-muted-foreground hover:text-foreground">
          <Icon name="X" className="size-3.5" />
        </button>
      </div>
      <textarea
        value={vtt}
        onChange={(e) => {
          setVtt(e.target.value);
          setPreview(null);
        }}
        rows={5}
        placeholder={"WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Sarah Chen>Hello everyone"}
        aria-label="WebVTT transcript with speaker names"
        className="w-full rounded-md border border-input bg-transparent px-2 py-1 font-mono text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={offset}
          onChange={(e) => {
            setOffset(e.target.value);
            setPreview(null);
          }}
          inputMode="numeric"
          placeholder="Offset ms (optional)"
          aria-label="Offset in milliseconds"
          title="Time shift between the WebVTT and Navi's recording, in milliseconds"
          className="h-7 w-40 px-2 text-xs"
        />
        <Button size="sm" variant="outline" disabled={busy || !vtt.trim() || offsetBad} onClick={() => run(false)}>
          Preview matches
        </Button>
        {preview && preview.matches.length ? (
          <Button size="sm" disabled={busy} onClick={() => run(true)}>
            Apply {preview.matches.length} names
          </Button>
        ) : null}
      </div>
      {offsetBad ? <p className="text-xs text-destructive">Offset must be a number of milliseconds.</p> : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {done ? <p className="text-xs text-muted-foreground">{done}</p> : null}
      {preview ? (
        preview.matches.length === 0 ? (
          <p className="text-xs text-muted-foreground">No lines matched. Check the offset.</p>
        ) : (
          <div className="max-h-[220px] space-y-0.5 overflow-y-auto text-[11px]">
            {preview.matches.slice(0, 300).map((m) => (
              <div key={m.lineIndex} className="flex gap-2">
                <span className="shrink-0 font-mono text-muted-foreground">#{m.lineIndex}</span>
                <span className="shrink-0 font-mono text-muted-foreground">
                  {mmss(m.cueStartMs)}–{mmss(m.cueEndMs)}
                </span>
                <span className="shrink-0 font-medium">{m.name}</span>
                <span className="min-w-0 truncate text-muted-foreground" title={m.reason}>
                  {m.reason}
                </span>
              </div>
            ))}
            {preview.matches.length > 300 ? <p className="text-muted-foreground">…and {preview.matches.length - 300} more.</p> : null}
          </div>
        )
      ) : null}
    </div>
  );
}

function MeetingDetailView({ id, onStart }: { id: string; onStart: (m: Meeting, prompt?: string) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const { lib } = useLibrary();
  const { meeting: d, error, refetch } = useMeeting(id);
  const onLabel = useCallback(
    async (lineIndex: number, name: string) => {
      if (!d) return;
      await rpc.call("navi_speaker_label", { noteId: d.id, lineIndex, name });
      refetch();
    },
    [rpc, d, refetch],
  );
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (d === undefined) return <Empty>Loading meeting...</Empty>;
  if (d === null) return <Empty>Navi no longer has this meeting.</Empty>;
  const actions = d.live ? LIVE_ACTIONS : MEETING_ACTIONS;
  const notes = d.notesMd.replace(/^# .*\n/, "").trim();
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          {d.live ? <LiveDot /> : null}
          <h2 className="text-lg font-semibold leading-tight">{d.title}</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          {fmtDay(d.createdAt)} at {fmtTime(d.createdAt)} · {d.durationMin} min{d.live ? " so far" : ""}
          {d.calendarEvent ? ` · ${d.calendarEvent}` : ""}
        </p>
        {d.attendees.length || d.topics.length ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {d.attendees.map((a) => (
              <span key={a} className="rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">{a}</span>
            ))}
            {d.topics.map((t) => (
              <span key={t} className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">#{t}</span>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {d.source
            ? `Imported from ${d.source.provider}${d.source.folders.length ? ` · ${d.source.folders.join(", ")}` : ""}`
            : d.filedPath
              ? `Filed at ${d.filedPath}`
              : d.live
                ? "Recording now"
                : "Not filed in the workspace yet"}
        </p>
      </div>
      <FoldersSection noteId={d.id} />
      {d.live ? (
        <div className="space-y-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Act on it</h3>
          <ActionChips actions={actions} onRun={(a) => onStart(d, a.prompt)} />
          <p className="text-xs text-muted-foreground">
            Each opens a new thread with this meeting attached and the request drafted. You press send; anything outward stays a preview until you say yes.
          </p>
        </div>
      ) : (
        <MeetingActions meeting={d} actions={actions} onStart={onStart} />
      )}
      {notes ? (
        <div className="rounded-lg border border-border bg-card p-4">
          <Markdown content={notes} />
        </div>
      ) : (
        <Empty>{d.live ? "Navi writes its notes when the call ends." : "No notes for this call."}</Empty>
      )}
      {d.myNotes.trim() ? (
        <div className="space-y-1">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your typed notes</h3>
          <div className="rounded-lg border border-border bg-card p-3 text-sm whitespace-pre-wrap">{d.myNotes}</div>
        </div>
      ) : null}
      <div className="space-y-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Transcript</h3>
        {lib?.available && !d.live && d.transcript.length ? <SpeakersSection noteId={d.id} onApplied={refetch} /> : null}
        <TranscriptView d={d} editable={Boolean(lib?.available)} onLabel={onLabel} />
        {lib?.available && !d.live && d.transcript.length ? <VttSection noteId={d.id} onApplied={refetch} /> : null}
      </div>
    </div>
  );
}

function FolderFilter({
  lib,
  folderId,
  onChange,
}: {
  lib: LibraryState | null;
  folderId: number | null;
  onChange: (id: number | null) => void;
}) {
  if (!lib) return null;
  if (!lib.available) return <p className="text-[11px] text-muted-foreground">{lib.reason}</p>;
  if (lib.folders.length === 0) return <p className="text-[11px] text-muted-foreground">No folders yet. Add one from a meeting.</p>;
  return (
    <select
      value={folderId ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      aria-label="Filter by folder"
      className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-[13px]"
    >
      <option value="">All meetings</option>
      {lib.folders.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name} ({f.count})
        </option>
      ))}
    </select>
  );
}

/** Explicit ask: starts a thread in the Navi project that may read only this folder. */
function FolderAsk({ folder }: { folder: { id: number; name: string } }) {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setOpen(false);
    setQuestion("");
    setError(null);
  }, [folder.id]);
  if (!open) {
    return (
      <Button variant="outline" size="sm" className="w-full" onClick={() => setOpen(true)}>
        <Icon name={ICON("chat")} className="size-3.5" />
        Ask this folder
      </Button>
    );
  }
  const ask = () => {
    const q = question.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    rpc.call("navi_folder_ask", { folderId: folder.id, question: q }).then(
      (r) => {
        setBusy(false);
        setOpen(false);
        setQuestion("");
        nav.toThread(r.threadId, { split: true });
      },
      (e: unknown) => {
        setBusy(false);
        setError(errText(e));
      },
    );
  };
  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-card p-2">
      <textarea
        autoFocus
        value={question}
        disabled={busy}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask();
          if (e.key === "Escape") setOpen(false);
        }}
        rows={3}
        maxLength={4000}
        placeholder={`Ask about the meetings in ${folder.name}`}
        aria-label={`Question for folder ${folder.name}`}
        className="w-full rounded-md border border-input bg-transparent px-2 py-1 text-[13px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <p className="text-[11px] text-muted-foreground">Opens a bb chat with this folder's meetings as sources. The chat uses your configured model, which may be hosted.</p>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button size="sm" disabled={busy || !question.trim()} onClick={ask}>
          {busy ? "Starting…" : "Ask"}
        </Button>
      </div>
    </div>
  );
}

function NaviPanel({ subPath }: PluginNavPanelProps) {
  const nav = useBbNavigate();
  const [query, setQuery] = useState("");
  const { meetings: allMeetings, error } = useMeetings(query);
  const { lib } = useLibrary();
  const [folderId, setFolderId] = useState<number | null>(null);
  const folder = (lib?.available && lib.folders.find((f) => f.id === folderId)) || null;
  const meetings = useMemo(() => {
    if (!allMeetings || !folder || !lib) return allMeetings;
    const ids = new Set(lib.memberships.filter((m) => m.folderId === folder.id).map((m) => m.noteId));
    return allMeetings.filter((m) => ids.has(m.id));
  }, [allMeetings, folder, lib]);
  const status = useNaviStatus();
  const start = useStartThread();
  const composers = useComposers();
  const fallback = useCallback(
    () => composers.find((c) => c.scope.kind === "thread") ?? composers.find((c) => c.scope.kind === "new-thread") ?? null,
    [composers],
  );
  const selected = subPath ? decodeURIComponent(subPath.split("/")[0] ?? "") : null;
  const first = meetings?.[0]?.id ?? null;
  const activeId = selected || first;
  // A new folder drops any chosen meeting so the folder's first member shows.
  const changeFolder = (id: number | null) => {
    setFolderId(id);
    if (selected) nav.toPluginPanel(PANEL_PATH, { replace: true });
  };
  return (
    <div className="flex h-full min-h-0 flex-1">
      <aside
        className={cn(
          "flex w-[300px] shrink-0 flex-col border-r border-border max-md:w-full",
          selected && "max-md:hidden",
        )}
      >
        <div className="space-y-2 p-3">
          <SearchBox value={query} onChange={setQuery} />
          <FolderFilter lib={lib} folderId={folder?.id ?? null} onChange={changeFolder} />
          {folder ? <FolderAsk folder={folder} /> : null}
          {status && !status.ok ? <p className="text-xs text-destructive">{status.error}</p> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : meetings === null ? (
            <Empty>Loading meetings...</Empty>
          ) : meetings.length === 0 ? (
            <Empty>{folder ? "No meetings in this folder match." : query ? "No meetings match." : "No Navi meetings yet."}</Empty>
          ) : (
            <MeetingList
              meetings={meetings}
              activeId={activeId}
              onOpen={(m) => nav.toPluginPanel(PANEL_PATH, { subPath: m.id })}
              onAdd={(m) => start(m)}
              dragFallback={fallback}
              addLabel="Start a thread with this meeting"
            />
          )}
        </div>
      </aside>
      <main className={cn("min-w-0 flex-1 overflow-y-auto", !selected && "max-md:hidden")}>
        <div className="mx-auto w-full max-w-3xl p-4 md:p-6">
          {selected ? (
            <Button variant="ghost" size="sm" className="mb-3 md:hidden" onClick={() => nav.toPluginPanel(PANEL_PATH)}>
              ‹ Back to meetings
            </Button>
          ) : null}
          {activeId ? (
            <MeetingDetailView id={activeId} onStart={start} />
          ) : (
            <Empty>Pick a meeting.</Empty>
          )}
        </div>
      </main>
    </div>
  );
}

function PanelHeader() {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const status = useNaviStatus();
  const [busy, setBusy] = useState(false);
  const n = status?.unfiled.length ?? 0;
  if (!status) return null;
  return (
    <div className="flex items-center gap-2">
      {status.live ? (
        <button
          type="button"
          onClick={() => nav.toPluginPanel(PANEL_PATH, { subPath: status.live!.id })}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-foreground hover:bg-state-hover"
        >
          <LiveDot /> Recording · {status.live.durationMin} min
        </button>
      ) : null}
      {n > 0 ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            rpc.call("navi_file_now").then(
              (r) => {
                setBusy(false);
                if (r.threadId) nav.toThread(r.threadId, { split: true });
              },
              () => setBusy(false),
            );
          }}
        >
          <Icon name={ICON("file")} className="size-3.5" />
          File {n} {n === 1 ? "meeting" : "meetings"}
        </Button>
      ) : null}
    </div>
  );
}

function useNaviBadge(): ExperimentalBadge | null {
  const status = useNaviStatus();
  if (!status) return null;
  if (!status.ok) return { text: "OFF", tone: "warning", label: "Navi is unavailable" };
  if (status.live) return { text: "LIVE", tone: "critical", label: `Navi is recording: ${status.live.title}` };
  const n = status.unfiled.length;
  if (n > 0) return { count: n, tone: "neutral", label: `${n} ${n === 1 ? "meeting" : "meetings"} not filed yet` };
  return null;
}

// ---------------------------------------------------------------------------
// Upcoming calendar meetings: one shared read for every view
// ---------------------------------------------------------------------------
// The Navi app reads the calendar. Every message box and the dropdown show the
// same answer, so they share one read (each minute) and one clock (each 15 s),
// which run only while something on screen uses them.
type NaviRpc = { call: ReturnType<typeof useRpc<typeof rpcContract>>["call"] };

interface UpcomingView {
  /** Null until Navi has answered once. */
  state: UpcomingState | null;
  now: number;
  /** Meetings the user turned the offer down for. */
  dismissed: ReadonlySet<string>;
}

const DISMISSED_STORE = "navi.upcoming.dismissed";

function storedDismissed(): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_STORE) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

let upcomingView: UpcomingView = { state: null, now: Date.now(), dismissed: storedDismissed() };
const upcomingListeners = new Set<() => void>();
let upcomingRpc: NaviRpc | null = null;
let upcomingTimers: { read: number; clock: number } | null = null;
let upcomingReading = false;

function setUpcoming(patch: Partial<UpcomingView>) {
  upcomingView = { ...upcomingView, ...patch };
  for (const listener of upcomingListeners) listener();
}

/** Reads the meetings from Navi. With `ask`, Navi shows the Mac's calendar permission prompt. */
async function readUpcoming(ask = false): Promise<void> {
  if (!upcomingRpc || (upcomingReading && !ask)) return;
  upcomingReading = true;
  try {
    const next = await upcomingRpc.call("navi_upcoming", { ask });
    // An unchanged answer keeps the object already held, so nothing is drawn again.
    const same = upcomingView.state !== null && JSON.stringify(upcomingView.state) === JSON.stringify(next);
    setUpcoming({ state: same ? upcomingView.state : next, now: Date.now() });
  } catch {
    // Keep the last answer; the next read tries again.
  } finally {
    upcomingReading = false;
  }
}

function readUpcomingWhenVisible() {
  if (document.visibilityState === "visible") void readUpcoming();
}

function subscribeUpcoming(listener: () => void): () => void {
  upcomingListeners.add(listener);
  if (!upcomingTimers) {
    void readUpcoming();
    upcomingTimers = {
      read: window.setInterval(readUpcomingWhenVisible, 60_000),
      clock: window.setInterval(() => {
        if (document.visibilityState === "visible") setUpcoming({ now: Date.now() });
      }, 15_000),
    };
    window.addEventListener("focus", readUpcomingWhenVisible);
  }
  return () => {
    upcomingListeners.delete(listener);
    if (upcomingListeners.size > 0 || !upcomingTimers) return;
    window.clearInterval(upcomingTimers.read);
    window.clearInterval(upcomingTimers.clock);
    window.removeEventListener("focus", readUpcomingWhenVisible);
    upcomingTimers = null;
  };
}

/** Stops offering a recording for one meeting, on this computer. */
function dismissUpcoming(key: string) {
  const kept = pruneDismissed(upcomingView.dismissed, upcomingView.state?.events ?? []);
  const dismissed = new Set([...kept, key]);
  try {
    window.localStorage.setItem(DISMISSED_STORE, JSON.stringify([...dismissed]));
  } catch {
    // Private windows may refuse storage; the choice then lasts until reload.
  }
  setUpcoming({ dismissed });
}

/** Has Navi ask for calendar access, then reads every 2 s for a minute to catch the answer. */
function askForCalendar() {
  void readUpcoming(true);
  let tries = 0;
  const poll = window.setInterval(() => {
    tries += 1;
    if (tries > 30 || (upcomingView.state && upcomingView.state.access !== "needed")) {
      window.clearInterval(poll);
      return;
    }
    void readUpcoming();
  }, 2_000);
}

function useUpcoming(): { view: UpcomingView; plan: UpcomingPlan } {
  const rpc = useRpc<typeof rpcContract>();
  useEffect(() => {
    upcomingRpc = rpc;
  }, [rpc]);
  // The first subscriber starts the read, so the rpc must be in place before it.
  if (upcomingRpc === null) upcomingRpc = rpc;
  const view = useSyncExternalStore(subscribeUpcoming, () => upcomingView);
  useRealtime(NAVI_CHANGED, readUpcomingWhenVisible);
  const plan = useMemo(
    () =>
      planUpcoming(view.state?.events ?? [], view.now, {
        recording: view.state?.recording,
        dismissed: view.dismissed,
      }),
    [view],
  );
  return { view, plan };
}

/** Starts a recording named after a calendar meeting. Returns an error to show, or null. */
function useStartForMeeting(): { start: (item: UpcomingItem) => Promise<void>; pending: string | null; error: string | null } {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = useCallback(
    async (item: UpcomingItem) => {
      if (pending) return;
      setPending(item.key);
      setError(null);
      try {
        await rpc.call("navi_recording", { action: "start", title: item.title.trim().slice(0, 120) || undefined });
        // The meeting is being recorded, so it needs no further offer.
        dismissUpcoming(item.key);
        void readUpcoming();
      } catch (failure: unknown) {
        setError(errText(failure));
      } finally {
        setPending(null);
      }
    },
    [rpc, pending],
  );
  return { start, pending, error };
}

/** "Coming up" in the dropdown: today's meetings, or what stands between the user and them. */
function UpcomingSection() {
  const { view, plan } = useUpcoming();
  const { start, pending, error } = useStartForMeeting();
  const access = view.state?.access;
  if (!access || access === "offline" || access === "unsupported") return null;

  if (access === "needed") {
    return (
      <section aria-label="Upcoming meetings" className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-dashed border-border px-3 py-2.5">
        <p className="text-xs text-muted-foreground">See today’s meetings here, and start a recording when one begins.</p>
        <Button type="button" variant="outline" size="sm" onClick={askForCalendar}>
          Connect calendar
        </Button>
      </section>
    );
  }
  if (access === "denied") {
    return (
      <p className="mb-3 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
        Calendar access is off for Navi. Turn it on in System Settings, Privacy &amp; Security, Calendars.
      </p>
    );
  }
  if (access === "update-needed") {
    return (
      <p className="mb-3 px-0.5 text-[11px] text-muted-foreground">Update the Navi app to see your upcoming meetings here.</p>
    );
  }
  if (plan.list.length === 0) return null;

  return (
    <section aria-label="Upcoming meetings" className="mb-3 space-y-1.5">
      <h3 className="px-0.5 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">Coming up</h3>
      {plan.list.map((item) => (
        <div
          key={item.key}
          className={cn(
            "flex items-center gap-2 rounded-lg border px-2.5 py-2",
            item.phase === "later" ? "border-border bg-card" : "navi-upcoming-next border-ring bg-state-active",
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium leading-snug">{item.title || "Untitled meeting"}</div>
            <div className="truncate text-[11px] text-muted-foreground">{describeUpcoming(item, view.now)}</div>
          </div>
          {item.phase !== "later" && !view.state?.recording ? (
            <Button type="button" size="sm" disabled={pending !== null} onClick={() => void start(item)}>
              {pending === item.key ? "Starting…" : "Record"}
            </Button>
          ) : null}
        </div>
      ))}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </section>
  );
}

/** Above the message box: offers to record the calendar meeting that is starting. */
function UpcomingPrompt() {
  const { view, plan } = useUpcoming();
  const { start, pending, error } = useStartForMeeting();
  const item = plan.prompt;
  if (!item) return null;
  return (
    <div role="status" className="navi-prompt mb-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-ring bg-card px-3 py-2 text-xs">
      <Icon name={ICON("navi")} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{item.title || "Your meeting"}</span>
        <span className="text-muted-foreground"> · {describeUpcoming(item, view.now)}</span>
      </span>
      {error ? <span role="alert" className="text-destructive">{error}</span> : null}
      <Button type="button" size="sm" disabled={pending !== null} onClick={() => void start(item)}>
        {pending ? "Starting…" : "Start recording"}
      </Button>
      <button
        type="button"
        className="rounded-md px-2 py-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
        onClick={() => dismissUpcoming(item.key)}
      >
        Not this one
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Thread recording and transcript dropdown
// ---------------------------------------------------------------------------
type RecordingAction = { action: "start" } | { action: "stop"; id: string };

// The recorder state from the last read and when it arrived, so the dropdown
// opens on the real state and the clock can count between reads.
let latestRecording: { state: RecordingState; at: number } | null = null;

/** The current time, updated each second while `running`. */
function useSecondClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [running]);
  return now;
}

function ThreadRecordingControls({
  onAttach,
}: {
  onAttach?: (recording: Pick<RecordingState, "id" | "title">) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [read, setRead] = useState(latestRecording);
  const state = read?.state ?? null;
  const setState = useCallback((next: RecordingState) => {
    latestRecording = { state: next, at: Date.now() };
    setRead(latestRecording);
  }, []);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<RecordingAction["action"] | null>(null);
  const active = useRef(false);
  const inFlight = useRef<{ action: "status" | RecordingAction["action"] } | null>(null);

  const refresh = useCallback(async () => {
    if (!active.current || inFlight.current) return;
    const request = { action: "status" } as const;
    inFlight.current = request;
    try {
      const next = await rpc.call("navi_recording", request);
      if (inFlight.current !== request) return;
      setState(next);
      setReadError(null);
    } catch (error: unknown) {
      if (inFlight.current === request) setReadError(errText(error));
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  }, [rpc, setState]);

  useEffect(() => {
    active.current = true;
    void refresh();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 5_000);
    window.addEventListener("focus", refresh);
    return () => {
      active.current = false;
      if (inFlight.current?.action === "status") inFlight.current = null;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  useRealtime(NAVI_CHANGED, refresh);

  const change = async (request: RecordingAction) => {
    if (!active.current || (inFlight.current && inFlight.current.action !== "status")) return;
    // The write replaces any pending read so a late status cannot undo it.
    inFlight.current = request;
    setPending(request.action);
    setActionError(null);
    let failed = false;
    try {
      const next = await rpc.call("navi_recording", request);
      if (active.current) {
        setState(next);
        setReadError(null);
      }
    } catch (error: unknown) {
      failed = true;
      if (active.current) setActionError(errText(error));
    } finally {
      inFlight.current = null;
      if (active.current) {
        setPending(null);
        if (failed) void refresh();
      }
    }
  };

  const unavailable = readError ?? (state?.available === false ? state.reason || "Navi’s Mac recorder is unavailable." : null);
  const ready = unavailable ? null : state;
  const recording = ready?.recording ? ready : null;
  const command: RecordingAction | null = recording
    ? recording.id ? { action: "stop", id: recording.id } : null
    : { action: "start" };
  // The recorder answers every five seconds; the clock counts the seconds between.
  const counting = Boolean(recording && !recording.finishing);
  const now = useSecondClock(counting);
  const elapsedMs = recording ? recording.elapsedMs + (counting && read ? Math.max(0, now - read.at) : 0) : 0;
  let statusText = "Checking Navi…";
  if (unavailable) statusText = "Recorder unavailable";
  else if (ready?.finishing) statusText = "Finishing recording…";
  else if (recording) statusText = "Recording on the Mac · ";
  else if (ready) statusText = "Ready to record on the Mac";

  let buttonLabel = recording ? "Stop recording" : "Start recording";
  if (pending === "start") buttonLabel = "Starting…";
  else if (pending === "stop") buttonLabel = "Stopping…";

  return (
    <section aria-label="Navi recorder" className="navi-rise space-y-2 rounded-lg border border-border bg-card p-2.5">
      {/* min-h-8 holds the row at the button's height, so nothing moves when the button arrives. */}
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {counting ? <LiveDot /> : null}
          <span>
            <span role="status">{statusText}</span>
            {/* Outside the status region, so a screen reader is not told every second. */}
            {counting ? <span className="tabular-nums">{mmss(elapsedMs)}</span> : null}
          </span>
        </span>
        {unavailable ? (
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>Retry</Button>
        ) : ready && !ready.finishing && command ? (
          <Button
            type="button"
            variant={recording ? "outline" : "default"}
            size="sm"
            disabled={pending !== null}
            onClick={() => void change(command)}
          >
            {buttonLabel}
          </Button>
        ) : null}
      </div>
      {unavailable ? <p className="text-xs text-muted-foreground">{unavailable}</p> : null}
      {recording?.title ? <p className="truncate text-xs" title={recording.title}>{recording.title}</p> : null}
      {recording?.warning ? <p role="status" className="text-xs text-muted-foreground">{recording.warning}</p> : null}
      {actionError ? <p role="alert" className="text-xs text-destructive">{actionError}</p> : null}
      {recording?.id && onAttach ? (
        <Button type="button" variant="outline" size="sm" onClick={() => onAttach(recording)}>
          Attach live transcript
        </Button>
      ) : null}
    </section>
  );
}

function ThreadNaviControls({ threadId, onAttach }: {
  threadId: string;
  onAttach: (composer: PluginComposerApi, parts: ComposerInsertPart[]) => void;
}) {
  const composer = useComposers().find(
    (candidate) => candidate.scope.kind === "thread" && candidate.scope.threadId === threadId,
  ) ?? null;
  const [query, setQuery] = useState("");
  const { meetings, error } = useMeetings(query);
  const [openId, setOpenId] = useState<string | null>(null);
  const fallback = useCallback(() => composer, [composer]);
  const open = meetings?.find((m) => m.id === openId) ?? null;
  // The sheet keeps the last meeting while it slides away.
  const lastOpen = useRef<Meeting | null>(null);
  if (open) lastOpen.current = open;
  const sheet = open ?? lastOpen.current;
  // The row last opened stays marked, so the reader sees where they were.
  const markedId = sheet?.id ?? null;
  const list = useRef<HTMLDivElement | null>(null);
  const sheetNode = useRef<HTMLDivElement | null>(null);
  const attachTranscript = (meeting: Pick<Meeting, "id" | "title" | "live">, prompt?: string) => {
    if (composer) onAttach(composer, transcriptParts(meeting, prompt));
  };

  // Keyboard focus follows the sheet: into it when it opens, back to the
  // chosen row when it closes. The list under an open sheet is inert. Focus
  // only returns to the row if the sheet had it (an inert sheet drops focus to
  // the page), so typing in the search box is never interrupted.
  const hadSheet = useRef(false);
  useEffect(() => {
    if (open) sheetNode.current?.focus({ preventScroll: true });
    else if (hadSheet.current) {
      const focused = document.activeElement;
      if (!focused || focused === document.body || sheetNode.current?.contains(focused)) {
        list.current?.querySelector<HTMLElement>("[data-navi-active-row]")?.focus({ preventScroll: true });
      }
    }
    hadSheet.current = Boolean(open);
  }, [open?.id]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 p-3">
        <ThreadRecordingControls
          onAttach={composer ? (recording) => attachTranscript({
            id: recording.id,
            title: recording.title || "Navi recording",
            live: true,
          }) : undefined}
        />
        {/* navi-rise: the recorder, the search box and the list arrive one after another. */}
        <div className="navi-rise" style={riseOrder(1)}>
          <SearchBox
            value={query}
            onChange={(next) => {
              // A new search shows its results, so the open meeting steps aside.
              setQuery(next);
              setOpenId(null);
            }}
          />
        </div>
      </div>
      <div className="navi-rise relative flex min-h-0 flex-1 flex-col overflow-hidden" style={riseOrder(2)}>
        <div
          ref={list}
          inert={Boolean(open)}
          data-pushed={open ? "" : undefined}
          className="navi-thread-list min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3"
        >
          {query ? null : <UpcomingSection />}
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : meetings === null ? (
            <MeetingListSkeleton />
          ) : meetings.length === 0 ? (
            <Empty>No meetings match.</Empty>
          ) : (
            <MeetingList
              meetings={meetings}
              activeId={markedId}
              onOpen={(m) => setOpenId(m.id)}
              onAdd={composer ? (m) => attachTranscript(m) : undefined}
              dragFallback={composer ? fallback : null}
              addLabel="Attach transcript to draft"
              resetKey={query}
            />
          )}
        </div>
        {/* The chosen meeting slides in over the list. The list stays as it was underneath. */}
        {sheet ? (
          <div
            ref={sheetNode}
            role="region"
            aria-label="Chosen meeting"
            tabIndex={-1}
            data-open={open ? "" : undefined}
            inert={!open}
            className="navi-thread-sheet absolute inset-0 space-y-2.5 overflow-y-auto overscroll-contain border-t border-border bg-popover p-3 outline-none"
          >
            <button
              type="button"
              onClick={() => setOpenId(null)}
              className="navi-press -ml-1.5 inline-flex h-6 items-center gap-1 rounded-md pl-1 pr-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name="ChevronLeft" className="size-3.5" />
              Meetings
            </button>
            <div className="min-w-0">
              <div className="text-[13px] font-medium leading-snug">{sheet.title}</div>
              <div className="text-[11px] text-muted-foreground">
                {fmtDay(sheet.createdAt)} · {sheet.durationMin} min{sheet.live ? " so far" : ""}
              </div>
            </div>
            {sheet.blurb ? <p className="text-xs leading-relaxed text-muted-foreground">{sheet.blurb}</p> : null}
            {composer ? (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => attachTranscript(sheet)}>
                  Attach transcript
                </Button>
                <ActionChips
                  actions={sheet.live ? LIVE_ACTIONS : MEETING_ACTIONS}
                  onRun={(action) => attachTranscript(sheet, action.prompt)}
                />
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Sets a block's place in the dropdown's arrival order; thread-rail.css turns it into a delay. */
function riseOrder(order: number): CSSProperties {
  return { "--navi-rise": order } as CSSProperties;
}

/** Stands in for the meeting rows on the first read, at the rows' own size. */
function MeetingListSkeleton() {
  return (
    <div role="status" aria-label="Loading meetings" className="space-y-1.5 pt-[22px]">
      {[62, 48, 70, 54, 66, 44, 58].map((width, index) => (
        <div key={index} className="space-y-1.5 rounded-lg border border-border bg-card px-2.5 py-[11px]">
          <div className="navi-skeleton h-3 rounded" style={{ width: `${width}%` }} />
          <div className="navi-skeleton h-2.5 rounded" style={{ width: `${Math.round(width * 0.6)}%` }} />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Composer: live banner (also hosts the bridge) and picker popup
// ---------------------------------------------------------------------------
const dismissedLive = new Set<string>();

function ComposerBanner() {
  const composer = useComposer();
  const status = useNaviStatus();
  const [, force] = useState(0);
  const live = status?.live ?? null;
  const show = live && !dismissedLive.has(live.id) && composer.scope.kind !== "queued-message";
  return (
    <>
      <ComposerBridge />
      {!show && composer.scope.kind !== "queued-message" ? <UpcomingPrompt /> : null}
      {show ? (
        <div className="mb-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <LiveDot />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">Navi is recording</span>
            <span className="text-muted-foreground"> · {live.title} · {live.durationMin} min</span>
          </span>
          <button
            type="button"
            className="rounded-md px-2 py-0.5 hover:bg-state-hover"
            onClick={() => attach(composer, partsFor(live, LIVE_ACTIONS[0]!.prompt))}
          >
            Catch me up
          </button>
          <button
            type="button"
            className="rounded-md px-2 py-0.5 hover:bg-state-hover"
            onClick={() => attach(composer, partsFor(live))}
          >
            Attach call
          </button>
          <button
            type="button"
            aria-label="Hide for this call"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => {
              dismissedLive.add(live.id);
              force((x) => x + 1);
            }}
          >
            <Icon name="X" className="size-3.5" />
          </button>
        </div>
      ) : null}
    </>
  );
}

function PickerPopup() {
  const composer = useComposer();
  const [query, setQuery] = useState("");
  const { meetings } = useMeetings(query);
  return (
    <div className="w-[360px] max-w-full space-y-2 p-2">
      <SearchBox value={query} onChange={setQuery} />
      <div className="max-h-[320px] space-y-1 overflow-y-auto">
        {(meetings ?? []).slice(0, 40).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => {
              composer.experimental_closePopup();
              attach(composer, partsFor(m));
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-state-hover"
          >
            {m.live ? <LiveDot /> : <Icon name={ICON("navi")} className="size-3.5 text-muted-foreground" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{m.title}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {m.live ? "Recording now" : `${fmtDay(m.createdAt)} · ${m.durationMin} min`}
              </span>
            </span>
          </button>
        ))}
        {meetings && meetings.length === 0 ? <p className="px-2 py-3 text-xs text-muted-foreground">No meetings match.</p> : null}
      </div>
    </div>
  );
}

// When the dropdown's data was last read ahead of an open.
let warmedAt = 0;

function NaviThreadPopover({ threadId, side }: { threadId: string; side: "bottom" | "top" }) {
  const [open, setOpen] = useState(false);
  const portalScope = usePortalScopeProps();
  const focusDraft = useRef<PluginComposerApi | null>(null);
  const rpc = useRpc<typeof rpcContract>();
  // Pointing at the button with a mouse reads the meetings and the recorder
  // state, so the dropdown opens with both already in place. A tap skips this:
  // it opens the dropdown at once, and the dropdown does its own read.
  const warm = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse") return;
    const now = Date.now();
    if (open || now - warmedAt < 30_000) return;
    warmedAt = now;
    rpc.call("navi_list", { query: "", limit: 2000 }).then(
      (r) => {
        keepMeetings(r.meetings);
      },
      () => undefined,
    );
    rpc.call("navi_recording", { action: "status" }).then(
      (state) => {
        latestRecording = { state, at: Date.now() };
      },
      () => undefined,
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        aria-label="Navi"
        data-navi-thread-trigger=""
        onPointerEnter={warm}
        title="Control Navi recording and attach transcripts to this thread"
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active data-[state=open]:text-foreground max-md:pointer-coarse:size-9"
      >
        <Icon name={ICON("navi")} className="size-3.5 max-md:pointer-coarse:size-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          {...portalScope}
          aria-label="Navi meeting controls"
          align="end"
          side={side}
          sideOffset={8}
          collisionPadding={12}
          className="navi-thread-popover z-50 flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl outline-none"
          onOpenAutoFocus={(event) => {
            if (side === "top") event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (!focusDraft.current) return;
            event.preventDefault();
            focusDraft.current.focus();
            focusDraft.current = null;
          }}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h2 className="text-sm font-medium">Navi</h2>
            <Popover.Close
              type="button"
              aria-label="Close Navi"
              className="navi-press inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name="X" className="size-4" />
            </Popover.Close>
          </header>
          <ThreadNaviControls
            threadId={threadId}
            onAttach={(composer, parts) => {
              focusDraft.current = composer;
              attach(composer, parts);
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function NaviHeaderPopover({ threadId }: { threadId: string }) {
  return <NaviThreadPopover threadId={threadId} side="bottom" />;
}

function NaviComposerPopover() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  return <NaviThreadPopover threadId={scope.threadId} side="top" />;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "meetings",
    title: "Navi",
    icon: ICON("navi"),
    path: PANEL_PATH,
    component: NaviPanel,
    headerContent: PanelHeader,
    experimental_useBadge: useNaviBadge,
  });

  const headerSlots = app.slots as typeof app.slots & {
    experimental_threadHeaderAction?: (registration: {
      id: string;
      title: string;
      component: typeof NaviHeaderPopover;
    }) => void;
  };

  const hasHeader = typeof headerSlots.experimental_threadHeaderAction === "function";
  headerSlots.experimental_threadHeaderAction?.({
    id: "navi-thread-popover",
    title: "Navi",
    component: NaviHeaderPopover,
  });
  app.contentScripts.register({
    id: "thread-rail",
    mount() {
      const root = document.documentElement;
      root.setAttribute("data-navi-thread-rail", "");
      return () => root.removeAttribute("data-navi-thread-rail");
    },
  });

  if (!hasHeader) {
    app.composer.customize({
      id: "navi-controls-shortcut",
      scopes: ["thread"],
      actions: [{ id: "controls", component: NaviComposerPopover }],
    });
  }

  app.composer.customize({
    id: "navi",
    banners: [{ id: "live", chrome: "bare", component: ComposerBanner }],
    plusMenu: [
      {
        id: "attach-meeting",
        label: "Attach Navi meeting",
        icon: ICON("navi"),
        description: "Pick a recorded call to attach",
        run: ({ composer }) => {
          composer.experimental_openPopup("pick");
        },
      },
      {
        id: "attach-live",
        label: "Attach live Navi call",
        icon: ICON("live"),
        description: "Attach the call Navi is recording now",
        disabled: () => !latestStatus?.live,
        run: ({ composer }) => {
          const live = latestStatus?.live;
          if (live) attach(composer, partsFor(live, LIVE_ACTIONS[0]!.prompt));
        },
      },
    ],
    experimental_popups: [{ id: "pick", label: "Navi meetings", component: PickerPopup }],
  });
});
