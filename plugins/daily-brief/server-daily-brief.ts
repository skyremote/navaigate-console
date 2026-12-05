// The daily brief's engine. It began as a Home card in NavAIgate Console 1.13.1 and became
// its own plugin.
//
// The daily-brief skill sweeps the sources in a chat and hands the result to this plugin with
// `bb daily-brief save <file>`. The plugin checks it and keeps one file a day:
//     <BRIEF_DIR>/YYYY-MM-DD.json
// brief_today reads the newest file, makes one to-do item per brief item the first time it sees
// it (the link is kept in plugin storage under daily-brief:v1:tasks), and returns the brief with
// each item's live to-do status. The page, the Console's to-do panel and its Board therefore
// show the same items in the same state.
//
// One shape, one place: the brief file's shape and the progress file's shape are both defined
// here, and the skill reaches them only through the `bb daily-brief` command. Nothing here reads
// a network source or sends anything.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { REF_KINDS } from "./server-sources.ts";

/** A local folder, never a network share: a slow share would stall every read of the page. */
export const BRIEF_DIR = process.env.DAILY_BRIEF_DIR?.trim() || path.join(os.homedir(), ".navaigate", "daily-brief", "brief-data");
export const BRIEF_GROUPS = ["Do first", "Today", "Can wait"] as const;
export const BRIEF_KINDS = ["reply", "decision", "due", "do"] as const;
const STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled"] as const;
export const MAX_ITEMS = 12;
export const MAX_FYI = 15;
const MAX_TITLE = 300;
const MAX_READ = 28;

const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optional = z.string().nullable().default(null);
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.json$/;
/** A past week filled in afterwards. Its own name, so it is never taken for "the latest brief". */
const WEEK_FILE = /^\d{4}-\d{2}-\d{2}\.week\.json$/;

/** Where an item came from, precisely enough for the page to open the record itself. */
const refSchema = z.object({
  kind: z.enum(REF_KINDS),
  /** email: the mail thread id. whatsapp: the chat id from `bb daily-brief whatsapp`. clickup: the task id. meeting: the meeting-notes id. skool: the community post's address. */
  id: z.string().min(1),
  /** email only: the inbox the thread is in. */
  account: optional,
  label: optional,
});
export type BriefRef = z.infer<typeof refSchema>;
/** Proof a scan found that an item looks settled. It moves the item to Check, never to Done. */
const evidenceSchema = z.object({ text: z.string().min(1), source: z.string().default(""), at: optional });
export type Evidence = z.infer<typeof evidenceSchema>;

const itemSchema = z.object({
  /** Stable across days: an item carried forward keeps the id it was first given. */
  id: z.string().min(1),
  group: z.enum(BRIEF_GROUPS),
  kind: z.enum(BRIEF_KINDS).default("do"),
  title: z.string().trim().min(1).max(MAX_TITLE),
  why: z.string().default(""),
  source: z.string().default(""),
  who: optional,
  when: optional,
  link: optional,
  /** The hand-off choices: what an agent could do with this item. */
  options: z.array(z.object({ label: z.string(), text: z.string() })).default([]),
  refs: z.array(refSchema).default([]),
  evidence: evidenceSchema.nullable().default(null),
});

export const briefFileSchema = z.object({
  date: dayText,
  generatedAt: z.string(),
  coversFrom: optional,
  headline: optional,
  /** True for a past week filled in afterwards: meetings and notes only, no items. */
  fill: z.boolean().default(false),
  sources: z.array(z.object({ name: z.string(), read: z.string().default(""), ok: z.boolean().default(true), note: optional })).default([]),
  items: z.array(itemSchema).default([]),
  fyi: z.array(z.object({ title: z.string(), source: z.string().default(""), link: optional })).default([]),
  meetings: z
    .array(
      z.object({
        /** The Granola id, so the page can open the full transcript. */
        id: optional,
        title: z.string(),
        date: z.string(),
        start: optional,
        attendees: z.array(z.string()).default([]),
        summary: z.string().default(""),
        decisions: z.array(z.string()).default([]),
        actions: z.array(z.string()).default([]),
        path: optional,
      }),
    )
    .default([]),
});
export type BriefFile = z.infer<typeof briefFileSchema>;

const taskSchema = z.object({
  id: z.string(),
  key: z.string(),
  status: z.enum(STATUSES),
  threads: z.array(z.object({ threadId: z.string(), live: z.string() })),
});
/**
 * What happened after the user marked an item done: when, and what became of its ClickUp task.
 *   pending  an agent is looking for the task
 *   closed   this plugin closed it (prev is the status it had, so an undo can put it back)
 *   already  ClickUp already showed it closed
 *   noted    it is a CRM record (a deal, a contact): it kept its stage and got a dated note
 *   none     no task was closed (there is none, the agent was not sure, or closing is switched off)
 *   failed   ClickUp refused or could not be reached
 */
const doneSchema = z.object({
  at: z.string(),
  title: z.string(),
  clickup: z.object({
    state: z.enum(["pending", "closed", "already", "noted", "none", "failed"]),
    taskId: optional,
    prev: optional,
    name: optional,
    note: optional,
    /** The hidden chat that is looking, and when it started. */
    chat: optional,
    since: z.number().default(0),
  }),
});
export type DoneEntry = z.infer<typeof doneSchema>;

