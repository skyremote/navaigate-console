// NavFit's day summary: the few lines under the rings ("A strong night. Recovery is 96 after 8h 33m of
// sleep..."). A hidden bb chat writes it from the day's numbers only, the same way server-food.ts gets a
// meal estimate (the subscription route, never an API key), and answers with `bb navfit summary-result`.
// It runs once each morning after last night's score exists, and again after a new workout arrives, at
// most three times a day. Every version of a day is kept, owner-only, in
// ~/.config/navaigate/navfit-summaries.json. It describes the user's own numbers; it is not medical advice.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";
import type { AppleHealthSnapshot } from "./health-data";
import type { ouraSnapshotSchema } from "./server-oura";
import type { foodNow } from "./server-food";
import { bandWords, createRecovery, recoveryNights, weekCount } from "./server-recovery";
import { shiftDay, strain, withNavfitMinutes, workoutMinutesByDay } from "./src/health-view";

type Oura = z.infer<typeof ouraSnapshotSchema>;

export type SummaryKind = "morning" | "workout";
/** One summary as written: when, why, the title and the lines, how long the chat took, and the workouts it knew of. */
export type SummaryVersion = {
  at: string; kind: SummaryKind; title: string; text: string; ms: number; workouts: number;
  /** When it was withdrawn (kept on disk, never shown, never counted as the day's summary). */
  withdrawn?: string;
};
/** The versions still shown: every one not withdrawn. */
export const shown = (versions: readonly SummaryVersion[] | undefined) => (versions ?? []).filter((v) => !v.withdrawn);
type Pending = { id: string; day: string; kind: SummaryKind; threadId: string | null; startedAt: number; workouts: number; numbers: string[] };
export type SummaryLog = { days: Record<string, SummaryVersion[]>; starts: Record<string, number>; pending: Pending | null };

/** At most this many chats a day, counted when they start (a failed one counts too). */
export const summaryLimit = 3;
/** A chat that has not answered after this long is given up and removed. */
export const summaryTimeoutMs = 5 * 60_000;
/** How long the hidden chat stays after its answer, before it is deleted. */
const lingerMs = 20_000;
const keepDays = 400;
const emptyLog = (): SummaryLog => ({ days: {}, starts: {}, pending: null });

// MARK: - The day's numbers

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** Only what the chat is given: the day's numbers, already written the way the app writes them. */
export type SummaryFacts = {
  day: string;
  recovery: { value: number; band: string; coverage: string } | null;
  parts: Array<{ signal: string; lastNight: string; usual: string; effect: string }>;
  /** The last 7 nights as a count of the nightly bands, and the factual lines. No weekly score. */
  week: { count: string | null; lines: string[] };
  sleep: { asleep: string | null; score: number | null };
  strainSoFar: number | null;
  steps: string | null;
  workouts: { count: number; minutes: number };
  /**
   * Today's food against the user's own goals: eaten, goal and what is left (or how far over) for kcal and each
   * macro, each goal null when they have none. Present when anything is eaten or any goal is set.
   */
  food: {
    eatenKcal: number; kcalGoal: number | null; kcalLeft: number | null; kcalOver: number | null; burnedKcal: number | null;
    proteinG: number; proteinGoalG: number | null; proteinLeftG: number | null;
    carbsG: number; carbsGoalG: number | null; carbsLeftG: number | null;
    fatG: number; fatGoalG: number | null; fatLeftG: number | null;
  } | null;
  morning: { rating: string; lastNight: string[] } | null;
  /** Today's finished NavFit sessions, one plain line each (name, sets, total weight, effort). Left out when there are none. */
  workoutsLoggedToday?: string[];
};

/** What NavFit's own workout log adds to the day (server-workouts.ts): minutes by day for Strain, and today's finished sessions as lines. */
export type NavfitDay = { minutes: ReadonlyMap<string, number>; sessions: string[] };

const tagWords: Record<string, string> = { alcohol: "alcohol", lateMeal: "late meal", ill: "ill", travel: "travel" };

