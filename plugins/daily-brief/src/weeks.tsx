// Weeks. The brief is written a day at a time; this reads the saved briefs by calendar week.
//   WeekStrip   in the page's top bar: the week, a step back and forward, and its seven days
//   WeekView    one week's figures and what happened in it, beside the weeks picked to compare
// A week holds the calls held in it and the items first raised in it, whichever day's brief
// recorded them, plus what ClickUp and the chat transcripts show for those seven days, where
// those readers are set up.
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { BriefItemView, BriefRange } from "../server-daily-brief";
import type { SourcesWindow } from "../server";
import { CountUp, LIVE, Lattice, caps, display, tileCls, tnum } from "./kit";
import { SourceLogo } from "./logos";
import { btnSm, chip, solid } from "./parts";
import { type Focus, type Meeting, meetingKey } from "./reader";
import { type BriefApi, colOf, localDay, said, waitReply } from "./use-brief";

export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d);
};
/** The Monday of the week a day falls in. */
export const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T12:00:00`).getDay() + 6) % 7));
/** The ISO calendar week number of a day. */
export function isoWeek(day: string): number {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - jan1) / 86_400_000 + 1) / 7);
}
const part = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", o);
/** "23 to 29 November", or "30 November to 6 December" across a month end. */
export function weekRange(monday: string): string {
  const sunday = addDays(monday, 6);
  const sameMonth = monday.slice(0, 7) === sunday.slice(0, 7);
  return `${part(monday, sameMonth ? { day: "numeric" } : { day: "numeric", month: "long" })} to ${part(sunday, { day: "numeric", month: "long" })}`;
}
export const weekName = (monday: string) => `Week ${isoWeek(monday)}`;
/** The week as two times, midnight Monday to midnight the next Monday, in this Mac's zone. */
export const weekWindow = (monday: string) => ({ from: new Date(`${monday}T00:00:00`).toISOString(), to: new Date(`${addDays(monday, 7)}T00:00:00`).toISOString(), label: `week ${isoWeek(monday)}` });

const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** The day an item was first raised: its own date if the brief gave one, else the day in its id. */
const raisedOn = (it: BriefItemView) => (isDay(it.when) ? it.when : it.id.slice(0, 10));

export type WeekStats = {
  monday: string;
  meetings: Meeting[];
  items: BriefItemView[];
  open: number;
  done: number;
  replies: number;
  decisions: number;
  /** Days in the week that have a brief of their own. */
  briefs: string[];
  filled: boolean;
};

/** One week's calls and items out of every brief that reaches into it. Later briefs win where two record the same thing. */
export function weekStats(range: BriefRange | null, monday: string): WeekStats {
  const sunday = addDays(monday, 6);
  const inWeek = (day: string) => day >= monday && day <= sunday;
  const meetings = new Map<string, Meeting>();
  const items = new Map<string, BriefItemView>();
  let filled = false;
  for (const b of range?.briefs ?? []) {
    for (const m of b.meetings) if (inWeek(m.date)) meetings.set(meetingKey(m), m);
    for (const it of b.items) if (inWeek(raisedOn(it))) items.set(it.id, it);
    if (b.fill && inWeek(b.date)) filled = true;
  }
  const list = [...items.values()];
  const closed = (it: BriefItemView) => it.gone || colOf(it.task?.status) === "done" || colOf(it.task?.status) === null;
  return {
    monday,
    meetings: [...meetings.values()].sort((a, b) => `${a.date} ${a.start ?? ""}`.localeCompare(`${b.date} ${b.start ?? ""}`)),
    items: list,
    open: list.filter((it) => !closed(it)).length,
    done: list.filter(closed).length,
    replies: list.filter((it) => it.kind === "reply").length,
    decisions: list.filter((it) => it.kind === "decision").length,
    briefs: (range?.days ?? []).filter(inWeek),
    filled,
  };
}

/** The saved briefs around a week, and each week's ClickUp, WhatsApp and calendar, read once per week. */
export function useWeeks(b: BriefApi, monday: string) {
  const [range, setRange] = useState<BriefRange | null>(null);
  const [sources, setSources] = useState<Record<string, SourcesWindow>>({});
  const stamp = b.brief?.generatedAt ?? "";
  // Item states change as agents finish, so the range is read again whenever one moves.
  const statuses = b.rows.map((r) => `${r.it.id}:${r.col}`).join(",");
  useEffect(() => {
    let live = true;
    // Six weeks back for the comparison, one forward for what is coming.
    b.rpc.call("brief_range", { from: addDays(monday, -42), to: addDays(monday, 13) }).then((r) => { if (live) setRange(r); }, () => {});
    return () => { live = false; };
    // b.running: a week fill changes no item and not the latest brief, so the end of any run reads the range again.
  }, [b.rpc, monday, stamp, statuses, b.running]);
  const need = useCallback(
    (mon: string) => {
      if (sources[mon]) return;
      const w = weekWindow(mon);
      b.rpc.call("sources_window", { from: w.from, to: w.to }).then((s) => setSources((all) => ({ ...all, [mon]: s })), () => {});
    },
    [b.rpc, sources],
  );
  useEffect(() => need(monday), [need, monday]);
  return { range, sources, need };
}
export type Weeks = ReturnType<typeof useWeeks>;

/** The week in the top bar: step a week back or forward, and open any day that has a brief. */
export function WeekStrip({ monday, setMonday, days, viewed, onDay, compact }: { monday: string; setMonday: (m: string) => void; days: string[]; viewed: string | null; onDay: (day: string) => void; compact: boolean }) {
  const today = localDay();
  const has = new Set(days);
  const thisWeek = mondayOf(today);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex items-center gap-1.5">
        <button type="button" className={btnSm} aria-label="The week before" onClick={() => setMonday(addDays(monday, -7))}>‹</button>
        <div className="min-w-[92px] text-center">
          <div className="text-[13px] font-medium leading-4 text-foreground" style={tnum}>{weekName(monday)}</div>
          <div className="text-[11.5px] leading-4 text-muted-foreground" style={tnum}>{weekRange(monday)}</div>
        </div>
        <button type="button" className={btnSm} aria-label="The week after" onClick={() => setMonday(addDays(monday, 7))}>›</button>
        {monday !== thisWeek ? <button type="button" className={btnSm} onClick={() => setMonday(thisWeek)}>This week</button> : null}
      </div>
      <div className="flex items-center gap-1" role="group" aria-label="Days of the week">
        {Array.from({ length: 7 }, (_, n) => addDays(monday, n)).map((day) => {
          const on = has.has(day);
          return (
            <button
              key={day}
              type="button"
              disabled={!on}
              aria-pressed={viewed === day}
              title={on ? `Open the brief of ${part(day, { weekday: "long", day: "numeric", month: "long" })}` : "No brief was written this day"}
              onClick={() => onDay(day)}
              className={cn("nav-db-hover relative grid rounded-lg border text-center outline-none focus-visible:ring-2 focus-visible:ring-ring", compact ? "min-w-8 px-1 py-0.5" : "min-w-[42px] px-1.5 py-1", viewed === day ? "border-foreground bg-foreground text-background" : on ? "border-border bg-card text-foreground hover:border-foreground" : "border-transparent text-muted-foreground", day === today && viewed !== day ? "ring-1 ring-ring" : null)}
            >
              <span className="text-[10.5px] leading-3 opacity-70">{part(day, { weekday: "short" })}</span>
              <span className="text-[12.5px] font-medium leading-4" style={tnum}>{Number(day.slice(8))}</span>
              {on && viewed !== day ? <span aria-hidden className="absolute -bottom-[3px] left-1/2 size-1.5 -translate-x-1/2 rounded-full" style={{ background: "var(--success)" }} /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// One colour per compared week. The app's theme has no chart colours of its own, so these are its state colours.
const PALETTE = ["var(--chart-1, var(--attention))", "var(--chart-2, var(--success))", "var(--chart-3, var(--warning))", "var(--foreground)", "var(--muted-foreground)"];

type Figures = { label: string; values: Array<number | null> };

/** A row per figure, a bar per picked week, each scaled to the largest in its row. */
function CompareTable({ weeks, rows }: { weeks: string[]; rows: Figures[] }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
        {weeks.map((w, n) => <span key={w} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-[3px]" style={{ background: PALETTE[n % PALETTE.length] }} />{weekName(w)}, {weekRange(w)}</span>)}
      </div>
      {rows.map((r, i) => {
        const max = Math.max(1, ...r.values.map((v) => v ?? 0));
        return (
          <div key={r.label} className="grid items-center gap-x-3 gap-y-1" style={{ gridTemplateColumns: "minmax(110px, 170px) minmax(0, 1fr)" }}>
            <div className="text-[12.5px] text-muted-foreground">{r.label}</div>
            <div className="flex flex-col gap-1">
              {r.values.map((v, n) => (
                <div key={n} className="flex items-center gap-2">
                  <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                    {v ? <div className="nav-db-bar h-full rounded-full" style={{ width: `${Math.max(3, (v / max) * 100)}%`, background: PALETTE[n % PALETTE.length], ["--nav-db-i" as string]: i }} /> : null}
                  </div>
                  <span className="w-9 shrink-0 text-right text-[12.5px] font-medium text-foreground" style={tnum}>{v === null ? "…" : v}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const digest = (s: WeekStats, src: SourcesWindow | undefined) => ({
  week: `${weekName(s.monday)}, ${weekRange(s.monday)}`,
  calls: s.meetings.map((m) => ({ date: m.date, title: m.title, decisions: m.decisions, actions: m.actions })),
  items: s.items.map((it) => ({ title: it.title, kind: it.kind, state: it.gone ? "closed" : it.task?.status ?? "todo", settled: it.evidence?.text ?? null })),
  clickupClosed: (src?.clickup.closed ?? []).map((t) => `${t.name} (${t.list})`),
  whatsapp: (src?.whatsapp ?? []).filter((c) => c.total).map((c) => ({ chat: c.name, messages: c.total, fromTheUser: c.mine })),
});

export function WeekView({ b, weeks, monday, open }: { b: BriefApi; weeks: Weeks; monday: string; open: (f: Focus) => void }) {
  const today = localDay();
  const past = addDays(monday, 6) < today;
  // The weeks offered for comparison: this one and the five before it.
  const offered = useMemo(() => Array.from({ length: 6 }, (_, n) => addDays(monday, -7 * n)), [monday]);
  const [picked, setPicked] = useState<string[]>([]);
  // A new week starts by comparing with the week before it.
  useEffect(() => setPicked([addDays(monday, -7)]), [monday]);
  const shown = useMemo(() => [monday, ...picked.filter((w) => w !== monday)].sort(), [monday, picked]);
  useEffect(() => { for (const w of shown) weeks.need(w); }, [shown, weeks]);

  const stats = useMemo(() => new Map(offered.map((w) => [w, weekStats(weeks.range, w)])), [offered, weeks.range]);
  const me = stats.get(monday) ?? weekStats(weeks.range, monday);
  const src = weeks.sources[monday];
  const empty = me.meetings.length === 0 && me.items.length === 0;

  const figures: Figures[] = [
    { label: "Calls held", values: shown.map((w) => stats.get(w)?.meetings.length ?? 0) },
    { label: "Items raised", values: shown.map((w) => stats.get(w)?.items.length ?? 0) },
    { label: "Still open", values: shown.map((w) => stats.get(w)?.open ?? 0) },
    { label: "Closed", values: shown.map((w) => stats.get(w)?.done ?? 0) },
    { label: "Replies owed", values: shown.map((w) => stats.get(w)?.replies ?? 0) },
    { label: "Decisions", values: shown.map((w) => stats.get(w)?.decisions ?? 0) },
    { label: "ClickUp tasks closed", values: shown.map((w) => (weeks.sources[w] ? weeks.sources[w].clickup.closed.length : null)) },
    { label: "WhatsApp messages", values: shown.map((w) => (weeks.sources[w] ? weeks.sources[w].whatsapp.reduce((n, c) => n + c.total, 0) : null)) },
  ];

  const [summary, setSummary] = useState<{ weeks: string; text: string | null; error: string | null } | null>(null);
  const summarise = async () => {
    const label = shown.map(weekName).join(", ");
    setSummary({ weeks: label, text: null, error: null });
    let threadId: string | null = null;
    try {
      const data = shown.map((w) => digest(stats.get(w) ?? weekStats(weeks.range, w), weeks.sources[w]));
      const prompt = [
        shown.length > 1 ? `Compare these ${shown.length} weeks of the user's work for them.` : "Sum up this week of the user's work for them.",
        "Use only the data below: do not look anything up, do not open files, do not run tools. Nobody reads this chat; your reply is shown to the user in a card.",
        "Plain text, no markdown, British English, no dashes as punctuation, at most 170 words. Lead with the biggest change between the weeks (or the main thing about the week). Then what moved forward, what is still open and who is waiting, and one thing to do first. Name people and numbers from the data. If a week has no data, say that in a few words and move on. No greeting, no sign-off line, and do not address the user by name.",
        "",
        JSON.stringify(data),
      ].join("\n");
      threadId = await b.spawn(`Weeks: ${label}`, prompt, b.askModel, "hidden");
      const text = await waitReply(b.sdk, threadId, "", "summary");
      setSummary({ weeks: label, text, error: null });
    } catch (e) {
      setSummary({ weeks: label, text: null, error: said(e) });
    } finally {
      if (threadId) b.sdk.threads.delete({ threadId, childThreadsConfirmed: true }).catch(() => {});
    }
  };

  // What the user marked done in this week, from the dated log, newest first.
  const closedByMe = (weeks.range?.done ?? []).filter((d) => {
    const day = localDay(new Date(d.at));
    return day >= monday && day <= addDays(monday, 6);
  });
  const tiles: Array<[string, number | null]> = [
    ["Calls held", me.meetings.length],
    ["Items raised", me.items.length],
    ["Still open", me.open],
    ["Closed", me.done],
    // Shown only where the reader is set up: a figure from a source that is not connected says nothing.
    ...(src?.clickup.connected === false ? [] : [["ClickUp closed", src ? src.clickup.closed.length : null] as [string, number | null]]),
    ...(src && src.whatsapp.length === 0 ? [] : [["Chat messages", src ? src.whatsapp.reduce((n, c) => n + c.total, 0) : null] as [string, number | null]]),
  ];

  return (
    <div className="flex flex-col gap-4 pb-2">
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        {tiles.map(([label, n], i) => (
          <div key={label} className={cn(tileCls, "nav-db-rise px-3 py-2.5")} style={{ ["--nav-db-i" as string]: i }}>
            <div className={caps}>{label}</div>
            <div className="mt-0.5 text-[22px] font-medium leading-7 text-foreground" style={{ ...display, ...tnum }}>{n === null ? <span className="text-muted-foreground">…</span> : <CountUp value={n} />}</div>
          </div>
        ))}
      </div>

      {empty ? (
        <div className={cn(tileCls, "flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]")}>
          <span className="min-w-0 flex-1 text-foreground">{past ? "No brief reaches back into this week, so its calls and items are not saved here." : "Nothing is saved for this week yet. It fills as briefs are written."}</span>
          {past ? <button type="button" className={cn(btnSm, solid)} disabled={b.running || b.busy === "run" || !b.projectId} onClick={() => void b.runBrief({ from: monday, to: addDays(monday, 6) })}>{b.running ? "Reading your sources…" : "Fill this week"}</button> : null}
        </div>
      ) : null}

      <div className="rounded-[12px] border border-border px-4 py-3">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-medium text-foreground">Compare with</span>
          {offered.slice(1).map((w) => {
            const on = picked.includes(w);
            return <button key={w} type="button" aria-pressed={on} className={cn(btnSm, on ? solid : null)} title={weekRange(w)} onClick={() => setPicked((cur) => (on ? cur.filter((x) => x !== w) : [...cur, w].slice(-4)))}>{weekName(w)}</button>;
          })}
          <button type="button" className={cn(btnSm, "ml-auto")} disabled={summary?.text === null && summary?.error === null && summary !== null} onClick={() => void summarise()}>{shown.length > 1 ? `Summarise ${shown.length} weeks` : "Summarise this week"}</button>
        </div>
        <CompareTable weeks={shown} rows={figures} />
        {summary ? (
          <div className={cn(tileCls, "nav-db-row mt-3 px-3 py-2.5 text-[13px]")}>
            <div className={caps}>Summary of {summary.weeks}</div>
            {summary.error ? <div className="mt-1" style={{ color: "var(--warning)" }}>The summary did not come back. {summary.error}</div> : summary.text === null ? <div className="mt-1 flex items-center gap-2" style={{ color: LIVE }}><Lattice />Writing it</div> : <div className="mt-1 whitespace-pre-wrap text-foreground">{summary.text}</div>}
          </div>
        ) : null}
      </div>

      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className={cn(caps, "flex items-center gap-2")}><SourceLogo source="meeting" name={b.config?.readers.meetings ? "Granola" : null} size={14} />Calls ({me.meetings.length})</div>
          {me.meetings.map((m) => (
            <button key={meetingKey(m)} type="button" onClick={() => open({ t: "meeting", key: meetingKey(m) })} className="nav-db-lift rounded-[10px] border border-border bg-card px-3 py-2 text-left outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <div className="text-[13px] font-medium text-foreground">{m.title}</div>
              <div className="text-[12px] text-muted-foreground" style={tnum}>{[part(m.date, { weekday: "short", day: "numeric", month: "short" }), m.start].filter(Boolean).join(", ")}</div>
            </button>
          ))}
          {me.meetings.length === 0 ? <span className="text-[12.5px] text-muted-foreground">None saved.</span> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className={caps}>Items raised ({me.items.length})</div>
          {me.items.map((it) => {
            const col = it.gone ? "done" : colOf(it.task?.status) ?? "done";
            const here = b.rows.some((r) => r.it.id === it.id);
            return (
              <button key={it.id} type="button" disabled={!here} onClick={() => open({ t: "item", id: it.id })} className={cn("rounded-[10px] border border-border bg-card px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", here ? "nav-db-lift hover:border-foreground" : null)}>
                <div className={cn("text-[13px] font-medium", col === "done" ? "text-muted-foreground line-through" : "text-foreground")}>{it.title}</div>
                <div className="mt-0.5 flex flex-wrap gap-1.5"><span className={chip}>{col === "todo" ? "To do" : col === "doing" ? "Doing" : col === "check" ? "Check" : "Closed"}</span>{it.who ? <span className="text-[12px] text-muted-foreground">{it.who}</span> : null}</div>
              </button>
            );
          })}
          {me.items.length === 0 ? <span className="text-[12.5px] text-muted-foreground">None saved.</span> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className={caps}>You marked done ({closedByMe.length})</div>
          {closedByMe.map((d) => {
            const c = d.clickup;
            return (
              <div key={d.id} className="rounded-[10px] border border-border bg-card px-3 py-2">
                <div className="text-[13px] font-medium text-foreground">{d.title}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground" style={tnum}>
                  <span>{new Date(d.at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  {c.state === "closed" || c.state === "already" || c.state === "noted" ? <span className="inline-flex items-center gap-1"><SourceLogo source="clickup" name="ClickUp" size={12} />{c.state === "closed" ? "closed" : c.state === "noted" ? "noted on" : "already closed"}: {c.name}</span> : c.state === "pending" ? <span style={{ color: LIVE }}>looking for its ClickUp task</span> : c.state === "failed" ? <span style={{ color: "var(--warning)" }}>ClickUp not changed</span> : null}
                </div>
              </div>
            );
          })}
          {closedByMe.length === 0 ? <span className="text-[12.5px] text-muted-foreground">Nothing yet.</span> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className={cn(caps, "flex items-center gap-2")}><SourceLogo source="clickup" name="ClickUp" size={14} />Closed in ClickUp ({src ? src.clickup.closed.length : "…"})</div>
          {(src?.clickup.closed ?? []).slice(0, 25).map((t) => (
            <button key={t.id} type="button" onClick={() => open({ t: "record", kind: "clickup", id: t.id, title: t.name })} className="nav-db-lift rounded-[10px] border border-border bg-card px-3 py-2 text-left outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <div className="text-[13px] font-medium text-foreground">{t.name}</div>
              <div className="text-[12px] text-muted-foreground">{t.list}</div>
            </button>
          ))}
          {src && !src.clickup.connected ? <span className="text-[12.5px] text-muted-foreground">ClickUp is not connected. Add a token in the Daily Brief settings to see tasks closed here.</span> : null}
          <div className={cn(caps, "mt-2 flex items-center gap-2")}><SourceLogo source="whatsapp" name={src?.whatsapp.length ? "WhatsApp" : null} size={14} />Chats</div>
          {src && src.whatsapp.length === 0 ? <span className="text-[12.5px] text-muted-foreground">No chat transcripts are set up on this Mac.</span> : null}
          {(src?.whatsapp ?? []).map((c) => (
            <button key={c.id} type="button" onClick={() => open({ t: "record", kind: "whatsapp", id: c.id, title: c.name })} className="nav-db-lift flex items-baseline justify-between gap-2 rounded-[10px] border border-border bg-card px-3 py-2 text-left outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <span className="text-[13px] font-medium text-foreground">{c.name}</span>
              <span className="text-[12px] text-muted-foreground" style={tnum}>{c.total} message{c.total === 1 ? "" : "s"}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