const itemViewSchema = itemSchema.extend({
  /** The to-do item behind this brief item; null until one exists. */
  task: taskSchema.nullable(),
  /** True when its to-do item was deleted or finished long ago: the page leaves it out. */
  gone: z.boolean(),
  /** True once a scan's proof has moved this item to Check. It is moved once, never again. */
  moved: z.boolean().default(false),
  /** Set once the user has marked it done: when, and what became of its ClickUp task. */
  closed: doneSchema.nullable().default(null),
});
export type BriefItemView = z.infer<typeof itemViewSchema>;
export type TodoStatus = (typeof STATUSES)[number];
export const TODO_STATUSES = STATUSES;

export const briefTodayInput = z.object({
  /** The bb project new to-do items are filed under. Null reads the brief without making any. */
  project: z.object({ id: z.string().min(1), name: z.string().min(1).max(80) }).nullable(),
  /** A past day's brief; null or absent is the newest. Only the newest brief makes to-do items. */
  day: dayText.nullable().optional(),
  /** The bb project a hidden agent may start in (the local one when away). Absent: no agent is started on this read. */
  chatProjectId: z.string().min(1).nullable().optional(),
});
const briefViewSchema = briefFileSchema.extend({ items: z.array(itemViewSchema) });
export type BriefView = z.infer<typeof briefViewSchema>;
export const briefTodaySchema = z.object({
  brief: briefViewSchema.nullable(),
  error: z.string().nullable(),
  /** False when the page asked for an earlier day and a newer brief exists. */
  latest: z.boolean().default(true),
});
export const briefRangeInput = z.object({ from: dayText, to: dayText });
export const briefRangeSchema = z.object({
  /** Every brief that covers any part of the range, oldest first, with each item's live state. */
  briefs: z.array(briefViewSchema),
  /** Every day that has a brief of its own, for the week strip. */
  days: z.array(dayText),
  /** The dated log of what the user marked done, newest first. */
  done: z.array(doneSchema.extend({ id: z.string() })).default([]),
});
export type BriefRange = z.infer<typeof briefRangeSchema>;
export type BriefToday = z.infer<typeof briefTodaySchema>;

const dayFiles = (dir: string): string[] => fs.readdirSync(dir).filter((f) => DAY_FILE.test(f)).sort();

