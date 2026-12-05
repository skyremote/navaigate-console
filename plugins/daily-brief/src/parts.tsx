// The pieces the brief is drawn from, shared by the full page and the side panel: an item as a
// row and as a board card, the hand-off box, the bar for several items at once, and the run's
// live progress.
import { useEffect, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { BriefItemView, BriefProgress } from "../server-daily-brief";
import { CountUp, LIVE, Lattice, Meter, caps, display, tileCls, tnum } from "./kit";
import { SourceLogo, sourceKey } from "./logos";
import { webLink } from "./safe-link";
import { ASK_RULES, type BriefApi, type Col, type Row, itemLines, lastReply, readAsks, said, waitReply, writeAsk } from "./use-brief";

// Rounded rectangles, like the app's own tiles and segmented controls.
export const btn = "nav-db-hover inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] font-medium text-foreground outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
export const btnSm = "nav-db-hover inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[12px] font-medium text-foreground outline-none hover:border-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
export const solid = "border-foreground bg-foreground text-background hover:opacity-90";
export const chip = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-muted px-2 py-0.5 text-[11.5px] text-muted-foreground";
export const linkCls = "text-[12px] text-muted-foreground underline underline-offset-2 hover:text-foreground";

/** The "Open" after a "Read, no action" line: a link only for a web address, otherwise the address as plain text. */
export function FyiLink({ link }: { link: string | null | undefined }) {
  if (!link) return null;
  const href = webLink(link);
  return href ? <a href={href} target="_blank" rel="noreferrer" className={cn(linkCls, "ml-2")}>Open</a> : <span className="ml-2 break-all text-[12px] text-muted-foreground">{link}</span>;
}

const Tick = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 12 12" className={cn("size-3", className)} aria-hidden><path d="M2.5 6.4l2.3 2.3 4.7-5.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

/** The box that picks an item for the bar below. Picking is not "done": Done is its own button. */
export function SelectBox({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!on); }}
      className={cn("nav-db-check mt-[3px] grid size-4 shrink-0 place-items-center rounded-[5px] border outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30", on ? "border-foreground bg-foreground text-background" : "border-muted-foreground/60 bg-transparent text-transparent hover:border-foreground")}
    >
      <Tick className={on ? "nav-db-pop" : undefined} />
    </button>
  );
}

export function State({ col, live }: { col: Col; live: boolean }) {
  if (col === "doing") return <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: LIVE }}><span className={cn("size-1.5 rounded-full bg-current", live ? "animate-pulse" : null)} />{live ? "Agent working" : "In progress"}</span>;
  if (col === "check") return <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-foreground"><span className="size-1.5 rounded-full" style={{ background: "var(--warning)" }} />Ready to check</span>;
  return null;
}

/** Why a scan moved this item to Check, or what it found if the item was left where it is. */
export function Proof({ it, col, className }: { it: BriefItemView; col: Col; className?: string }) {
  if (!it.evidence) return null;
  // "Moved" is only said while the card sits in Check: proof is also on record for items that were already under way.
  const movedHere = it.moved && col === "check";
  return (
    <span className={cn("inline-flex min-w-0 items-start gap-1.5 text-[11.5px]", className)} style={{ color: "var(--success)" }} title={it.evidence.text}>
      <Tick className="mt-[3px] shrink-0" />
      <span className="min-w-0">{movedHere ? "Moved to Check: " : "Looks settled: "}{it.evidence.text}</span>
    </span>
  );
}

const doneWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
/** Under a done item: when the user marked it, and what became of its ClickUp task (when ClickUp is in use). */
export function DoneLine({ it, className }: { it: BriefItemView; className?: string }) {
  if (!it.closed) return null;
  const c = it.closed.clickup;
  // With ClickUp not connected, or closing switched off, there is nothing to say about it.
  const quiet = c.state === "none" && /not connected|switched off/i.test(c.note ?? "");
  const said =
    c.state === "pending" ? "An agent is looking for its ClickUp task" : c.state === "closed" ? `Closed in ClickUp: ${c.name ?? "its task"}` : c.state === "noted" ? `Noted on the ClickUp record: ${c.name ?? "its record"}` : c.state === "already" ? `Already closed in ClickUp: ${c.name ?? "its task"}` : c.state === "failed" ? `ClickUp was not changed: ${c.note ?? "it could not be reached"}` : "No ClickUp task closed";
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-muted-foreground", className)} style={tnum}>
      <span>Done {doneWhen(it.closed.at)}.</span>
      <span className="inline-flex min-w-0 items-center gap-1.5" title={c.note ?? undefined} style={c.state === "failed" ? { color: "var(--warning)" } : c.state === "pending" ? { color: LIVE } : undefined}>
        {quiet ? null : c.state === "pending" ? <Lattice /> : <SourceLogo source="clickup" name="ClickUp" size={12} />}
        {quiet ? null : <span className="min-w-0">{said}</span>}
      </span>
    </span>
  );
}

type RowProps = { row: Row; b: BriefApi; picked: boolean; onPick: (on: boolean) => void; focused: boolean; onFocus: () => void; children?: ReactNode };

/** An item in the list: pick it, read it, open it, tick it done, or hand it off. */
export function ItemRow({ row, b, picked, onPick, focused, onFocus, children }: RowProps) {
  const { it, col, live } = row;
  const thread = it.task?.threads.at(-1)?.threadId;
  const meta = [it.who, it.when].filter(Boolean).join(", ");
  return (
    <div data-flip={it.id} className={cn("nav-db-hover rounded-[10px] border px-2 py-2", focused ? "border-border bg-muted" : picked ? "border-foreground/40 bg-muted/60" : "border-transparent hover:bg-muted/50")}>
      <div className="flex flex-wrap items-start gap-x-2.5 gap-y-1.5">
        <SelectBox on={picked} onChange={onPick} disabled={!it.task || col === "done"} label={`Pick: ${it.title}`} />
        <SourceLogo source={sourceKey(it.source)} name={it.source} size={16} className="mt-[2px]" />
        {/* In a narrow column the text keeps its width and the buttons drop to their own line. */}
        <button type="button" onClick={onFocus} className="min-w-[min(100%,230px)] flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <div className={cn("text-[13.5px] font-medium", col === "done" ? "text-muted-foreground line-through" : "text-foreground")}>{it.title}</div>
          {it.why ? <div className="text-[12.5px] text-muted-foreground">{it.why}</div> : null}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            {meta ? <span className="text-[12px] text-muted-foreground" style={tnum}>{meta}</span> : null}
            <State col={col} live={live} />
            <Proof it={it} col={col} />
            {col === "done" ? <DoneLine it={it} /> : null}
          </div>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {thread && col !== "todo" ? <button type="button" className={btnSm} onClick={() => b.nav.toThread(thread)}>Chat</button> : null}
          {col === "todo" && it.task ? <button type="button" className={cn(btnSm, focused ? "border-foreground" : null)} onClick={onFocus}>{focused ? "Close" : "Hand off"}</button> : null}
          {it.task ? (
            <button type="button" className={btnSm} title={col === "done" ? "Put it back in To do" : "Mark it done"} onClick={() => it.task && b.setStatus(it.task.id, col === "done" ? "todo" : "done")}>
              {col === "done" ? "Undo" : <><Tick />Done</>}
            </button>
          ) : null}
        </div>
      </div>
      {children ? <div className="mt-2 pl-[26px]">{children}</div> : null}
    </div>
  );
}

