// The reader: whatever the user opens from the brief shows here, inside bb. An item with its
// hand-off box, a source's list (the calls, the chats, the ClickUp tasks), a call's notes and
// transcript, an email thread, a chat, a ClickUp task. Nothing opens in another app unless the
// user presses "Open at source". A source this plugin cannot read says so, and where to set it up.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { SourcesWindow } from "../server";
import type { BriefRef } from "../server-daily-brief";
import type { RefKind, SourceRecord } from "../server-sources";
import { LIVE, Lattice, caps, display, tileCls, tnum } from "./kit";
import { SOURCES, SourceLogo, type SourceKey, sourceKey } from "./logos";
import { DoneLine, FyiLink, HandOff, Proof, State, btnSm, chip, linkCls, solid } from "./parts";
import { webLink } from "./safe-link";
import { type BriefApi, type Row, others } from "./use-brief";

export type Focus =
  | { t: "item"; id: string }
  | { t: "source"; key: SourceKey }
  | { t: "meeting"; key: string }
  | { t: "record"; kind: RefKind; id: string; account?: string | null; title?: string | null };

export type Meeting = NonNullable<BriefApi["brief"]>["meetings"][number];
export type Sources = SourcesWindow;
export const meetingKey = (m: { id?: string | null; date: string; start?: string | null }) => m.id || `${m.date}T${m.start ?? ""}`;

export type ReaderProps = {
  b: BriefApi;
  focus: Focus;
  open: (f: Focus) => void;
  back: (() => void) | null;
  close: () => void;
  rows: Row[];
  /** Every call the page knows: the viewed brief's and the viewed week's. */
  meetings: Meeting[];
  /** The other sources for the viewed week; null while they load. */
  sources: Sources | null;
  /** The viewed week, as two times: a chat or a calendar is read for this window. */
  window: { from: string; to: string; label: string };
};

const when = (iso: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
};
const dayShort = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const refLabel = (r: BriefRef) => (r.kind === "meeting" ? "Open the call" : r.kind === "email" ? "Open the thread" : r.kind === "clickup" ? "Open the ClickUp task" : r.kind === "whatsapp" ? "Open the chat" : r.kind === "skool" ? "Open the post" : "Open the event");
/** The service behind each of this plugin's own readers, for its logo. */
const refName = (kind: RefKind): string | null => (kind === "meeting" ? "Granola" : kind === "email" ? "Gmail" : kind === "clickup" ? "ClickUp" : kind === "whatsapp" ? "WhatsApp" : null);
const refSource = (kind: RefKind): SourceKey => (kind === "meeting" ? "meeting" : kind === "email" ? "email" : kind === "clickup" ? "clickup" : kind === "whatsapp" ? "whatsapp" : kind === "skool" ? "skool" : "calendar");