function readFile(dir: string, name: string): { brief: BriefFile | null; error: string | null } {
  try {
    const parsed = briefFileSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    if (parsed.success) return { brief: parsed.data, error: null };
    const first = parsed.error.issues[0];
    return { brief: null, error: `${name} is not in the brief's shape: ${first ? `${first.path.join(".")} ${first.message}` : "unknown problem"}` };
  } catch (e) {
    return { brief: null, error: `${name} could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The newest dated file in the folder, parsed. A missing folder is "no brief yet", not an error. */
export function readLatest(dir: string): { brief: BriefFile | null; error: string | null } {
  let names: string[];
  try {
    names = dayFiles(dir);
  } catch {
    return { brief: null, error: null };
  }
  const name = names.at(-1);
  return name ? readFile(dir, name) : { brief: null, error: null };
}

/** One day's brief, or "no brief" when that day has none. */
export function readDay(dir: string, day: string): { brief: BriefFile | null; error: string | null } {
  return fs.existsSync(path.join(dir, `${day}.json`)) ? readFile(dir, `${day}.json`) : { brief: null, error: null };
}

/** The days that have a brief of their own, oldest first. */
export function briefDays(dir: string): string[] {
  try {
    return dayFiles(dir).map((f) => f.slice(0, 10));
  } catch {
    return [];
  }
}

/**
 * Every brief that covers any part of from..to (both YYYY-MM-DD), oldest first: a brief written
 * on a later day still belongs to the range when its window reaches back into it. Week fills
 * are included. Unreadable files are skipped; the newest 40 are kept.
 */
export function readRange(dir: string, from: string, to: string): BriefFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => DAY_FILE.test(f) || WEEK_FILE.test(f)).sort();
  } catch {
    return [];
  }
  const out: BriefFile[] = [];
  for (const name of names) {
    if (name.slice(0, 10) < from) continue;
    const got = readFile(dir, name).brief;
    if (!got) continue;
    const since = got.coversFrom && !Number.isNaN(new Date(got.coversFrom).getTime()) ? new Date(got.coversFrom).toLocaleDateString("en-CA") : got.date;
    if (since <= to) out.push(got);
  }
  return out.slice(-40);
}

/** A stable handle for a call: its meeting-notes id, else its day and start time. */
export const meetingKey = (m: { id?: string | null; date: string; start?: string | null }) => m.id || `${m.date}T${m.start ?? ""}`;

/**
 * Fill in the links an item plainly has but the brief did not write down: a ClickUp or community
 * (Skool) address in its link, and the call it came from when its source is the meeting notes.
 * `me` is the user's own name, which is in every call and so says nothing about which one. The
 * file is not changed; this only helps the page open the right record.
 */
export function deriveRefs(brief: BriefFile, me = ""): BriefFile {
  const first = (name: string) => name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const myFirst = first(me);
  return {
    ...brief,
    items: brief.items.map((it) => {
      const refs = [...it.refs];
      const has = (kind: BriefRef["kind"]) => refs.some((r) => r.kind === kind);
      const cu = it.link ? /app\.clickup\.com\/t\/([a-z0-9]+)/i.exec(it.link) : null;
      if (cu && !has("clickup")) refs.push({ kind: "clickup", id: cu[1], account: null, label: null });
      if (it.link && /skool\.com\//i.test(it.link) && !has("skool")) refs.push({ kind: "skool", id: it.link, account: null, label: null });
      if (/meeting/i.test(it.source) && !has("meeting")) {
        const sameDay = brief.meetings.filter((m) => m.date === it.when);
        const who = (it.who ?? "").toLowerCase();
        const scored = sameDay
          .map((m) => ({ m, n: m.attendees.filter((a) => first(a).length > 2 && first(a) !== myFirst && who.includes(first(a))).length }))
          .sort((a, b) => b.n - a.n);
        const hit = scored[0] && (scored[0].n > 0 || sameDay.length === 1) ? scored[0].m : null;
        if (hit) refs.push({ kind: "meeting", id: meetingKey(hit), account: null, label: hit.title });
      }
      return refs.length === it.refs.length ? it : { ...it, refs };
    }),
  };
}

/* ---------- Checking and saving a brief ----------
 * The skill writes its brief to a scratch file and runs `bb daily-brief save <file>`. The
 * rules below are stricter than the reader's shape: they are what a good brief looks like
 * (three hand-off choices, short source counts, the caps), so a weak brief is sent back to
 * the chat to fix instead of reaching the page.
 */
export function checkBrief(data: unknown): string[] {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return ["the file must hold one object"];
  const d = data as Record<string, unknown>;
  const problems: string[] = [];
  const text = (obj: Record<string, unknown>, key: string, where: string, required = true) => {
    const v = obj[key];
    if ((v === null || v === undefined) && !required) return;
    if (typeof v !== "string" || (required && !v.trim())) problems.push(`${where}.${key} must be ${required ? "non-empty " : ""}text`);
  };
  const rows = (key: string): Array<Record<string, unknown>> => {
    const v = d[key] ?? [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "object" && x !== null && !Array.isArray(x))) {
      problems.push(`${key} must be a list of objects`);
      return [];
    }
    return v as Array<Record<string, unknown>>;
  };

  text(d, "date", "brief");
  text(d, "generatedAt", "brief");
  if (typeof d.date === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) problems.push(`date must be YYYY-MM-DD, got ${d.date}`);
  if (typeof d.generatedAt === "string" && Number.isNaN(new Date(d.generatedAt).getTime())) problems.push("generatedAt must be a real ISO time with its offset");
  for (const key of ["coversFrom", "headline"]) text(d, key, "brief", false);

  rows("sources").forEach((s, n) => {
    text(s, "name", `sources[${n}]`);
    if (typeof (s.ok ?? true) !== "boolean") problems.push(`sources[${n}].ok must be true or false`);
    if (typeof s.read === "string" && s.read.length > MAX_READ) problems.push(`sources[${n}].read must be a short count of ${MAX_READ} characters or fewer, such as '41 threads'`);
    if (s.ok === false && !s.note) problems.push(`sources[${n}] failed, so it needs a note saying why`);
  });

  const items = rows("items");
  if (d.fill !== undefined && typeof d.fill !== "boolean") problems.push("fill must be true or false");
  if (d.fill === true && items.length) problems.push("a week fill has no items: put what happened in meetings and fyi");
  if (items.length > MAX_ITEMS) problems.push(`${items.length} items; the cap is ${MAX_ITEMS}`);
  const seen = new Set<unknown>();
  items.forEach((it, n) => {
    const where = `items[${n}]`;
    for (const key of ["id", "title", "why", "source"]) text(it, key, where);
    for (const key of ["who", "when", "link"]) text(it, key, where, false);
    if (seen.has(it.id)) problems.push(`${where}.id ${String(it.id)} is used twice`);
    seen.add(it.id);
    if (typeof it.title === "string" && it.title.length > MAX_TITLE) problems.push(`${where}.title is longer than ${MAX_TITLE} characters`);
    if (!BRIEF_GROUPS.includes(it.group as never)) problems.push(`${where}.group must be one of: ${BRIEF_GROUPS.join(", ")}`);
    if (!BRIEF_KINDS.includes(it.kind as never)) problems.push(`${where}.kind must be one of: ${BRIEF_KINDS.join(", ")}`);
    if (typeof it.link === "string" && !/^https?:\/\//.test(it.link)) problems.push(`${where}.link must start with http:// or https://, or be null`);
    const refs = it.refs ?? [];
    if (!Array.isArray(refs)) problems.push(`${where}.refs must be a list`);
    else
      refs.forEach((r, k) => {
        const ref = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
        if (!(REF_KINDS as readonly unknown[]).includes(ref.kind)) problems.push(`${where}.refs[${k}].kind must be one of: ${REF_KINDS.join(", ")}`);
        text(ref, "id", `${where}.refs[${k}]`);
        if (ref.kind === "email" && (typeof ref.account !== "string" || !ref.account.includes("@"))) problems.push(`${where}.refs[${k}].account must be the inbox the thread is in, such as you@example.com`);
      });
    if (it.evidence !== null && it.evidence !== undefined) {
      if (typeof it.evidence !== "object" || Array.isArray(it.evidence)) problems.push(`${where}.evidence must be an object or null`);
      else text(it.evidence as Record<string, unknown>, "text", `${where}.evidence`);
    }
    const opts = it.options;
    if (!Array.isArray(opts) || opts.length !== 3 || !opts.every((o) => typeof o === "object" && o !== null)) {
      problems.push(`${where}.options must be exactly three hand-off choices`);
    } else {
      opts.forEach((o, k) => {
        text(o as Record<string, unknown>, "label", `${where}.options[${k}]`);
        text(o as Record<string, unknown>, "text", `${where}.options[${k}]`);
      });
    }
  });

  const fyi = rows("fyi");
  if (fyi.length > MAX_FYI) problems.push(`${fyi.length} fyi lines; the cap is ${MAX_FYI}`);
  fyi.forEach((f, n) => {
    text(f, "title", `fyi[${n}]`);
    text(f, "link", `fyi[${n}]`, false);
    // The same check as an item's link: the page renders it as a link, so only web addresses pass.
    if (typeof f.link === "string" && !/^https?:\/\//.test(f.link)) problems.push(`fyi[${n}].link must start with http:// or https://, or be null`);
  });

  rows("meetings").forEach((m, n) => {
    const where = `meetings[${n}]`;
    text(m, "title", where);
    text(m, "date", where);
    for (const key of ["attendees", "decisions", "actions"]) {
      const v = m[key] ?? [];
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) problems.push(`${where}.${key} must be a list of text`);
    }
  });

  if (JSON.stringify(data).includes("—")) problems.push("the brief contains an em dash; use a comma or restructure");
  if (problems.length === 0) {
    // The reader has the last word: whatever passes here must also open on the page.
    const parsed = briefFileSchema.safeParse(data);
    if (!parsed.success) for (const issue of parsed.error.issues.slice(0, 5)) problems.push(`${issue.path.join(".")} ${issue.message}`);
  }
  return problems;
}