export function summaryFacts(oura: Oura | null, apple: AppleHealthSnapshot, food: ReturnType<typeof foodNow> | null, today: string, navfit: NavfitDay | null = null): SummaryFacts {
  const ring = (oura?.days ?? []).find((row) => row.day === today);
  const watch = (apple?.days ?? []).find((row) => row.day === today);
  const minutes = workoutMinutesByDay(apple?.days ?? [], navfit?.minutes);
  const calc = createRecovery(recoveryNights(oura?.days ?? [], apple?.days ?? []), minutes);
  const night = calc.lastNight(today);
  const trend = calc.trend(today);
  const steps = Math.max(watch?.watchSteps ?? 0, ring?.steps ?? 0) || null;
  const sleepSeconds = ring?.sleepSeconds ?? watch?.watchSleepSeconds ?? null;
  const workoutMinutes = watch?.workoutMinutes ?? 0;
  const rating = watch?.feel;
  return {
    day: today,
    recovery: night?.display != null && night.band ? { value: night.display, band: bandWords[night.band], coverage: night.coverage } : null,
    parts: (night?.parts ?? []).map((part) => ({ signal: part.title, lastNight: part.rawText, usual: part.usualText, effect: part.phrase })),
    week: { count: weekCount(Array.from({ length: 7 }, (_, i) => calc.lastNight(shiftDay(today, -i))?.display)), lines: trend.lines },
    sleep: { asleep: sleepSeconds === null ? null : duration(sleepSeconds), score: ring?.sleep ?? null },
    strainSoFar: strain(steps, withNavfitMinutes(watch?.workoutMinutes, navfit?.minutes.get(today))),
    steps: steps === null ? null : whole.format(steps),
    workouts: { count: watch?.workoutCount ?? 0, minutes: Math.round(workoutMinutes) },
    food: foodFacts(food),
    morning: typeof rating === "number" ? { rating: `${rating} of 5, where 3 is a usual morning`, lastNight: (watch?.tags ?? []).map((tag) => tagWords[tag] ?? tag) } : null,
    ...(navfit?.sessions.length ? { workoutsLoggedToday: navfit.sessions } : {}),
  };
}

/** What is left of a goal, never below 0 (going over is said once, for kcal). */
const leftOver = (left: number | null | undefined) => (left === null || left === undefined ? null : Math.max(0, left));

/** Today's food for the facts: eaten against the goals, what is left, and how far over the kcal goal. Null with nothing eaten and no goal. */
export function foodFacts(food: ReturnType<typeof foodNow> | null): SummaryFacts["food"] {
  if (!food) return null;
  const goals = food.goals ?? { kcal: null, protein: food.proteinGoal ?? null, carbs: null, fat: null };
  const kcalGoal = food.kcalGoal ?? null;
  const anyGoal = kcalGoal !== null || goals.protein !== null || goals.carbs !== null || goals.fat !== null;
  if (food.eaten === null && !anyGoal) return null;
  const left = food.left;
  return {
    eatenKcal: Math.round(food.eaten ?? 0), kcalGoal, kcalLeft: leftOver(left?.kcal), kcalOver: left?.kcal != null && left.kcal < 0 ? -left.kcal : null, burnedKcal: food.burned,
    proteinG: Math.round(food.protein ?? 0), proteinGoalG: goals.protein, proteinLeftG: leftOver(left?.protein),
    carbsG: Math.round(food.carbs ?? 0), carbsGoalG: goals.carbs, carbsLeftG: leftOver(left?.carbs),
    fatG: Math.round(food.fat ?? 0), fatGoalG: goals.fat, fatLeftG: leftOver(left?.fat),
  };
}

/** Every number in the facts, as written, so the answer can be checked for real ones. */
export function factNumbers(facts: SummaryFacts): string[] {
  return [...new Set((JSON.stringify({ ...facts, day: undefined }).match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "")))];
}

/** What is due now: the morning summary once last night's score exists, a new one after a new workout, or nothing. */
export function summaryDue(log: SummaryLog, facts: SummaryFacts, now: number): SummaryKind | null {
  if (!facts.recovery) return null;
  if ((log.starts[facts.day] ?? 0) >= summaryLimit) return null;
  if (log.pending && now - log.pending.startedAt < summaryTimeoutMs) return null;
  const versions = shown(log.days[facts.day]);
  if (!versions.length) return "morning";
  return facts.workouts.count > versions.at(-1)!.workouts ? "workout" : null;
}

// MARK: - The chat