function Head({ logo, name, title, sub, back, close }: { logo: SourceKey | null; name?: string | null; title: ReactNode; sub?: ReactNode; back: (() => void) | null; close: () => void }) {
  return (
    <div className="flex items-start gap-2.5">
      <SourceLogo source={logo} name={name} size={22} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="text-[16px] font-medium leading-6 tracking-[-0.01em] text-foreground" style={display}>{title}</div>
        {sub ? <div className="text-[12.5px] text-muted-foreground" style={tnum}>{sub}</div> : null}
      </div>
      <div className="flex shrink-0 gap-1.5">
        {back ? <button type="button" className={btnSm} onClick={back}>Back</button> : null}
        <button type="button" className={btnSm} onClick={close} aria-label="Close the reader">Close</button>
      </div>
    </div>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-[13px] text-muted-foreground">{children}</p>;
const Pick = ({ onClick, children, className }: { onClick: () => void; children: ReactNode; className?: string }) => (
  <button type="button" onClick={onClick} className={cn("nav-db-lift block w-full rounded-[10px] border border-border bg-card px-3 py-2 text-left text-[13px] text-foreground outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring", className)}>
    {children}
  </button>
);

/** The messages of a chat or thread as bubbles, or the turns of a call as lines. */
function Parts({ rec }: { rec: SourceRecord }) {
  if (rec.parts.length === 0) return null;
  const bubbles = rec.kind === "whatsapp" || rec.kind === "email";
  if (!bubbles) {
    return (
      <div className="flex flex-col gap-2 text-[13px]">
        {rec.parts.map((p, n) => (
          <div key={n} className="flex gap-2.5">
            <span className={cn("w-[68px] shrink-0 truncate text-[12px] font-medium", p.mine ? "text-foreground" : "text-muted-foreground")}>{p.who}</span>
            <span className="min-w-0 whitespace-pre-wrap text-foreground">{p.text}{p.at ? <span className="ml-2 text-[11.5px] text-muted-foreground" style={tnum}>{when(p.at)}</span> : null}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {rec.parts.map((p, n) => (
        <div key={n} className={cn("max-w-[88%] rounded-xl px-3 py-2 text-[13px]", p.mine ? "self-end bg-foreground text-background" : "self-start bg-muted text-foreground")}>
          <div className={cn("mb-0.5 text-[11.5px]", p.mine ? "opacity-70" : "text-muted-foreground")} style={tnum}>{[p.who, when(p.at)].filter(Boolean).join(", ")}</div>
          <div className="whitespace-pre-wrap break-words">{p.text}</div>
        </div>
      ))}
    </div>
  );
}

/** One record read from its source. Shows what it is doing while it reads, and why if it cannot. */
function useRecord(b: BriefApi, args: { kind: RefKind; id: string; account: string | null; title: string | null; from: string | null; to: string | null } | null) {
  const [rec, setRec] = useState<SourceRecord | null>(null);
  const key = args ? JSON.stringify(args) : "";
  useEffect(() => {
    setRec(null);
    if (!args) return;
    let live = true;
    b.rpc.call("source_read", args).then(
      (r) => { if (live) setRec(r); },
      (e) => { if (live) setRec({ kind: args.kind, title: args.title ?? "Record", subtitle: null, link: null, facts: [], parts: [], note: `It could not be read: ${e instanceof Error ? e.message : String(e)}` }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, b.rpc]);
  return rec;
}

const Reading = ({ what }: { what: string }) => <div className="flex items-center gap-2 text-[13px]" style={{ color: LIVE }}><Lattice />Reading {what}</div>;

function RecordBody({ rec }: { rec: SourceRecord }) {
  return (
    <>
      {rec.facts.length ? (
        <div className="flex flex-wrap gap-1.5">
          {rec.facts.map((f) => <span key={f.label} className={chip}><span className="text-foreground">{f.label}</span>{f.value}</span>)}
        </div>
      ) : null}
      {rec.note ? <p className="rounded-lg border border-border px-3 py-2 text-[12.5px] text-muted-foreground">{rec.note}</p> : null}
      <Parts rec={rec} />
      {webLink(rec.link) ? <a href={webLink(rec.link)!} target="_blank" rel="noreferrer" className={linkCls}>Open at source</a> : null}
    </>
  );
}

function RecordView({ p, f }: { p: ReaderProps; f: Extract<Focus, { t: "record" }> }) {
  const chat = f.kind === "whatsapp";
  const rec = useRecord(p.b, { kind: f.kind, id: f.id, account: f.account ?? null, title: f.title ?? null, from: chat ? p.window.from : null, to: chat ? p.window.to : null });
  const what = f.kind === "email" ? "the thread" : f.kind === "whatsapp" ? "the chat" : f.kind === "clickup" ? "the task" : f.kind === "meeting" ? "the transcript" : "the record";
  return (
    <>
      <Head logo={refSource(f.kind)} name={refName(f.kind)} title={rec?.title ?? f.title ?? "Opening"} sub={rec?.subtitle ?? (chat ? p.window.label : null)} back={p.back} close={p.close} />
      {rec ? <RecordBody rec={rec} /> : <Reading what={what} />}
    </>
  );
}

function MeetingView({ p, m }: { p: ReaderProps; m: Meeting }) {
  const key = meetingKey(m);
  const [full, setFull] = useState(false);
  const rec = useRecord(p.b, full ? { kind: "meeting", id: key, account: null, title: m.title, from: null, to: null } : null);
  const from = p.rows.filter((r) => r.it.refs.some((x) => x.kind === "meeting" && x.id === key));
  return (
    <>
      <Head logo="meeting" name={p.b.config?.readers.meetings ? "Granola" : null} title={m.title} sub={[dayShort(m.date), m.start].filter(Boolean).join(", ")} back={p.back} close={p.close} />
      {m.attendees.length ? <div className="text-[12.5px] text-muted-foreground">With {others(m.attendees, p.b.config?.yourName).join(", ") || "nobody else named"}</div> : null}
      {m.summary ? <p className="text-[13.5px] text-foreground">{m.summary}</p> : null}
      {([["Decisions", m.decisions], ["Actions", m.actions]] as const).map(([label, lines]) =>
        lines.length ? (
          <div key={label}>
            <div className={caps}>{label}</div>
            <ul className="mt-1 list-disc pl-4 text-[13px] text-foreground">{lines.map((l, k) => <li key={k} className="mt-0.5">{l}</li>)}</ul>
          </div>
        ) : null,
      )}
      {from.length ? (
        <div className="flex flex-col gap-1.5">
          <div className={caps}>Items from this call</div>
          {from.map((r) => <Pick key={r.it.id} onClick={() => p.open({ t: "item", id: r.it.id })}><span className="font-medium">{r.it.title}</span><span className="ml-2"><State col={r.col} live={r.live} /></span></Pick>)}
        </div>
      ) : null}
      <div>
        <button type="button" className={cn(btnSm, full ? "border-foreground" : null)} aria-pressed={full} onClick={() => setFull((v) => !v)}>{full ? "Hide the transcript" : "Full transcript"}</button>
      </div>
      {full ? rec ? <RecordBody rec={rec} /> : <Reading what="the transcript" /> : null}
    </>
  );
}

function ItemView({ p, row }: { p: ReaderProps; row: Row }) {
  const { it, col, live } = row;
  const thread = it.task?.threads.at(-1)?.threadId;
  const href = webLink(it.link);
  const openRef = (r: BriefRef) => (r.kind === "meeting" ? p.open({ t: "meeting", key: r.id }) : p.open({ t: "record", kind: r.kind, id: r.id, account: r.account, title: r.label ?? it.title }));
  return (
    <>
      <Head logo={sourceKey(it.source)} name={it.source} title={it.title} sub={[it.group, it.who, it.when].filter(Boolean).join(", ")} back={p.back} close={p.close} />
      {it.why ? <p className="text-[13.5px] text-foreground">{it.why}</p> : null}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <State col={col} live={live} />
        {it.refs.map((r, n) => (r.kind === "skool" || r.kind === "calendar" ? null : <button key={n} type="button" className={btnSm} onClick={() => openRef(r)}><SourceLogo source={refSource(r.kind)} name={refName(r.kind)} size={13} />{refLabel(r)}</button>))}
        {href ? <a href={href} target="_blank" rel="noreferrer" className={linkCls}>Open at source</a> : null}
      </div>
      {it.evidence ? <div className={cn(tileCls, "px-3 py-2")}><Proof it={it} col={col} className="text-[12.5px]" /></div> : null}
      {col === "done" && it.closed ? <div className={cn(tileCls, "px-3 py-2")}><DoneLine it={it} className="text-[12.5px]" /></div> : null}
      {col === "todo" && it.task ? (
        <HandOff key={it.id} b={p.b} it={it} onStarted={p.close} />
      ) : it.task ? (
        <div className="flex flex-wrap gap-2">
          {thread ? <button type="button" className={cn(btnSm, solid)} onClick={() => p.b.nav.toThread(thread)}>Open its chat</button> : null}
          {col !== "done" ? <button type="button" className={btnSm} onClick={() => it.task && p.b.setStatus(it.task.id, "done")}>Mark done</button> : null}
          <button type="button" className={btnSm} onClick={() => it.task && p.b.setStatus(it.task.id, "todo")}>Back to To do</button>
        </div>
      ) : (
        <Empty>This item has no to-do item yet, so it cannot be handed off.</Empty>
      )}
    </>
  );
}

const overdue = (due: string | null) => !!due && due < new Date().toLocaleDateString("en-CA");

function SourceList({ p, k }: { p: ReaderProps; k: SourceKey }) {
  const meta = SOURCES.find((s) => s.key === k);
  const brief = p.b.brief;
  const note = brief?.sources.find((s) => sourceKey(s.name) === k || (k === "clickup" && /task/i.test(s.name)));
  const mine = p.rows.filter((r) => sourceKey(r.it.source) === k);
  const fyi = (brief?.fyi ?? []).filter((f) => sourceKey(f.source) === k);
  const itemPicks = mine.length ? (
    <div className="flex flex-col gap-1.5">
      <div className={caps}>Needs you</div>
      {mine.map((r) => <Pick key={r.it.id} onClick={() => p.open({ t: "item", id: r.it.id })}><span className="font-medium">{r.it.title}</span><span className="ml-2"><State col={r.col} live={r.live} /></span></Pick>)}
    </div>
  ) : null;
  const fyiLines = fyi.length ? (
    <div>
      <div className={caps}>Read, no action</div>
      <ul className="mt-1 flex flex-col gap-1.5 text-[12.5px] text-foreground">
        {fyi.map((f, n) => <li key={n}>{f.title}<FyiLink link={f.link} /></li>)}
      </ul>
    </div>
  ) : null;

  // Chat transcripts and ClickUp are read live here, so a failure in the last brief's own read is old news.
  const readLive = (k === "whatsapp" && (p.sources?.whatsapp.length ?? 0) > 0) || (k === "clickup" && !!p.sources?.clickup.connected && !p.sources.clickup.error);
  let body: ReactNode = null;
  if (k === "meeting") {
    const calls = [...p.meetings].sort((a, b) => `${b.date} ${b.start ?? ""}`.localeCompare(`${a.date} ${a.start ?? ""}`));
    body = calls.length ? (
      <div className="flex flex-col gap-1.5">
        {calls.map((m) => (
          <Pick key={meetingKey(m)} onClick={() => p.open({ t: "meeting", key: meetingKey(m) })}>
            <div className="font-medium">{m.title}</div>
            <div className="text-[12px] text-muted-foreground" style={tnum}>{[dayShort(m.date), m.start, others(m.attendees, p.b.config?.yourName).slice(0, 3).join(", ")].filter(Boolean).join(", ")}</div>
          </Pick>
        ))}
      </div>
    ) : <Empty>No calls in this window.</Empty>;
  } else if (k === "whatsapp") {
    const chats = p.sources?.whatsapp ?? [];
    body = !p.sources ? <Reading what="the chats" /> : chats.length ? (
      <div className="flex flex-col gap-1.5">
        {chats.map((c) => (
          <Pick key={c.id} onClick={() => p.open({ t: "record", kind: "whatsapp", id: c.id, title: c.name })}>
            <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{c.name}</span><span className="text-[12px] text-muted-foreground" style={tnum}>{c.total} message{c.total === 1 ? "" : "s"}, {c.mine} from you</span></div>
            {c.last ? <div className="mt-0.5 truncate text-[12px] text-muted-foreground">{c.last.who}: {c.last.text}</div> : <div className="mt-0.5 text-[12px] text-muted-foreground">Nothing said in {p.window.label}.</div>}
          </Pick>
        ))}
      </div>
    ) : note ? null : <Empty>No chat transcripts are set up on this Mac. To read chats here, point the Daily Brief settings at a folder of chat transcripts (the README shows the format). The brief can still read your chats with your agent's own tools.</Empty>;
  } else if (k === "clickup") {
    const cu = p.sources?.clickup;
    const open = cu?.open ?? [];
    const floor = new Date(Date.now() - 30 * 86_400_000).toLocaleDateString("en-CA");
    const late = open.filter((t) => overdue(t.due) && (t.due ?? "") >= floor);
    const stale = open.filter((t) => overdue(t.due) && (t.due ?? "") < floor);
    const task = (t: (typeof open)[number]) => (
      <Pick key={t.id} onClick={() => p.open({ t: "record", kind: "clickup", id: t.id, title: t.name })}>
        <div className="font-medium">{t.name}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-muted-foreground" style={tnum}>
          <span>{t.list}</span><span>{t.status}</span>{t.due ? <span style={overdue(t.due) && !t.closedAt ? { color: "var(--warning)" } : undefined}>due {dayShort(t.due)}</span> : null}
        </div>
      </Pick>
    );
    body = !p.sources ? <Reading what="ClickUp" /> : !cu?.connected ? (note ? null : <Empty>ClickUp is not connected. Add a ClickUp token in the Daily Brief settings to see your tasks here. The brief can still read any task tool your agent has.</Empty>) : (
      <>
        {cu.error ? <Empty>ClickUp could not be read: {cu.error}</Empty> : null}
        {cu.closed.length ? <div className="flex flex-col gap-1.5"><div className={caps}>Closed in {p.window.label} ({cu.closed.length})</div>{cu.closed.slice(0, 30).map(task)}</div> : null}
        {late.length ? <div className="flex flex-col gap-1.5"><div className={caps}>Overdue in the last 30 days ({late.length})</div>{late.slice(0, 30).map(task)}</div> : null}
        <div className="flex flex-col gap-1.5"><div className={caps}>Due ahead or undated ({open.filter((t) => !overdue(t.due)).length})</div>{open.filter((t) => !overdue(t.due)).slice(0, 40).map(task)}</div>
        {stale.length ? (
          <details>
            <summary className={cn(caps, "cursor-pointer")}>Overdue for more than 30 days ({stale.length})</summary>
            <div className="mt-1.5 flex flex-col gap-1.5">{stale.slice(0, 40).map(task)}</div>
          </details>
        ) : null}
        <p className="text-[12px] text-muted-foreground">{cu.openTotal} open tasks are assigned to you in ClickUp. {p.b.config?.closeOnDone ? "The only change the brief makes there is closing the task of an item you mark done." : "The brief only reads ClickUp; it never changes it."}</p>
      </>
    );
  } else if (k === "calendar") {
    const cal = p.sources?.calendar;
    const events = [...(cal?.events ?? [])].sort((a, b) => a.start.localeCompare(b.start));
    body = !p.sources ? <Reading what="the calendar" /> : cal?.error ? <Empty>The calendar could not be read: {cal.error}</Empty> : events.length ? (
      <div className="flex flex-col gap-1.5">
        {events.map((e, n) => (
          <div key={n} className="rounded-[10px] border border-border bg-card px-3 py-2 text-[13px]">
            <div className="font-medium text-foreground">{e.title}</div>
            <div className="text-[12px] text-muted-foreground" style={tnum}>{e.allDay ? `${dayShort(e.start.slice(0, 10))}, all day` : when(e.start)}{e.location ? `, ${e.location}` : ""}</div>
          </div>
        ))}
      </div>
    ) : <Empty>Nothing in the calendar for {p.window.label}.</Empty>;
  } else if (k === "skool" && !note && !p.b.config?.communityUrl) {
    body = <Empty>No community is set up. Add its address in the Daily Brief settings and the brief checks it for posts waiting on you.</Empty>;
  } else if (k === "email" && !note) {
    body = <Empty>The last brief did not read any email. It reads whichever mail tools your agent has; connect one and run the brief again.</Empty>;
  }

  return (
    <>
      <Head logo={k} name={k === "whatsapp" && (p.sources?.whatsapp.length ?? 0) > 0 ? "WhatsApp" : k === "clickup" && p.sources?.clickup.connected ? "ClickUp" : note?.name} title={meta?.label ?? "Source"} sub={[p.window.label, note?.ok ? note.read : null].filter(Boolean).join(", ")} back={p.back} close={p.close} />
      {note && !note.ok && !readLive ? <p className="rounded-lg border border-border px-3 py-2 text-[12.5px]" style={{ color: "var(--warning)" }}>The last brief could not read this source: {note.note ?? "no reason given"}.</p> : null}
      {itemPicks}
      {body}
      {fyiLines}
      {!itemPicks && !body && !fyiLines ? <Empty>Nothing from this source in the brief.</Empty> : null}
    </>
  );
}

export function Reader(p: ReaderProps) {
  const f = p.focus;
  let body: ReactNode;
  if (f.t === "item") {
    const row = p.rows.find((r) => r.it.id === f.id);
    body = row ? <ItemView p={p} row={row} /> : <><Head logo={null} title="This item is no longer in the brief" back={p.back} close={p.close} /></>;
  } else if (f.t === "source") {
    body = <SourceList p={p} k={f.key} />;
  } else if (f.t === "meeting") {
    const m = p.meetings.find((x) => meetingKey(x) === f.key);
    body = m ? <MeetingView key={f.key} p={p} m={m} /> : <RecordView p={p} f={{ t: "record", kind: "meeting", id: f.key, title: "Call" }} />;
  } else {
    body = <RecordView key={`${f.kind}:${f.id}`} p={p} f={f} />;
  }
  return <div key={JSON.stringify(f)} className="nav-db-slide flex flex-col gap-3">{body}</div>;
}