/**
 * Check a brief and, if it passes, keep it as the day's file. Written whole, so the page never
 * reads half a file. The time it was written is stamped here, from this machine's clock: the
 * next brief's window starts at that time, so a rounded or guessed time would skip minutes.
 */
export function saveBrief(dir: string, data: unknown, now: () => number = Date.now): { ok: true; file: string; items: number } | { ok: false; problems: string[] } {
  const problems = checkBrief(data);
  if (problems.length) return { ok: false, problems };
  const brief = { ...(data as { date: string; fill?: boolean; items?: unknown[] }), generatedAt: new Date(now()).toISOString() };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, brief.fill === true ? `${brief.date}.week.json` : `${brief.date}.json`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(brief, null, 1));
  fs.renameSync(tmp, file);
  return { ok: true, file, items: brief.items?.length ?? 0 };
}

/* ---------- A run in progress ----------
 * "Run today's brief" starts a hidden chat. The skill reports each step with
 * `bb daily-brief step ...`, which lands in <BRIEF_DIR>/progress.json, and brief_progress hands
 * that to the page. When the run is done the chat is deleted, so the only thing left is the
 * brief. A run that fails keeps its chat until the user dismisses it.
 */
const PROGRESS_FILE = "progress.json";
const RUN_LIMIT_MS = 45 * 60_000;
/** A chat is given this long to start working before "idle" is read as "stopped". */
const SETTLE_MS = 90_000;
/** After the skill reports it is finished, the chat gets this long to end its turn before it is deleted. */
const DELETE_AFTER_MS = 20_000;

/**
 * The steps of a run, in order. The skill reports them by id. Each source step is a kind of
 * source, not a product: the user's agent reads whichever mail, chat or task tool they have.
 */
export const STEPS = [
  ["window", "Setting the window"],
  ["email", "Email"],
  ["calendar", "Calendar"],
  ["meetings", "Meeting notes"],
  ["chat", "Chat"],
  ["community", "Community"],
  ["tasks", "Tasks"],
  ["sort", "Sorting what needs you"],
  ["write", "Writing the brief"],
] as const;
const STEP_IDS: readonly string[] = STEPS.map(([id]) => id);
/** Older names for two steps, still understood. */
const STEP_ALIASES: Record<string, string> = { whatsapp: "chat", skool: "community" };

const stepSchema = z.object({ id: z.string(), label: z.string(), state: z.enum(["waiting", "working", "done", "failed"]), note: z.string().nullable().default(null) });
const progressFileSchema = z.object({ startedAt: z.string(), state: z.enum(["running", "done", "failed"]), note: z.string().nullable().default(null), steps: z.array(stepSchema) });
type ProgressFile = z.infer<typeof progressFileSchema>;

export const briefProgressSchema = z.object({
  phase: z.enum(["idle", "running", "done", "failed"]),
  threadId: z.string().nullable(),
  percent: z.number().int().min(0).max(100),
  steps: z.array(stepSchema),
  note: z.string().nullable(),
});
export type BriefProgress = z.infer<typeof briefProgressSchema>;