/** What the hidden chat is told. It answers by running one command, once. */
export function summaryPrompt(id: string, kind: SummaryKind, facts: SummaryFacts): string {
  const file = `/tmp/navfit-summary-${id}.json`;
  return [
    "You write the short summary NavFit shows under the user's rings for today. This is a background task: write one file, run one command, and stop.",
    "",
    kind === "workout" ? "A new workout has just come in, so the day has moved on since the morning." : "It is the morning: last night's score has just come in.",
    "",
    "Today's numbers (Recovery is on a 1 to 99 scale where their usual night reads 75; strain is 0 to 100 so far today; the week is a count of nights, not a score):",
    JSON.stringify(facts, null, 1),
    "",
    "Rules:",
    "- A short bold title of 2 to 6 words.",
    "- Then 3 or 4 short sentences, at most 60 words in all.",
    "- Name at least two of the real numbers above, written as they are given (for example 8h 33m, 96, 66 against a usual 73).",
    "- End with one suggestion for the day: how hard to train, or when to sleep, or what to eat more of.",
    "- Plain everyday words and British English. No medical claims or diagnoses, no emojis, no exclamation marks, no hashtags.",
    "- Use the app's words: Recovery, Sleep, Strain, Food, this week. Do not mention Oura, NavFit or any formula.",
    "- Never state a weekly score. Describe the week only by its count of nights or by the week's lines.",
    "- Never invent a number that is not above.",
    "- Do not send, post or publish anything, and do not change any file other than the one below.",
    "",
    "The register, as an example only (other numbers, do not copy it):",
    '{"title":"A steady night","text":"Recovery is 78 after 7h 10m of sleep, with your sleeping heart rate at 61 against a usual 62. Your week has been close to normal, so a normal session fits today, and a bedtime before 23:00 keeps it there."}',
    "",
    `Write this JSON to ${file}: {"title":"...","text":"..."}`,
    `Then run exactly once: bb navfit summary-result ${id} ${file}`,
    "If the command reports a problem, fix the file and run it again. Then stop.",
  ].join("\n");
}

const emoji = /\p{Extended_Pictographic}/u;
const medical = /\b(diagnos\w*|disease|medical|doctor|prescri\w*|symptom\w*|medication)\b/i;

/** Checks the chat's answer. Returns the cleaned title and text, or the reason it was refused, so the chat can fix it. */
export function checkSummary(json: unknown, numbers: readonly string[]): { title: string; text: string } | { problem: string } {
  if (!json || typeof json !== "object") return { problem: "The file must hold one JSON object with title and text." };
  const raw = json as { title?: unknown; text?: unknown };
  if (typeof raw.title !== "string" || typeof raw.text !== "string") return { problem: "title and text must both be strings." };
  const title = raw.title.replace(/\s+/g, " ").trim().replace(/[.:]+$/, "");
  const text = raw.text.replace(/\s+/g, " ").trim();
  if (title.length < 3 || title.length > 48) return { problem: "The title must be 3 to 48 characters." };
  if (text.length < 40 || text.length > 420) return { problem: "The text must be 40 to 420 characters." };
  const words = text.split(" ").length;
  if (words > 60) return { problem: `The text has ${words} words; keep it to 60 or fewer.` };
  if (emoji.test(title) || emoji.test(text)) return { problem: "No emojis." };
  if (/[!#]/.test(title + text)) return { problem: "No exclamation marks or hashtags." };
  if (medical.test(title + " " + text)) return { problem: "No medical claims: describe the user's own numbers only." };
  if (/\btrend\b\D{0,30}\d/i.test(title + " " + text)) return { problem: "Never state a weekly score: describe the week by its count of nights instead." };
  const real = new Set(numbers);
  const named = new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "")).filter((n) => real.has(n)));
  if (named.size < 2) return { problem: "Name at least two of the real numbers you were given, written as given." };
  return { title, text };
}

// MARK: - The store

