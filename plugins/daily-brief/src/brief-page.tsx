// The Daily brief: what needs the user, laid out by the room it has.
//   wide     three panes: the sources, the brief (list, board, calls or week), and the reader
//   medium   the brief and the reader side by side; the sources become a row of chips
//   narrow   one column (a phone, or the side panel beside a chat); the reader takes its place
// The same surface is the full page (left rail) and the Brief tab beside any chat.
//
// The daily-brief skill writes the brief (see server-daily-brief.ts). Each item is also a to-do
// item in NavAIgate Workspace, so its state here, in the to-do panel and on the Board is one
// state. Handing off starts a chat linked to the item: Workspace's to-do sync moves it to Doing
// while the chat works and to Check when it finishes. A scan that finds proof an item is settled
// also moves it to Check. Nothing moves to Done unless the user ticks it or drags it there.
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent } from "react";
import { experimental_useTabVisible } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { BriefItemView } from "../server-daily-brief";
import { CountUp, Segmented, caps, cardCls, display, ensureKitStyle, tileCls, tnum, useFlip, useWidth } from "./kit";
import { NavMark, SOURCES, SourceLogo, type SourceKey, sourceKey } from "./logos";
import { BoardCard, BulkBar, FyiLink, HandOff, ItemRow, RunProgress, btn, btnSm, solid } from "./parts";
import { type Focus, type Meeting, Reader, meetingKey } from "./reader";
import { COLS, type BriefApi, type Col, GROUPS, type Row, localDay, others, useBrief } from "./use-brief";
import { WeekStrip, WeekView, mondayOf, useWeeks, weekStats, weekWindow } from "./weeks";

type View = "list" | "board" | "meetings" | "week";
type Layout = "wide" | "medium" | "narrow";

const dayLong = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const dayShort = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const stamp = (iso: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
};
const i = (n: number) => ({ ["--nav-db-i" as string]: n }) as CSSProperties;

export function BriefPage() {
  return <Surface panel={false} active />;
}
/** The same brief as a tab beside a chat. bb keeps a closed tab mounted, so it rests until it is the selected tab again. */
export function BriefPanel() {
  return <Surface panel active={experimental_useTabVisible()} />;
}