export function readProgress(dir: string): ProgressFile | null {
  try {
    const parsed = progressFileSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, PROGRESS_FILE), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A step under way counts as half done, so the figure moves as soon as work starts. */
export function percentOf(steps: ProgressFile["steps"]): number {
  if (steps.length === 0) return 0;
  const score = steps.reduce((n, s) => n + (s.state === "done" || s.state === "failed" ? 1 : s.state === "working" ? 0.5 : 0), 0);
  return Math.round((score / steps.length) * 100);
}

export const PROGRESS_COMMANDS = ["start", "step", "fail", "finish", "abort"] as const;
export type ProgressCommand = (typeof PROGRESS_COMMANDS)[number];

/**
 * One progress report from the skill. Returns the line the chat sees, such as
 * "running: 3 of 9 steps"; ok is false when the report was not understood, so the chat can fix it.
 */
export function reportProgress(dir: string, cmd: ProgressCommand, rest: string[], now: () => number = Date.now): { ok: boolean; line: string } {
  const stamp = () => new Date(now()).toISOString();
  const fresh = (): ProgressFile => ({ startedAt: stamp(), state: "running", note: null, steps: STEPS.map(([id, label]) => ({ id, label, state: "waiting" as const, note: null })) });
  /** Exactly one step is shown as working: the first one still waiting. */
  const advance = (data: ProgressFile) => {
    for (const s of data.steps) if (s.state === "working") s.state = "waiting";
    const next = data.steps.find((s) => s.state === "waiting");
    if (next) next.state = "working";
  };
  const current = () => {
    const file = readProgress(dir);
    return file && file.state === "running" ? file : fresh();
  };

  let data: ProgressFile;
  if (cmd === "start") {
    data = fresh();
    advance(data);
  } else if (cmd === "step" || cmd === "fail") {
    const id = STEP_ALIASES[rest[0] ?? ""] ?? rest[0];
    if (!id || !STEP_IDS.includes(id)) return { ok: false, line: `unknown step; use one of: ${STEP_IDS.join(" ")}` };
    const note = rest.slice(1).join(" ").trim().slice(0, 80);
    if (cmd === "fail" && !note) return { ok: false, line: "fail needs a note saying why" };
    data = current();
    for (const s of data.steps) {
      if (s.id !== id) continue;
      s.state = cmd === "step" ? "done" : "failed";
      s.note = note || null;
    }
    advance(data);
  } else if (cmd === "finish") {
    data = current();
    for (const s of data.steps) if (s.state === "waiting" || s.state === "working") s.state = "done";
    data.state = "done";
  } else {
    data = current();
    data.state = "failed";
    data.note = rest.join(" ").trim().slice(0, 200) || "The brief could not finish.";
  }

  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PROGRESS_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1));
  fs.renameSync(`${file}.tmp`, file);
  const done = data.steps.filter((s) => s.state === "done" || s.state === "failed").length;
  return { ok: true, line: `${data.state}: ${done} of ${data.steps.length} steps` };
}

/** When a brief or a week fill was last written, in ms; 0 with none. A run that wrote either one finished its work. */
function latestWrittenAt(dir: string): number {
  try {
    return Math.max(0, ...fs.readdirSync(dir).filter((f) => DAY_FILE.test(f) || WEEK_FILE.test(f)).map((f) => fs.statSync(path.join(dir, f)).mtimeMs));
  } catch {
    return 0;
  }
}

type Threads = {
  get(input: { threadId: string }): Promise<{ status?: string | null }>;
  delete(input: { threadId: string; childThreadsConfirmed: true }): Promise<unknown>;
};

type Task = { id: string; key: string; status: TodoStatus; threads: Array<{ threadId: string; live: string }>; updatedAt?: string };

/** Each brief item with the to-do item it is linked to. */
export function withTasks(brief: BriefFile, links: Record<string, string>, tasks: Task[], live: Record<string, Evidence> = {}, moved: Record<string, string> = {}, done: Record<string, DoneEntry> = {}): BriefView {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  return {
    ...brief,
    items: brief.items.map((it) => {
      const key = links[it.id];
      const t = key ? byKey.get(key) : undefined;
      return {
        ...it,
        evidence: it.evidence ?? live[it.id] ?? null,
        moved: it.id in moved,
        closed: done[it.id] ?? null,
        task: t ? { id: t.id, key: t.key, status: t.status, threads: t.threads.map((x) => ({ threadId: x.threadId, live: x.live })) } : null,
        // A linked item missing from a non-empty list was deleted, or done more than two weeks ago.
        gone: !!key && !t && tasks.length > 0,
      };
    }),
  };
}

type Kv = { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> };
export type Todo = {
  list(): Promise<Task[]>;
  /** Move a to-do item. Absent in a read-only set-up: then proof is shown but nothing moves. */
  status?(taskId: string, status: TodoStatus): Promise<unknown>;
  add(input: { titles: string[]; bbProjectId: string; bbProjectName: string; folderId: string | null; threadId: string | null }): Promise<string[]>;
};

/** Reads one ClickUp task's state; injected so the engine never touches the network itself. */
export type Probe = { clickupTask(id: string): Promise<{ name: string; status: string; statusType: string }> };