export function createSummaryStore(directory = path.join(os.homedir(), ".config", "navaigate")) {
  const file = path.join(directory, "navfit-summaries.json");

  function read(): SummaryLog {
    try {
      const got = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SummaryLog>;
      return { days: got.days && typeof got.days === "object" ? got.days : {}, starts: got.starts && typeof got.starts === "object" ? got.starts : {}, pending: got.pending ?? null };
    } catch {
      return emptyLog();
    }
  }

  /** Written whole, through a temporary file, readable by the owner only. Only the last 400 days are kept. */
  function write(log: SummaryLog) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const keep = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)).slice(-keepDays));
    const next = { days: keep(log.days), starts: keep(log.starts), pending: log.pending };
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  }

  /** Runs one change on the log under a simple in-process lock, so two writes never cross. */
  let queue = Promise.resolve();
  function change<T>(work: (log: SummaryLog) => { log: SummaryLog; value: T }): Promise<T> {
    const run = queue.then(() => {
      const { log, value } = work(read());
      write(log);
      return value;
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  return { file, read, change };
}
export type SummaryStore = ReturnType<typeof createSummaryStore>;

type Chats = {
  /** Starts the hidden chat and returns its id. */
  start(id: string, prompt: string): Promise<string>;
  /** Removes a hidden chat. */
  remove(threadId: string): Promise<void>;
};

export function createSummary(store: SummaryStore, chats: Chats, clock = { now: () => Date.now(), later: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown }) {
  const removeLater = (threadId: string) => clock.later(() => void chats.remove(threadId).catch(() => {}), lingerMs);

  /**
   * Starts a summary when one is due (or when `force` asks, still within the day's limit). The pending
   * record and the start count are saved before the chat starts, so two checks never start two chats.
   */
  async function check(facts: SummaryFacts, force = false): Promise<{ started: SummaryKind | null; reason?: string }> {
    const now = clock.now();
    const claimed = await store.change((log) => {
      // A chat that never answered is given up: it still counts towards the day's three.
      let stale: string | null = null;
      if (log.pending && now - log.pending.startedAt >= summaryTimeoutMs) {
        stale = log.pending.threadId;
        log = { ...log, pending: null };
      }
      let kind = summaryDue(log, facts, now);
      if (!kind && force && facts.recovery && !log.pending && (log.starts[facts.day] ?? 0) < summaryLimit) kind = shown(log.days[facts.day]).length ? "workout" : "morning";
      if (!kind) return { log, value: { stale, pending: null as Pending | null } };
      const pending: Pending = {
        id: `${facts.day.replace(/-/g, "")}-${now.toString(36)}`, day: facts.day, kind, threadId: null, startedAt: now,
        workouts: facts.workouts.count, numbers: factNumbers(facts),
      };
      return { log: { ...log, pending, starts: { ...log.starts, [facts.day]: (log.starts[facts.day] ?? 0) + 1 } }, value: { stale, pending } };
    });
    if (claimed.stale) void chats.remove(claimed.stale).catch(() => {});
    const pending = claimed.pending;
    if (!pending) {
      const log = store.read();
      const reason = !facts.recovery ? "No score for last night yet."
        : (log.starts[facts.day] ?? 0) >= summaryLimit ? "Three summaries already today."
        : log.pending ? "A summary is already being written." : "Nothing new since the last summary.";
      return { started: null, reason };
    }
    try {
      const threadId = await chats.start(pending.id, summaryPrompt(pending.id, pending.kind, facts));
      await store.change((log) => ({ log: log.pending?.id === pending.id ? { ...log, pending: { ...log.pending, threadId } } : log, value: null }));
      return { started: pending.kind };
    } catch (cause) {
      await store.change((log) => ({ log: log.pending?.id === pending.id ? { ...log, pending: null } : log, value: null }));
      return { started: null, reason: `The chat could not start: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 300) };
    }
  }

  /** The chat's answer. Only the chat that was started for this summary may answer. */
  async function result(id: string, json: unknown, fromThread?: string): Promise<SummaryVersion> {
    const pending = store.read().pending;
    if (!pending || pending.id !== id) throw new Error(`No summary ${id} is being written.`);
    if (fromThread && pending.threadId && pending.threadId !== fromThread) throw new Error("Only the chat writing this summary can answer for it.");
    const checked = checkSummary(json, pending.numbers);
    if ("problem" in checked) throw new Error(checked.problem);
    const saved = await store.change((log) => {
      if (log.pending?.id !== id) throw new Error(`No summary ${id} is being written.`);
      const version: SummaryVersion = {
        at: new Date(clock.now()).toISOString(), kind: pending.kind, title: checked.title, text: checked.text,
        ms: clock.now() - pending.startedAt, workouts: pending.workouts,
      };
      return { log: { ...log, pending: null, days: { ...log.days, [pending.day]: [...(log.days[pending.day] ?? []), version] } }, value: version };
    });
    if (pending.threadId) removeLater(pending.threadId);
    return saved;
  }

  /** Every shown version of a day, oldest first (withdrawn ones stay on disk only). */
  const day = (on: string) => shown(store.read().days[on]);
  /** The days that have a summary, each with its shown versions, for the feeds. */
  const all = () => Object.fromEntries(Object.entries(store.read().days).map(([key, versions]) => [key, shown(versions)]).filter(([, versions]) => versions.length));

  /** Withdraws every shown version of a day (kept on disk, marked), then starts a new one within the day's three. */
  async function redo(facts: SummaryFacts) {
    const at = new Date(clock.now()).toISOString();
    const count = await store.change((log) => {
      const versions = log.days[facts.day] ?? [];
      const live = shown(versions).length;
      return { log: { ...log, days: { ...log.days, [facts.day]: versions.map((v) => (v.withdrawn ? v : { ...v, withdrawn: at })) } }, value: live };
    });
    return { withdrawn: count, ...(await check(facts, true)) };
  }

  return { check, result, day, all, redo };
}
export type Summary = ReturnType<typeof createSummary>;

/** A version as the feeds send it: h the title, x the text, a when, k "w" after a workout (left out for the morning). */
export type SummaryOut = { h: string; x: string; a: string; k?: "w" };
export const summaryOut = (version: SummaryVersion): SummaryOut =>
  ({ h: version.title, x: version.text, a: version.at, ...(version.kind === "workout" ? { k: "w" as const } : {}) });

/** The last week for health/days: the latest version of each day, and today's earlier ones too. */
export function summariesForFeed(days: Record<string, SummaryVersion[]>, today: string): Record<string, SummaryOut[]> {
  const out: Record<string, SummaryOut[]> = {};
  for (let i = 0; i < 7; i++) {
    const key = shiftDay(today, -i);
    const versions = shown(days[key]);
    if (!versions.length) continue;
    out[key] = (i === 0 ? versions : versions.slice(-1)).map(summaryOut);
  }
  return out;
}

export const summaryUsage = [
  "bb navfit summary [yyyy-mm-dd]",
  "bb navfit summary now",
  "bb navfit summary redo",
  "bb navfit summary-result <summary id> <path to a JSON file in /tmp>",
];

/** Runs `bb navfit summary …` and `bb navfit summary-result …`. Null for any other command. */
export async function runSummary(argv: string[], summary: Summary, facts: () => Promise<SummaryFacts>, context: { threadId?: string; readFile?: (file: string) => string } = {}): Promise<{ exitCode: number; stdout?: string; stderr?: string } | null> {
  const fail = (message: string) => ({ exitCode: 1, stderr: message + "\n" });
  const [command, sub, file] = argv;
  try {
    if (command === "summary-result") {
      if (!sub || !file) return fail("Usage: " + summaryUsage[3]);
      const real = path.resolve(file);
      if (!/^\/(private\/)?tmp\//.test(real)) return fail("The result file must be in /tmp.");
      let json: unknown;
      try { json = JSON.parse((context.readFile ?? ((f) => fs.readFileSync(f, "utf8")))(real)); } catch { return fail("The result file is missing or not valid JSON."); }
      const version = await summary.result(sub, json, context.threadId);
      return { exitCode: 0, stdout: `Saved the summary "${version.title}".\n` };
    }
    if (command === "summary") {
      if (sub === "redo") {
        const got = await summary.redo(await facts());
        return got.started ? { exitCode: 0, stdout: `Withdrew ${got.withdrawn} and started a new ${got.started} summary.\n` } : fail(`Withdrew ${got.withdrawn}; ${got.reason ?? "nothing started."}`);
      }
      if (sub === "now") {
        const got = await summary.check(await facts(), true);
        return got.started ? { exitCode: 0, stdout: `Started the ${got.started} summary. It arrives in about a minute: run \`bb navfit summary\` to see it.\n` } : fail(got.reason ?? "Nothing started.");
      }
      const on = sub ?? (await facts()).day;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return fail("The day must look like 2026-11-29.");
      const versions = summary.day(on);
      return { exitCode: 0, stdout: versions.length ? versions.map((v) => `${v.at} (${v.kind}, ${Math.round(v.ms / 1000)} s)\n${v.title}\n${v.text}`).join("\n\n") + "\n" : `No summary for ${on}.\n` };
    }
    return null;
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause));
  }
}