/** An item on the board: drag it between columns, pick it, or open it. */
export function BoardCard({ row, b, picked, onPick, focused, onFocus }: RowProps) {
  const { it, col, live } = row;
  const start = (e: DragEvent) => {
    if (!it.task) return;
    e.dataTransfer.setData("text/plain", it.task.id);
    e.dataTransfer.effectAllowed = "move";
  };
  return (
    <div
      data-flip={it.id}
      draggable={!!it.task}
      onDragStart={start}
      className={cn("nav-db-lift mb-1.5 rounded-lg border bg-card p-2 text-[12.5px]", it.task ? "cursor-grab active:cursor-grabbing" : null, focused ? "border-foreground" : picked ? "border-foreground/50" : "border-border", it.moved && col === "check" ? "nav-db-glow" : null)}
    >
      <div className="flex items-start gap-2">
        <SelectBox on={picked} onChange={onPick} disabled={!it.task || col === "done"} label={`Pick: ${it.title}`} />
        <button type="button" onClick={onFocus} className={cn("min-w-0 flex-1 rounded text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", col === "done" ? "text-muted-foreground line-through" : "text-foreground")}>{it.title}</button>
        <SourceLogo source={sourceKey(it.source)} name={it.source} size={15} className="mt-[2px]" />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-6">
        {it.who ? <span className="text-[11.5px] text-muted-foreground">{it.who}</span> : null}
        <State col={col} live={live} />
        {col === "check" && it.task ? <button type="button" className={btnSm} onClick={() => it.task && b.setStatus(it.task.id, "done")}><Tick />Done</button> : null}
      </div>
      <Proof it={it} col={col} className="mt-1 pl-6" />
      {col === "done" ? <DoneLine it={it} className="mt-1 pl-6" /> : null}
    </div>
  );
}

/** Shown while items are picked: hand them all off, a chat each or one chat for the lot, or tick them done. */
export function BulkBar({ b, rows, clear }: { b: BriefApi; rows: Row[]; clear: () => void }) {
  const ready = rows.filter((r) => r.col === "todo" && r.it.task);
  const busy = b.busy === "many";
  const go = async (mode: "each" | "one") => {
    if (await b.handOffMany(ready.map((r) => r.it), mode)) clear();
  };
  const done = () => {
    for (const r of rows) if (r.it.task && r.col !== "done") b.setStatus(r.it.task.id, "done");
    clear();
  };
  return (
    <div className="nav-db-up sticky bottom-2 z-10 mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-foreground/30 bg-card px-3 py-2 shadow-lg">
      <span className="text-[13px] font-medium text-foreground" style={tnum}>{rows.length} picked</span>
      <button type="button" className={cn(btnSm, solid)} disabled={busy || ready.length === 0 || !b.projectId} onClick={() => void go("each")}>{busy ? "Starting…" : `Hand off ${ready.length}, a chat each`}</button>
      <button type="button" className={btnSm} disabled={busy || ready.length < 2 || !b.projectId} onClick={() => void go("one")}>One chat for all</button>
      <button type="button" className={btnSm} disabled={busy} onClick={done}><Tick />Mark done</button>
      <button type="button" className={btnSm} disabled={busy} onClick={clear}>Clear</button>
      <span className="min-w-0 text-[12px] text-muted-foreground">{ready.length < rows.length ? `${rows.length - ready.length} already under way. ` : ""}Each uses its first suggested step. Agents stop at a draft.</span>
    </div>
  );
}

/** Ask: the user questions the item itself before deciding whether to act. The same chat does the work if they press Start. */
function askPrompt(b: BriefApi, item: BriefItemView, question: string) {
  return [
    "The user is asking about an item in their daily brief before deciding whether to act on it. Do no work. Nobody reads this chat: your reply is shown to them inside a card, and they may ask follow-ups.",
    ...(b.brief ? itemLines(b.brief, item) : []),
    "",
    `Their question: "${question}"`,
    "",
    "Answer from the sources, not from the brief's wording: open the record this item came from (the email thread, calendar entry, meeting note, message, post or task) and anything it depends on, and say what it shows now, where it came from, and whether it is still current.",
    ASK_RULES,
  ].join("\n");
}
const askAgain = (question: string) => `Their next question: "${question}"\n\nSame rules as before. ${ASK_RULES}`;