/** What follows a Done in ClickUp; injected, so the engine decides when and the server does the work. */
export type Closer = {
  /** False when ClickUp is not connected, or closing on Done is switched off; offNote then says which. */
  connected(): boolean;
  offNote?(): string;
  /** Closes a task, or leaves recordNote on a CRM record and does not move it. */
  close(taskId: string, note: string, recordNote: string): Promise<{ state: "closed" | "already" | "noted"; prev: string | null; name: string }>;
  reopen(taskId: string, prev: string, note: string): Promise<void>;
  note(taskId: string, text: string): Promise<void>;
  /** Start a hidden agent that looks for the item's ClickUp task and answers through answer(). Returns its chat id. */
  find(item: { id: string; title: string; why: string; who: string | null; when: string | null }, projectId: string): Promise<string>;
  /** Remove a finder's chat. */
  drop(chatId: string): void;
};
/** An agent that has not answered in this long is taken to have found nothing. */
const FIND_LIMIT_MS = 15 * 60_000;
const dayWords = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** What the engine is told about the user: their own name, so it is never taken for someone else in a call. */
export type EngineOptions = { me?: () => string };

export function createDailyBrief(bb: { storage: { kv: Kv } }, todo: Todo, dir: string = BRIEF_DIR, threads: Threads | null = null, now: () => number = Date.now, probe: Probe | null = null, closer: Closer | null = null, opts: EngineOptions = {}) {
  const me = () => opts.me?.() ?? "";
  const KEY = "daily-brief:v1:tasks";
  const RUN = "daily-brief:v1:run";
  const runSchema = z.object({ threadId: z.string(), at: z.number() });
  const getRun = async () => runSchema.nullable().catch(null).parse((await bb.storage.kv.get(RUN)) ?? null);
  const idle: BriefProgress = { phase: "idle", threadId: null, percent: 0, steps: [], note: null };

  /**
   * True only while a run is really going, so a second press cannot start a second sweep.
   * A run that failed, timed out, or finished unseen is not running: the next press may start again.
   */
  const running = async () => (await getRun()) !== null && (await progress()).phase === "running";

  async function runStart(threadId: string) {
    // The last run's progress must not show as this one's.
    fs.rmSync(path.join(dir, PROGRESS_FILE), { force: true });
    await bb.storage.kv.set(RUN, { threadId, at: now() });
  }

  /** Forget the run; with deleteChat, remove its chat too. Only ever the chat this plugin started for the run. */
  async function runClear(deleteChat: boolean) {
    const run = await getRun();
    await bb.storage.kv.set(RUN, null);
    if (run && deleteChat) await threads?.delete({ threadId: run.threadId, childThreadsConfirmed: true }).catch(() => undefined);
  }

  async function progress(): Promise<BriefProgress> {
    const run = await getRun();
    if (!run) return idle;
    const file = readProgress(dir);
    // Two minutes of slack: the file is written a moment after the run is recorded, by the same machine's clock.
    const mine = file && new Date(file.startedAt).getTime() >= run.at - 120_000 ? file : null;
    const view = { threadId: run.threadId, steps: mine?.steps ?? [], percent: mine ? percentOf(mine.steps) : 0 };
    const age = now() - run.at;

    let phase: BriefProgress["phase"] = "running";
    let note = mine?.note ?? null;
    if (mine?.state === "done") phase = "done";
    else if (mine?.state === "failed") phase = "failed";
    else if (age > RUN_LIMIT_MS) {
      phase = "failed";
      note = "The brief ran for 45 minutes without finishing.";
    } else if (age > SETTLE_MS && threads) {
      // The skill did not report an end. Ask the chat itself.
      const status = await threads.get({ threadId: run.threadId }).then((t) => t.status ?? "unknown", () => "gone");
      if (status === "gone") {
        phase = "failed";
        note = "The brief's chat no longer exists.";
      } else if (status === "idle" || /fail|error/i.test(status)) {
        const wrote = latestWrittenAt(dir) >= run.at;
        phase = wrote ? "done" : "failed";
        if (!wrote) note = "The brief stopped before it finished.";
      }
    }

    if (phase === "done") {
      await bb.storage.kv.set(RUN, null);
      const id = run.threadId;
      setTimeout(() => void threads?.delete({ threadId: id, childThreadsConfirmed: true }).catch(() => undefined), DELETE_AFTER_MS).unref?.();
      return { ...view, phase, percent: 100, note: null };
    }
    return { ...view, phase, note };
  }

  const linksSchema = z.record(z.string(), z.string());
  /** Proof found between briefs (a ClickUp task that closed), by item id. */
  const LIVE = "daily-brief:v1:evidence";
  /** Items a scan has already moved to Check, by item id. Each is moved once: if the user drags it back, it stays. */
  const MOVED = "daily-brief:v1:moved";
  const liveSchema = z.record(z.string(), evidenceSchema);
  const getLinks = async () => linksSchema.catch({}).parse(await bb.storage.kv.get(KEY));
  const getLive = async () => liveSchema.catch({}).parse(await bb.storage.kv.get(LIVE));
  const getMoved = async () => linksSchema.catch({}).parse(await bb.storage.kv.get(MOVED));
  const flights = new Map<string, Promise<BriefToday>>();

  /** The dated log of what the user marked done, by item id. */
  const DONE = "daily-brief:v1:done";
  const getDone = async () => z.record(z.string(), doneSchema).catch({}).parse(await bb.storage.kv.get(DONE));
  /** One change to the log at a time: a read of the page and an agent's answer can arrive together. */
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const closeNote = (title: string) => `Closed from the Daily brief on ${dayWords(now())}. Item: "${title}".`;
  const closeTask = async (taskId: string, title: string): Promise<DoneEntry["clickup"]> => {
    const base = { taskId, prev: null, name: null, note: null, chat: null, since: 0 };
    if (!closer) return { ...base, state: "none" };
    try {
      const got = await closer.close(taskId, closeNote(title), `Daily brief, ${dayWords(now())}: done: "${title}". This record was not moved.`);
      return { ...base, state: got.state, prev: got.prev, name: got.name };
    } catch (e) {
      return { ...base, state: "failed", note: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    }
  };

  /**
   * Follow what the user did, wherever they did it (this page, the to-do panel, the Board, an agent
   * told to close the day). An item that became Done is logged with its time, and its ClickUp
   * task is closed: at once when the brief names the task, through a hidden agent when it does
   * not. An item that left Done is taken off the log, and a task this plugin closed is reopened.
   */
  const follow = (brief: BriefFile, links: Record<string, string>, tasks: Task[], chatProjectId: string | null) =>
    inTurn(async () => {
      if (!closer) return;
      const byKey = new Map(tasks.map((t) => [t.key, t]));
      const log = await getDone();
      let changed = false;
      for (const it of brief.items) {
        const task = links[it.id] ? byKey.get(links[it.id]) : undefined;
        if (!task) continue;
        const entry = log[it.id];
        if (task.status === "done" && !entry) {
          const ref = it.refs.find((r) => r.kind === "clickup");
          const none = { taskId: null, prev: null, name: null, note: null, chat: null, since: 0 };
          let clickup: DoneEntry["clickup"];
          if (!closer.connected()) clickup = { ...none, state: "none", note: closer.offNote?.() ?? "ClickUp is not connected on this Mac." };
          else if (ref) clickup = await closeTask(ref.id, it.title);
          else if (chatProjectId) {
            try {
              clickup = { ...none, state: "pending", chat: await closer.find({ id: it.id, title: it.title, why: it.why, who: it.who, when: it.when }, chatProjectId), since: now() };
            } catch (e) {
              clickup = { ...none, state: "failed", note: `The agent could not start: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` };
            }
          } else continue; // No project to start an agent in on this read: the next read from the page has one.
          log[it.id] = { at: task.updatedAt && !Number.isNaN(new Date(task.updatedAt).getTime()) ? new Date(task.updatedAt).toISOString() : new Date(now()).toISOString(), title: it.title, clickup };
          changed = true;
        } else if (task.status !== "done" && entry) {
          // Undone. A task this plugin closed goes back to the status it had; one that was already closed is not touched.
          if (entry.clickup.state === "closed" && entry.clickup.taskId && entry.clickup.prev) {
            await closer.reopen(entry.clickup.taskId, entry.clickup.prev, `Reopened: the item was put back in the Daily brief on ${dayWords(now())}.`).catch(() => undefined);
          }
          if (entry.clickup.state === "noted" && entry.clickup.taskId) {
            await closer.note(entry.clickup.taskId, `Daily brief, ${dayWords(now())}: put back to open: "${entry.title}".`).catch(() => undefined);
          }
          if (entry.clickup.chat) closer.drop(entry.clickup.chat);
          delete log[it.id];
          changed = true;
        } else if (entry?.clickup.state === "pending" && now() - entry.clickup.since > FIND_LIMIT_MS) {
          if (entry.clickup.chat) closer.drop(entry.clickup.chat);
          entry.clickup = { ...entry.clickup, state: "none", note: "The agent gave no answer.", chat: null };
          changed = true;
        }
      }
      if (changed) await bb.storage.kv.set(DONE, log);
    });

  /**
   * The finder agent's answer, through `bb daily-brief close-task` or `no-task`. Only an item
   * that is waiting for an answer can be answered, only once, and only by the chat that was
   * started to find its task (callerThreadId is the chat the command came from), so no other
   * chat can use the command to close a task, even while the item waits.
   */
  const answer = (itemId: string, taskId: string | null, reason: string | null, callerThreadId: string | null) =>
    inTurn(async (): Promise<{ ok: boolean; line: string }> => {
      const log = await getDone();
      const entry = log[itemId];
      if (!entry) return { ok: false, line: `No done item with id ${itemId} is on the log.` };
      if (entry.clickup.state !== "pending") return { ok: false, line: `That item is already settled (${entry.clickup.state}); nothing was changed.` };
      const chat = entry.clickup.chat;
      if (!chat || !callerThreadId || callerThreadId !== chat)
        return { ok: false, line: `Only the hidden chat that was started to find this item's ClickUp task can answer for it, and this command ${callerThreadId ? `came from another chat (${callerThreadId})` : "did not come from a bb chat"}. Nothing was changed.` };
      entry.clickup = taskId ? await closeTask(taskId, entry.title) : { taskId: null, prev: null, name: null, chat: null, since: 0, state: "none", note: (reason ?? "").slice(0, 200) || "No matching task." };
      await bb.storage.kv.set(DONE, log);
      if (chat && closer) setTimeout(() => closer.drop(chat), DELETE_AFTER_MS).unref?.();
      const c = entry.clickup;
      return { ok: c.state !== "failed", line: c.state === "closed" ? `Closed in ClickUp: ${c.name}` : c.state === "noted" ? `Noted on the ClickUp record, which keeps its stage: ${c.name}` : c.state === "already" ? `ClickUp already showed it closed: ${c.name}` : c.state === "failed" ? `ClickUp could not be changed: ${c.note}` : "Recorded: no task closed." };
    });

  /** The log, newest first. */
  const doneLog = async () => Object.entries(await getDone()).map(([id, e]) => ({ id, ...e })).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 400);

  async function load(project: { id: string; name: string } | null, day: string | null, chatProjectId: string | null = null): Promise<BriefToday> {
    const newest = readLatest(dir);
    const got = day && day !== newest.brief?.date ? readDay(dir, day) : newest;
    if (!got.brief) return { brief: null, error: got.error, latest: true };
    const latest = got.brief.date === newest.brief?.date;
    const links = await getLinks();
    const fresh = latest ? got.brief.items.filter((it) => !links[it.id]) : [];
    let error: string | null = null;
    if (project && fresh.length) {
      try {
        const keys = await todo.add({ titles: fresh.map((it) => it.title), bbProjectId: project.id, bbProjectName: project.name, folderId: null, threadId: null });
        fresh.forEach((it, n) => {
          const key = keys[n];
          if (key) links[it.id] = key;
        });
        await bb.storage.kv.set(KEY, links);
      } catch (e) {
        error = `The brief's items could not be added to the to-do list: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    let tasks: Task[] = [];
    try {
      tasks = await todo.list();
    } catch (e) {
      error ??= `The to-do list could not be read: ${e instanceof Error ? e.message : String(e)}`;
    }
    const shown = deriveRefs(got.brief, me());
    // Only a read from the page (it names a project) follows a Done: the header's count does not.
    if (project && tasks.length) await follow(shown, links, tasks, chatProjectId).catch(() => undefined);
    return { brief: withTasks(shown, links, tasks, await getLive(), await getMoved(), await getDone()), error, latest };
  }

  /** One read at a time per day, so two windows opening the page together cannot add the same items twice. */
  const today = (project: { id: string; name: string } | null, day: string | null = null, chatProjectId: string | null = null): Promise<BriefToday> => {
    // A read that may make to-do items or start agents never shares a flight with one that may not.
    const key = `${day ?? ""}|${project ? "page" : "count"}`;
    let flight = flights.get(key);
    if (!flight) {
      flight = load(project, day, chatProjectId).finally(() => flights.delete(key));
      flights.set(key, flight);
    }
    return flight;
  };

  /** Every brief that covers part of the range, with live item state, and the days that have a brief. Makes no to-do items. */
  async function range(from: string, to: string): Promise<BriefRange> {
    const links = await getLinks();
    let tasks: Task[] = [];
    try {
      tasks = await todo.list();
    } catch {
      /* the briefs still show, without live state */
    }
    const live = await getLive();
    const moved = await getMoved();
    const done = await getDone();
    return { briefs: readRange(dir, from, to).map((b) => withTasks(deriveRefs(b, me()), links, tasks, live, moved, done)), days: briefDays(dir).slice(-180), done: await doneLog() };
  }

  /**
   * Look for proof that open items are settled, and move each such item to Check, once.
   * Proof comes from two places: the brief itself (the skill found the reply was sent) and a
   * live look at ClickUp for items linked to a task. Nothing is ever moved to Done here, and an
   * item the user has already picked up or moved back is left alone.
   */
  let scanning: Promise<{ moved: Array<{ id: string; title: string; text: string }> }> | null = null;
  async function scanOnce() {
    const got = readLatest(dir);
    const out: Array<{ id: string; title: string; text: string }> = [];
    if (!got.brief) return { moved: out };
    const brief = deriveRefs(got.brief, me());
    const links = await getLinks();
    const byKey = new Map((await todo.list()).map((t) => [t.key, t]));
    const taskOf = (id: string) => (links[id] ? byKey.get(links[id]) : undefined);
    const live = await getLive();
    const moved = await getMoved();
    let liveChanged = false;

    if (probe) {
      for (const it of brief.items) {
        const ref = it.refs.find((r) => r.kind === "clickup");
        if (!ref || it.evidence || live[it.id] || moved[it.id] || taskOf(it.id)?.status !== "todo") continue;
        try {
          const task = await probe.clickupTask(ref.id);
          if (task.statusType === "done" || task.statusType === "closed") {
            live[it.id] = { text: `ClickUp shows it as ${task.status || "done"}: ${task.name}`, source: "ClickUp", at: new Date(now()).toISOString() };
            liveChanged = true;
          }
        } catch {
          /* ClickUp could not be reached: try again on the next scan */
        }
      }
      if (liveChanged) await bb.storage.kv.set(LIVE, live);
    }

    let movedChanged = false;
    for (const it of brief.items) {
      const proof = it.evidence ?? live[it.id];
      const task = taskOf(it.id);
      if (!proof || moved[it.id] || !task) continue;
      if (task.status === "todo" && todo.status) {
        await todo.status(task.id, "in_review");
        out.push({ id: it.id, title: it.title, text: proof.text });
      }
      // Recorded either way: an item already under way or done is never moved by this proof later.
      if (task.status !== "todo" || todo.status) {
        moved[it.id] = proof.text;
        movedChanged = true;
      }
    }
    if (movedChanged) await bb.storage.kv.set(MOVED, moved);
    return { moved: out };
  }
  const scan = () => (scanning ??= scanOnce().finally(() => { scanning = null; }));

  return { today, range, scan, answer, doneLog, progress, running, runStart, runClear };
}