function Surface({ panel, active }: { panel: boolean; active: boolean }) {
  ensureKitStyle();
  const b = useBrief(active);
  const [wrap, width] = useWidth<HTMLDivElement>();
  const layout: Layout = width >= 1280 ? "wide" : width >= 900 ? "medium" : "narrow";
  const [view, setView] = useState<View>("list");
  const [monday, setMonday] = useState(() => mondayOf(localDay()));
  const weeks = useWeeks(b, monday);
  const brief = b.brief;

  // What is open in the reader, as a trail, so Back returns to where the user came from.
  const [trail, setTrail] = useState<Focus[]>([]);
  const focus = trail.at(-1) ?? null;
  const open = (f: Focus) => setTrail((t) => [...t, f].slice(-12));
  const close = () => setTrail([]);
  const back = trail.length > 1 ? () => setTrail((t) => t.slice(0, -1)) : null;
  const focusedItem = focus?.t === "item" ? focus.id : null;
  // An item that leaves the trail gives up its checking chat.
  const inTrail = useRef<string[]>([]);
  useEffect(() => {
    const now = trail.flatMap((f) => (f.t === "item" ? [f.id] : []));
    for (const id of inTrail.current) if (!now.includes(id)) b.dropAsk(id);
    inTrail.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trail]);

  const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
  const pick = (id: string, on: boolean) => setSel((cur) => {
    const next = new Set(cur);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
  const [over, setOver] = useState<Col | null>(null);

  const rows = b.rows;
  const openRows = rows.filter((x) => x.col !== "done");
  const picked = rows.filter((r) => sel.has(r.it.id) && r.col !== "done");
  const count = (kind: BriefItemView["kind"]) => openRows.filter((x) => x.it.kind === kind).length;
  const flip = useFlip<HTMLDivElement>(rows.map((r) => `${r.it.id}:${r.col}`).join(",") + view + layout);

  // The calls the reader can open: the viewed brief's and the viewed week's.
  const meetings: Meeting[] = useMemo(() => {
    const all = new Map<string, Meeting>();
    for (const m of weekStats(weeks.range, monday).meetings) all.set(meetingKey(m), m);
    for (const m of brief?.meetings ?? []) all.set(meetingKey(m), m);
    return [...all.values()];
  }, [weeks.range, monday, brief]);
  const sources = weeks.sources[monday] ?? null;
  const win = weekWindow(monday);

  const runButton = (
    <button type="button" disabled={b.busy === "run" || b.running || !b.projectId} onClick={() => void b.runBrief()} className={cn(btn, solid)} title={b.config ? accessNote(b.config.hiddenChatAccess) : undefined}>
      {b.busy === "run" ? "Starting…" : b.running ? "Reading your sources…" : "Run today's brief"}
    </button>
  );
  const runState = b.running && b.prog ? (
    <RunProgress prog={b.prog} />
  ) : b.failed && b.prog ? (
    <div className={cn(tileCls, "nav-db-rise flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-[13px]")}>
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: "var(--warning)" }} />
      <span className="min-w-0 flex-1 text-foreground">{b.prog.note ?? "The brief did not finish."}</span>
      {b.prog.threadId ? <button type="button" className={btnSm} onClick={() => b.prog?.threadId && b.nav.toThread(b.prog.threadId)}>Open its chat</button> : null}
      <button type="button" className={btnSm} onClick={b.dismissRun}>Dismiss</button>
    </div>
  ) : null;

  const strip = <WeekStrip monday={monday} setMonday={setMonday} days={weeks.range?.days ?? []} viewed={brief?.date ?? null} onDay={(day) => b.setDay(day)} compact={layout === "narrow"} />;

  /* ---------- The sources: a rail when there is room, a row of chips when there is not ----------
   * Each kind of source shows what the last brief read from it, or what this plugin's own reader
   * holds for the week (chat transcripts, ClickUp, the calendar). A kind neither one has is said
   * plainly to be not connected.
   */
  const readers = b.config?.readers ?? null;
  const briefSource = (k: SourceKey) => brief?.sources.find((x) => sourceKey(x.name) === k) ?? null;
  const chatsLive = (readers?.chats ?? 0) > 0;
  const clickupLive = !!readers?.clickup;
  /** The service a kind's figures come from: the reader that is live, else the brief's own name for it. */
  const slotName = (k: SourceKey): string | null => (k === "whatsapp" && chatsLive ? "WhatsApp" : k === "clickup" && clickupLive ? "ClickUp" : briefSource(k)?.name ?? null);
  const sourceLine = (k: SourceKey): { text: string; warn: boolean } => {
    const s = briefSource(k);
    if (k === "meeting") {
      if (s && !s.ok && !meetings.length) return { text: s.note ?? "not read", warn: true };
      if (meetings.length || s || readers?.meetings) return { text: `${meetings.length} call${meetings.length === 1 ? "" : "s"}`, warn: false };
      return { text: "not connected", warn: false };
    }
    // These are read live for the week, so they wait for that read instead of showing the last brief's count.
    if (k === "whatsapp" && chatsLive) {
      if (!sources) return { text: "…", warn: false };
      const n = sources.whatsapp.reduce((t, c) => t + c.total, 0);
      return { text: `${n} message${n === 1 ? "" : "s"} this week`, warn: false };
    }
    if (k === "clickup" && clickupLive) {
      if (!sources) return { text: "…", warn: false };
      if (sources.clickup.error) return { text: "could not be read", warn: true };
      const soon = sources.clickup.open.filter((t) => t.due && t.due >= win.from.slice(0, 10) && t.due <= localDay(new Date(new Date(win.to).getTime() - 1))).length;
      return { text: `${sources.clickup.openTotal} open, ${soon} due this week`, warn: false };
    }
    if (k === "calendar" && sources && !sources.calendar.error) return { text: `${sources.calendar.events.length} event${sources.calendar.events.length === 1 ? "" : "s"} this week`, warn: false };
    if (s) return { text: s.ok ? s.read || "read" : s.note ?? "not read", warn: !s.ok };
    return { text: "not connected", warn: false };
  };
  const sourceButtons = (chips: boolean) =>
    SOURCES.map((s, n) => {
      const line = sourceLine(s.key);
      const on = focus?.t === "source" && focus.key === s.key;
      return (
        <button
          key={s.key}
          type="button"
          aria-pressed={on}
          onClick={() => (on ? close() : setTrail([{ t: "source", key: s.key }]))}
          style={i(n)}
          className={cn("nav-db-rise nav-db-hover flex items-center gap-2.5 rounded-[10px] border text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", chips ? "shrink-0 px-2.5 py-1.5" : "w-full px-2.5 py-2", on ? "border-border bg-muted" : "border-transparent hover:bg-muted/60")}
        >
          <SourceLogo source={s.key} name={slotName(s.key)} size={chips ? 18 : 22} />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium leading-4 text-foreground">{s.label}</span>
            <span className="block truncate text-[11.5px] leading-4" style={{ color: line.warn ? "var(--warning)" : "var(--muted-foreground)", ...tnum }}>{line.text}</span>
          </span>
        </button>
      );
    });

  /* ---------- No brief yet ---------- */
  if (!brief) {
    return (
      <div ref={wrap} className="h-full min-h-0 flex-1 overflow-y-auto">
        <div className="box-border flex w-full flex-col gap-4 px-4 pb-6 pt-4 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3"><NavMark size={26} className="text-foreground" /><div className="text-[22px] font-medium leading-7 tracking-[-0.01em] text-foreground" style={display}>What needs you today</div></div>
            {runButton}
          </div>
          {runState}
          <p className="text-[13px] text-muted-foreground">
            {b.data?.error ?? (b.data === null ? "Loading…" : "No brief yet. Run today's brief to read your email, calendar, meeting notes, chats, community and tasks, and list what needs you.")}
          </p>
          {b.config && !b.projectId ? <p className="text-[12.5px]" style={{ color: "var(--warning)" }}>{b.projects.length ? "The project chosen in the Daily Brief settings was not found, so the brief has nowhere to run." : "Add a bb project first: the brief runs in a chat inside one."}</p> : null}
          <SetupNote b={b} />
        </div>
      </div>
    );
  }

  const stale = brief.date !== localDay();
  const covers = stamp(brief.coversFrom);
  const made = stamp(brief.generatedAt);

  const rowProps = (r: Row) => ({ row: r, b, picked: sel.has(r.it.id), onPick: (on: boolean) => pick(r.it.id, on), focused: focusedItem === r.it.id, onFocus: () => (focusedItem === r.it.id ? close() : setTrail([{ t: "item", id: r.it.id }])) });
  const drop = (e: DragEvent, col: (typeof COLS)[number]) => {
    e.preventDefault();
    setOver(null);
    const taskId = e.dataTransfer.getData("text/plain");
    if (taskId) b.setStatus(taskId, col.status);
  };

  // In a narrow column the reader takes the brief's place, except an item to hand off, which opens under its own row.
  const inlineHandOff = (id: string) => layout === "narrow" && view === "list" && focusedItem === id && rows.find((r) => r.it.id === id)?.col === "todo";
  const panelReader = layout === "narrow" && focus !== null && !(focus.t === "item" && inlineHandOff(focus.id));

  /* ---------- The brief's four views ---------- */
  const list = (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? <p className="text-[13px] text-muted-foreground">Nothing needs you from this brief.</p> : null}
      <div className="grid items-start gap-x-5 gap-y-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 430px), 1fr))" }}>
        {GROUPS.map((g, n) => {
          const mine = rows.filter((x) => x.it.group === g);
          if (mine.length === 0) return null;
          return (
            <div key={g} className="nav-db-rise min-w-0" style={i(n)}>
              <div className={cn(caps, "mb-1 flex items-center justify-between border-b border-border px-2 pb-1.5")}><span>{g}</span><span style={tnum}>{mine.filter((x) => x.col !== "done").length} open</span></div>
              <div className="flex flex-col gap-0.5">
                {mine.map((r) => (
                  <ItemRow key={r.it.id} {...rowProps(r)}>
                    {/* With no pane to open in, the hand-off box opens under the row. */}
                    {inlineHandOff(r.it.id) && r.it.task ? <HandOff key={r.it.id} b={b} it={r.it} onStarted={close} /> : null}
                  </ItemRow>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {brief.fyi.length ? (
        <details className="px-2">
          <summary className={cn(caps, "cursor-pointer")}>Read, no action ({brief.fyi.length})</summary>
          <FyiList brief={brief} />
        </details>
      ) : null}
    </div>
  );

  const board = (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${layout === "narrow" ? 2 : 4}, minmax(0, 1fr))` }}>
      {COLS.map((c, n) => {
        const cards = rows.filter((x) => x.col === c.id);
        return (
          <div
            key={c.id}
            onDragOver={(e) => { e.preventDefault(); setOver(c.id); }}
            onDragLeave={() => setOver((o) => (o === c.id ? null : o))}
            onDrop={(e) => drop(e, c)}
            style={i(n)}
            className={cn(tileCls, "nav-db-rise min-h-[180px] p-2 transition-shadow", over === c.id ? "ring-2 ring-ring" : null)}
          >
            <div className={cn(caps, "mb-2 flex justify-between px-1")}><span>{c.label}</span><span style={tnum}>{cards.length}</span></div>
            {cards.map((r) => <BoardCard key={r.it.id} {...rowProps(r)} />)}
            {cards.length === 0 ? <div className="px-1 text-[12px] text-muted-foreground">{c.id === "done" ? "Only you move a card here." : c.id === "check" ? "Agents and scans bring cards here." : c.id === "doing" ? "Handed-off items show here." : "Nothing waiting."}</div> : null}
          </div>
        );
      })}
    </div>
  );

  const calls = [...brief.meetings].sort((a, z) => `${z.date} ${z.start ?? ""}`.localeCompare(`${a.date} ${a.start ?? ""}`));
  const meetingsView = (
    <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))" }}>
      {calls.length === 0 ? <p className="text-[13px] text-muted-foreground">No meeting notes in this brief's window.</p> : null}
      {calls.map((m, n) => {
        const key = meetingKey(m);
        const on = focus?.t === "meeting" && focus.key === key;
        return (
          <button key={key} type="button" onClick={() => (on ? close() : setTrail([{ t: "meeting", key }]))} style={i(Math.min(n, 12))} className={cn("nav-db-rise nav-db-lift flex flex-col gap-1 rounded-[12px] border bg-card px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-foreground" : "border-border hover:border-foreground")}>
            <span className="flex items-start gap-2"><SourceLogo source="meeting" name={b.config?.readers.meetings ? "Granola" : null} size={16} className="mt-0.5" /><span className="min-w-0 text-[13.5px] font-medium text-foreground">{m.title}</span></span>
            <span className="text-[12px] text-muted-foreground" style={tnum}>{[dayShort(m.date), m.start].filter(Boolean).join(", ")}{m.attendees.length > 1 ? `, with ${others(m.attendees, b.config?.yourName).slice(0, 3).join(", ")}` : ""}</span>
            {m.summary ? <span className="line-clamp-3 text-[12.5px] text-muted-foreground">{m.summary}</span> : null}
            <span className="mt-0.5 flex gap-1.5 text-[11.5px] text-muted-foreground" style={tnum}><span>{m.decisions.length} decision{m.decisions.length === 1 ? "" : "s"}</span><span>{m.actions.length} action{m.actions.length === 1 ? "" : "s"}</span></span>
          </button>
        );
      })}
    </div>
  );

  const readerProps = focus ? { b, focus, open, back, close, rows, meetings, sources, window: win } : null;

  const main = (
    <div ref={flip} className="flex min-w-0 flex-col gap-4">
      {runState}
      {brief.headline ? <p className="nav-db-rise text-[14px] leading-6 text-foreground">{brief.headline}</p> : null}
      {b.data?.error ? <p className="text-[12.5px]" style={{ color: "var(--destructive-text, var(--destructive))" }}>{b.data.error}</p> : null}
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        {([["Needs a reply", count("reply")], ["Decisions waiting", count("decision")], ["Due", count("due")], ["To do", count("do")], ["Read, no action", brief.fyi.length]] as const).map(([label, n], k) => (
          <div key={label} className={cn(tileCls, "nav-db-rise px-3 py-2.5")} style={i(k)}>
            <div className={caps}>{label}</div>
            <div className="mt-0.5 text-[22px] font-medium leading-7 text-foreground" style={{ ...display, ...tnum }}><CountUp value={n} /></div>
          </div>
        ))}
      </div>
      {layout !== "wide" ? <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">{sourceButtons(true)}</div> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented<View>
          label="Brief view"
          value={view}
          onChange={setView}
          options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }, { value: "meetings", label: `Calls${brief.meetings.length ? ` ${brief.meetings.length}` : ""}` }, { value: "week", label: "Week" }]}
        />
        <span className="text-[12px] text-muted-foreground" style={tnum}>{openRows.length} open, {rows.length - openRows.length} done</span>
      </div>
      <div key={view} className="nav-db-row">
        {view === "list" ? list : view === "board" ? board : view === "meetings" ? meetingsView : <WeekView b={b} weeks={weeks} monday={monday} open={(f) => setTrail([f])} />}
      </div>
      {picked.length ? <BulkBar b={b} rows={picked} clear={() => setSel(new Set())} /> : null}
    </div>
  );

  const header = (
    <div className={cn("flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-border", layout === "narrow" ? "px-3 py-3" : "px-5 py-3")}>
      <div className="flex min-w-0 items-center gap-3">
        <NavMark size={layout === "narrow" ? 22 : 28} className="nav-db-pop text-foreground" />
        <div className="min-w-0">
          <div className={cn("font-medium tracking-[-0.01em] text-foreground", layout === "narrow" ? "text-[17px] leading-6" : "text-[22px] leading-7")} style={display}>{dayLong(brief.date)}</div>
          <div className="text-[12px] text-muted-foreground" style={tnum}>
            {!b.latest ? "An earlier brief. " : stale ? "This is the last brief, not today's. " : ""}
            {covers ? `Covers everything since ${covers}.` : ""}
            {made && layout !== "narrow" ? ` Written ${made}.` : ""}
          </div>
        </div>
      </div>
      <div className={cn("min-w-0", layout === "narrow" ? "order-3 w-full" : "ml-auto")}>{strip}</div>
      <div className="flex shrink-0 items-center gap-2">
        {!b.latest ? <button type="button" className={btn} onClick={() => b.setDay(null)}>Latest brief</button> : null}
        {panel ? <button type="button" className={btn} onClick={() => b.nav.toPluginPanel("brief")}>Full page</button> : null}
        {runButton}
      </div>
    </div>
  );

  const overview = (
    <div className="nav-db-slide flex flex-col gap-3">
      <div className="flex items-center gap-2.5"><NavMark size={20} className="text-foreground" /><div className="text-[16px] font-medium leading-6 text-foreground" style={display}>Worth knowing</div></div>
      {brief.fyi.length ? <FyiList brief={brief} /> : <p className="text-[13px] text-muted-foreground">Nothing to read without acting on.</p>}
      <p className="text-[12px] text-muted-foreground">Press an item, a call or a source and it opens here.</p>
    </div>
  );

  const pane = "nav-db-pane min-h-0 overflow-y-auto";
  return (
    <div ref={wrap} className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {header}
      {layout === "wide" ? (
        <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: "232px minmax(0, 1fr) clamp(400px, 30%, 660px)" }}>
          <nav aria-label="Sources" className={cn(pane, "flex flex-col gap-0.5 border-r border-border px-2.5 py-4")}>
            <div className={cn(caps, "px-2.5 pb-1.5")}>Sources</div>
            {sourceButtons(false)}
          </nav>
          <div className={cn(pane, "px-5 py-4")}>{main}</div>
          <aside aria-label="Reader" className={cn(pane, "border-l border-border px-5 py-4")}>{readerProps ? <Reader {...readerProps} /> : overview}</aside>
        </div>
      ) : layout === "medium" ? (
        <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: focus ? "minmax(0, 1fr) minmax(360px, 42%)" : "minmax(0, 1fr)" }}>
          <div className={cn(pane, "px-5 py-4")}>{main}</div>
          {readerProps ? <aside aria-label="Reader" className={cn(pane, "border-l border-border px-5 py-4")}><Reader {...readerProps} /></aside> : null}
        </div>
      ) : (
        <div className={cn(pane, "flex-1 px-3 py-3")}>
          {panelReader && readerProps ? <div className={cn(cardCls, "px-3 py-3")}><Reader {...readerProps} /></div> : main}
        </div>
      )}
    </div>
  );
}

/** One line on the access the hidden run chat has, from the plugin's settings. */
function accessNote(mode: "auto" | "full"): string {
  return mode === "full"
    ? "Runs a hidden chat with full access: it can run any command with no safety check. Change this in the settings under Access for the hidden chats."
    : "Runs a hidden chat with auto access: a safety check stops risky actions before they run.";
}

/** Before the first brief: where the brief runs, and which of this plugin's readers are set up. */
function SetupNote({ b }: { b: BriefApi }) {
  const c = b.config;
  if (!c) return null;
  const line = (label: string, on: boolean, what: string) => (
    <li key={label} className="flex items-baseline gap-2">
      <span className="size-1.5 shrink-0 translate-y-[-1px] rounded-full" style={{ background: on ? "var(--success, var(--foreground))" : "var(--muted-foreground)" }} />
      <span><span className="text-foreground">{label}:</span> {on ? what : "not connected"}</span>
    </li>
  );
  return (
    <div className={cn(tileCls, "flex flex-col gap-2 px-4 py-3 text-[12.5px] text-muted-foreground")}>
      <p>The brief reads your sources with your agent's own tools: whatever mail, calendar, meeting-notes, chat, community and task connectors it has. A source it cannot reach is shown as not connected, never filled in.</p>
      {b.projectName ? <p>Its chats start in the project <span className="text-foreground">{b.projectName}</span>.</p> : null}
      <p>{accessNote(c.hiddenChatAccess)}</p>
      <p>To open records inside bb, this plugin can also read these itself:</p>
      <ul className="flex flex-col gap-1">
        {line("Chat transcripts", c.readers.chats > 0, `${c.readers.chats} chat${c.readers.chats === 1 ? "" : "s"}`)}
        {line("ClickUp", c.readers.clickup, c.closeOnDone ? "connected; tasks close when you mark an item done" : "connected, read only")}
        {line("Meeting transcripts", c.readers.meetings, "connected")}
        {line("Email threads", c.readers.email, "connected")}
        {line("Community", !!c.communityUrl, c.communityUrl)}
      </ul>
      <p>Set them, your name and the project in bb's settings under Plugins, Daily Brief. Each is optional.</p>
    </div>
  );
}

function FyiList({ brief }: { brief: NonNullable<ReturnType<typeof useBrief>["brief"]> }) {
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {brief.fyi.map((f, n) => (
        <li key={n} className="flex items-start gap-2 text-[12.5px] text-foreground">
          <SourceLogo source={sourceKey(f.source)} name={f.source} size={14} className="mt-[2px]" />
          <span className="min-w-0">{f.title}<FyiLink link={f.link} /></span>
        </li>
      ))}
    </ul>
  );
}