/** The hand-off box for one item: the step, the suggestions that fill it, and one check at a time. Keyed by item, so it starts fresh for each. */
export function HandOff({ b, it, onStarted }: { b: BriefApi; it: BriefItemView; onStarted: () => void }) {
  const first = it.options[0];
  const [text, setText] = useState(first?.text ?? "");
  const [picked, setPicked] = useState<number[]>(first ? [0] : []);
  const [editing, setEditing] = useState(!first);
  const [ask, setAsk] = useState<{ threadId: string | null; busy: boolean; turns: Array<{ q: string; a: string | null }> } | null>(() => {
    const threadId = readAsks()[it.id] ?? null;
    return threadId ? { threadId, busy: false, turns: [] } : null;
  });
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const askBox = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => { if (editing) box.current?.focus(); }, [editing]);
  useEffect(() => { if (asking) askBox.current?.focus(); }, [asking]);

  /** A suggestion adds its wording to the box; pressing it again takes that line out. */
  const togglePick = (n: number) => {
    const opt = it.options[n];
    if (!opt) return;
    const on = picked.includes(n);
    setPicked(on ? picked.filter((x) => x !== n) : [...picked, n]);
    setText((cur) => (on ? cur.split("\n").filter((l) => l.trim() !== opt.text.trim()).join("\n") : cur.trim() ? `${cur.trim()}\n${opt.text}` : opt.text));
  };

  const askAbout = async () => {
    const q = question.trim();
    if (!b.brief || !q || ask?.busy) return;
    let threadId = ask?.threadId ?? null;
    const earlier = ask?.turns ?? [];
    setAsk({ threadId, busy: true, turns: [...earlier, { q, a: null }] });
    setQuestion("");
    const settle = (a: string) => { if (alive.current) setAsk({ threadId, busy: false, turns: [...earlier, { q, a }] }); };
    try {
      let before = "";
      if (threadId) {
        before = await lastReply(b.sdk, threadId);
        await b.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text: askAgain(q), mentions: [] }] });
      } else {
        threadId = await b.spawn(`Question: ${it.title}`, askPrompt(b, it, q), b.askModel, "hidden");
        writeAsk(it.id, threadId);
      }
      settle((await waitReply(b.sdk, threadId, before)) || "No answer came back.");
    } catch (e) {
      settle(`The answer did not come back. ${said(e)}`);
    }
  };

  const start = async () => {
    const steps = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (steps.length === 0 || ask?.busy) return;
    if (await b.handOff(it, steps, ask?.threadId ?? null)) onStarted();
  };

  return (
    <div className={cn(tileCls, "nav-db-row flex flex-col gap-2.5 px-3 py-3")}>
      {it.options.length ? (
        <div className="flex flex-wrap gap-1.5">
          {it.options.map((o, n) => (
            <button key={n} type="button" title={o.text} aria-pressed={picked.includes(n)} onClick={() => togglePick(n)} className={cn(btnSm, picked.includes(n) ? solid : null)}>
              {o.label || `Suggestion ${n + 1}`}
            </button>
          ))}
        </div>
      ) : null}
      {editing ? (
        <textarea ref={box} rows={3} value={text} placeholder="Say what the agent should do" onChange={(e) => setText(e.target.value)} className="block w-full resize-y rounded-lg border border-input bg-card px-2.5 py-2 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      ) : (
        <div className="whitespace-pre-wrap rounded-lg border border-border bg-card px-2.5 py-2 text-[13px] text-foreground">
          {text || <span className="text-muted-foreground">Pick a suggestion, or press Edit and say what you want.</span>}
        </div>
      )}
      {asking ? (
        <div className="nav-db-row flex flex-col gap-2 border-t border-border pt-2.5">
          {ask?.turns.length ? (
            <div className="flex max-h-72 flex-col gap-2 overflow-y-auto text-[12.5px]">
              {ask.turns.map((t, n) => (
                <div key={n} className="nav-db-row">
                  <div className="font-medium text-foreground">{t.q}</div>
                  {t.a === null ? <div className="mt-0.5 flex items-center gap-2" style={{ color: LIVE }}><Lattice />Looking it up</div> : <div className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{t.a}</div>}
                </div>
              ))}
            </div>
          ) : null}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void askAbout(); }}>
            <input ref={askBox} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={ask?.turns.length ? "Ask a follow-up" : "Ask about this item: where it came from, whether it is still true"} className="min-h-7 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 text-[12.5px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            <button type="submit" className={btnSm} disabled={!question.trim() || !!ask?.busy}>Send</button>
          </form>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={cn(btnSm, asking ? "border-foreground" : null)} aria-pressed={asking} onClick={() => setAsking((v) => !v)}>Ask</button>
        <button type="button" className={cn(btnSm, editing ? "border-foreground" : null)} aria-pressed={editing} onClick={() => setEditing((e) => !e)}>Edit</button>
        <button type="button" className={cn(btnSm, solid)} disabled={!text.trim() || !!ask?.busy || b.busy === it.id || !b.projectId} onClick={() => void start()}>{b.busy === it.id ? "Starting…" : "Start"}</button>
        <span className="text-[12px] text-muted-foreground">Ask looks things up and changes nothing. Start stops at a draft. Nothing is sent.</span>
      </div>
    </div>
  );
}

const stepMark = (state: BriefProgress["steps"][number]["state"]) =>
  state === "done" ? (
    <Tick className="nav-db-pop shrink-0 text-foreground" />
  ) : state === "working" ? (
    <span className="mx-[3px] size-1.5 shrink-0 animate-pulse rounded-full" style={{ background: LIVE }} aria-hidden />
  ) : state === "failed" ? (
    <span className="mx-[3px] size-1.5 shrink-0 rounded-full" style={{ background: "var(--warning)" }} aria-hidden />
  ) : (
    <span className="mx-[3px] size-1.5 shrink-0 rounded-full border border-muted-foreground opacity-50" aria-hidden />
  );

/** The run as it happens: a percentage, a meter, and each step with what it read. */
export function RunProgress({ prog }: { prog: BriefProgress }) {
  const working = prog.steps.find((s) => s.state === "working");
  const line = prog.steps.length === 0 ? "Starting" : working ? working.label : "Finishing";
  return (
    <div className={cn(tileCls, "nav-db-rise px-4 py-3.5")} aria-live="polite">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <div className={cn(caps, "flex items-center gap-2")}><Lattice />Reading your sources</div>
          <div key={line} className="nav-db-row mt-1 truncate text-[15px] font-medium text-foreground">{line}</div>
        </div>
        <div className="shrink-0 text-[28px] font-medium leading-8 tracking-[-0.01em] text-foreground" style={{ ...display, ...tnum }}>
          <CountUp value={prog.percent} />
          <span className="text-[15px] text-muted-foreground">%</span>
        </div>
      </div>
      <Meter value={prog.percent / 100} color={LIVE} label="Brief progress" className="mt-3 bg-card" />
      {prog.steps.length ? (
        <ol className="mt-3 grid gap-x-6 gap-y-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
          {prog.steps.map((s) => (
            <li key={s.id} className="flex min-w-0 items-center gap-2 text-[12.5px]">
              {stepMark(s.state)}
              <span className={s.state === "waiting" ? "text-muted-foreground" : "text-foreground"} style={s.state === "working" ? { color: LIVE } : undefined}>{s.label}</span>
              {s.note ? <span key={s.note} className="nav-db-row min-w-0 truncate text-muted-foreground" style={tnum}>{s.note}</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
