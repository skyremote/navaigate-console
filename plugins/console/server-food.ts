// NavFit's food log: what the user ate, worked out item by item by a hidden bb chat, kept on this Mac
// beside their health data. The phone talks to it through /health/food with its token; any bb chat
// can use `bb navfit food …`. Nothing here gives advice or judges a meal.
// From outside: <bb address>/api/v1/plugins/navaigate-skin/http/health/food
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AppleHealthSnapshot } from "./health-data";
import { hasPhoneToken } from "./server-health-ingest";
import { foodRing, kcalFromMacros, kcalGoalOf, type FoodGoals } from "./src/food-goals";
import { dayKeys } from "./src/health-view";

export { atGoalHigh, atGoalLow, foodRing, kcalFromMacros, kcalGoalOf, type FoodGoals, type RingState } from "./src/food-goals";

export const foodPath = "/health/food";
export const foodKeepDays = 400;
export const foodBodyLimit = 3 * 1024 * 1024;
export const foodPhotoLimit = 2 * 1024 * 1024;
/** A meal still being worked out after this long is marked failed. */
export const foodEstimateTimeoutMs = 5 * 60_000;
/** How long the hidden chat stays after its answer, before it is deleted. */
export const foodChatLingerMs = 20_000;

const meals = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Meal = (typeof meals)[number];

const grams = z.number().finite().min(0).max(5000);
const energy = z.number().finite().min(0).max(10_000);
const macro = z.number().finite().min(0).max(1000);
export const foodItem = z.object({
  name: z.string().trim().min(1).max(120),
  grams,
  kcal: energy,
  protein: macro,
  carbs: macro,
  fat: macro,
}).strict();
export type FoodItem = z.infer<typeof foodItem>;

/** What the estimating chat must write. Anything else is refused. */
export const foodResult = z.object({
  items: z.array(foodItem).min(1).max(40),
  confidence: z.enum(["low", "medium", "high"]),
  note: z.string().trim().min(1).max(300),
  meal: z.enum(meals).optional(),
}).strict();
export type FoodResult = z.infer<typeof foodResult>;

export type Totals = { kcal: number; protein: number; carbs: number; fat: number };
export type FoodEntry = {
  id: string;
  /** The local day it was eaten on, "yyyy-mm-dd". */
  day: string;
  /** When it was eaten, as an ISO time. */
  time: string;
  meal: Meal;
  /** The words the user gave. */
  text: string;
  /** The photo's file name in the photo folder, if one was sent. */
  photo: string | null;
  state: "working" | "ready" | "failed";
  items: FoodItem[];
  totals: Totals;
  confidence: "low" | "medium" | "high" | null;
  /** One line on what was assumed (portion sizes, cooking fat). */
  note: string | null;
  /** Why it failed, when it did. */
  reason: string | null;
  source: "phone" | "chat";
  createdAt: string;
  /** The hidden chat working it out, while it exists. */
  threadId: string | null;
};
/**
 * The user's own daily goals, each optional. proteinGoal keeps its old name so an older phone still reads
 * and writes it. kcalOffset is from before goals (the ring once filled to burned plus it): kept for the
 * older phone, no longer used for the ring. kcal, carbs and fat are left out of an old file and read as none.
 */
export type FoodSettings = { proteinGoal: number | null; kcalOffset: number; kcalGoal?: number | null; carbsGoal?: number | null; fatGoal?: number | null };
/** One goal change: the goals in force from that day on, until the next change. */
export type GoalChange = FoodGoals & { from: string };
/**
 * goalHistory is left out until the goals first change. Then it starts with the goals before the change
 * (from `goalsSince`, "every day before") and gains one row per day the goals change.
 */
export type FoodLog = { entries: FoodEntry[]; settings: FoodSettings; goalHistory?: GoalChange[] };
/** The first row of the history: the goals that held before any change was dated. */
export const goalsSince = "0000-01-01";

const emptyLog = (): FoodLog => ({ entries: [], settings: { proteinGoal: null, kcalOffset: 0 } });

// MARK: - Goals

/** A goal of 0 or less, or a missing one, is no goal. */
const goal = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

export function goalsOf(settings: FoodSettings): FoodGoals {
  return { kcal: goal(settings.kcalGoal), protein: goal(settings.proteinGoal), carbs: goal(settings.carbsGoal), fat: goal(settings.fatGoal) };
}

const sameGoals = (a: FoodGoals, b: FoodGoals) => a.kcal === b.kcal && a.protein === b.protein && a.carbs === b.carbs && a.fat === b.fat;
const onlyGoals = (row: FoodGoals): FoodGoals => ({ kcal: row.kcal, protein: row.protein, carbs: row.carbs, fat: row.fat });

/** The goals in force on a day: the last change on or before it; without any dated change, today's goals. */
export function goalsOn(log: Pick<FoodLog, "settings" | "goalHistory">, day: string): FoodGoals {
  const history = log.goalHistory ?? [];
  if (!history.length) return goalsOf(log.settings);
  let hit: GoalChange | null = null;
  for (const row of history) if (row.from <= day) hit = row;
  return onlyGoals(hit ?? history[0]!);
}

/**
 * The history after the goals became `next` on `today`. A change on the same day replaces that day's
 * row; a row that says the same as the one before it goes; and a history that is back to one row equal
 * to today's goals goes altogether, so setting a goal and putting it back on the same day leaves no trace.
 * Rows before the 400 days the log keeps are dropped, except the one still in force on the first kept day.
 */
export function nextGoalHistory(log: Pick<FoodLog, "settings" | "goalHistory">, next: FoodGoals, today: string): GoalChange[] | undefined {
  const before = goalsOf(log.settings);
  let rows: GoalChange[] = log.goalHistory?.length ? [...log.goalHistory] : [{ from: goalsSince, ...before }];
  rows = rows.filter((row) => row.from < today);
  rows.push({ from: today, ...next });
  const kept: GoalChange[] = [];
  for (const row of rows) if (!kept.length || !sameGoals(kept.at(-1)!, row)) kept.push(row);
  const first = dayKeys(today, foodKeepDays)[0]!;
  const inForce = kept.filter((row) => row.from <= first).at(-1);
  const trimmed = [...(inForce ? [inForce] : []), ...kept.filter((row) => row.from > first)];
  if (trimmed.length === 1 && sameGoals(trimmed[0]!, next)) return undefined;
  return trimmed;
}

/** Settings after a change. A field left out keeps its value, so an older phone sending only proteinGoal and kcalOffset leaves the rest. */
export function mergeSettings(settings: FoodSettings, change: Partial<FoodSettings>): FoodSettings {
  const next: FoodSettings = { ...settings };
  for (const key of ["proteinGoal", "kcalGoal", "carbsGoal", "fatGoal"] as const) if (change[key] !== undefined) next[key] = goal(change[key]);
  if (change.kcalOffset !== undefined) next.kcalOffset = change.kcalOffset;
  return { proteinGoal: next.proteinGoal ?? null, kcalOffset: next.kcalOffset ?? 0, kcalGoal: next.kcalGoal ?? null, carbsGoal: next.carbsGoal ?? null, fatGoal: next.fatGoal ?? null };
}

/** What is left of each goal, from the rounded figures, so eaten plus left adds up on screen. Negative when over; null without a goal. */
export function leftOf(totals: Totals, goals: FoodGoals) {
  const left = (eaten: number, target: number | null) => (target === null ? null : Math.round(target) - Math.round(eaten));
  return { kcal: left(totals.kcal, kcalGoalOf(goals)), protein: left(totals.protein, goals.protein), carbs: left(totals.carbs, goals.carbs), fat: left(totals.fat, goals.fat) };
}

// MARK: - Pure rules

/**
 * This Mac's own time zone, read from the system, because the bb server process may run with
 * another one. A meal's day and its breakfast-or-lunch guess follow the user's clock, not the server's.
 */
export function macTimeZone(): string {
  try {
    const link = fs.readlinkSync("/etc/localtime");
    const zone = /zoneinfo\/(.+)$/.exec(link)?.[1];
    if (zone) return zone;
  } catch { /* not macOS or no link */ }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** The local day and minutes past midnight of a moment: at the phone's own offset when it sent one, otherwise in this Mac's zone. */
export function localClock(time: Date, offsetMinutes?: number, zone = macTimeZone()): { day: string; minutes: number } {
  if (offsetMinutes !== undefined) {
    const shifted = new Date(time.getTime() + offsetMinutes * 60_000);
    return { day: shifted.toISOString().slice(0, 10), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(time).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The offset an ISO time was written with ("+01:00" is 60, "Z" is 0), or undefined. */
export function offsetOf(iso: string): number | undefined {
  if (/z$/i.test(iso)) return 0;
  const match = /([+-])(\d{2}):?(\d{2})$/.exec(iso);
  return match ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : undefined;
}

/** The meal a time of day suggests: 04:00 to 10:30 breakfast, 11:30 to 15:00 lunch, 17:00 to 22:00 dinner, otherwise a snack. */
export function mealAt(time: Date, offsetMinutes?: number, zone?: string): Meal {
  const { minutes } = localClock(time, offsetMinutes, zone);
  if (minutes >= 4 * 60 && minutes < 10 * 60 + 30) return "breakfast";
  if (minutes >= 11 * 60 + 30 && minutes < 15 * 60) return "lunch";
  if (minutes >= 17 * 60 && minutes < 22 * 60) return "dinner";
  return "snack";
}

const tenth = (value: number) => Math.round(value * 10) / 10;
export function totalsOf(items: readonly FoodItem[]): Totals {
  const sum = (pick: (item: FoodItem) => number) => tenth(items.reduce((total, item) => total + pick(item), 0));
  return { kcal: Math.round(items.reduce((total, item) => total + item.kcal, 0)), protein: sum((i) => i.protein), carbs: sum((i) => i.carbs), fat: sum((i) => i.fat) };
}

/** Keeps the newest 400 days. */
export function prune(entries: readonly FoodEntry[], today: string): FoodEntry[] {
  const first = dayKeys(today, foodKeepDays)[0]!;
  return entries.filter((entry) => entry.day >= first);
}

export function newEntry(input: { text: string; meal?: Meal; at?: Date; offsetMinutes?: number; photo?: string | null; source: "phone" | "chat" }, now = new Date()): FoodEntry {
  const at = input.at ?? now;
  const clock = localClock(at, input.offsetMinutes);
  return {
    id: "food_" + randomUUID().replace(/-/g, "").slice(0, 16), day: clock.day, time: at.toISOString(),
    meal: input.meal ?? mealAt(at, input.offsetMinutes), text: input.text, photo: input.photo ?? null, state: "working", items: [],
    totals: { kcal: 0, protein: 0, carbs: 0, fat: 0 }, confidence: null, note: null, reason: null, source: input.source,
    createdAt: now.toISOString(), threadId: null,
  };
}

/** Saves the estimate on its entry. A late answer for an entry that already failed still counts. */
export function applyResult(entry: FoodEntry, result: FoodResult): FoodEntry {
  return {
    ...entry, state: "ready", items: result.items, totals: totalsOf(result.items), confidence: result.confidence,
    note: result.note, reason: null, meal: result.meal ?? entry.meal,
  };
}

/** Entries still working after five minutes become failed. Returns the log and the chats to remove. */
export function expire(log: FoodLog, now: number): { log: FoodLog; stale: string[] } {
  const stale: string[] = [];
  const entries = log.entries.map((entry) => {
    if (entry.state !== "working" || now - Date.parse(entry.createdAt) < foodEstimateTimeoutMs) return entry;
    if (entry.threadId) stale.push(entry.threadId);
    return { ...entry, state: "failed" as const, reason: "The estimate took longer than five minutes. Try again.", threadId: null };
  });
  return { log: { ...log, entries }, stale };
}

/** Energy burned on a day from Apple Health: active plus resting. Partial when a part is missing or the day is still going. */
export function burnedOn(apple: AppleHealthSnapshot, day: string, today: string) {
  const row = apple?.days.find((d) => d.day === day);
  const active = row?.activeEnergyKcal ?? null;
  const resting = row?.restingEnergyKcal ?? null;
  if (active === null && resting === null) return { burned: null, partial: false, active, resting };
  return { burned: Math.round((active ?? 0) + (resting ?? 0)), partial: day === today || active === null || resting === null, active, resting };
}

export type FoodDay = {
  ok: true;
  day: string;
  today: string;
  entries: Array<Omit<FoodEntry, "threadId">>;
  /** The day's totals, from the meals that are worked out. */
  totals: Totals;
  burned: number | null;
  burnedPartial: boolean;
  activeKcal: number | null;
  restingKcal: number | null;
  /** The day's kcal goal (the user's own, or worked out from their macros): what the food ring fills towards. Null without one. */
  target: number | null;
  /** The settings as they are now, with today's goals. */
  settings: FoodSettings;
  /** The goals in force on this day, as the user typed them, and the kcal goal the ring uses. */
  goals: FoodGoals;
  kcalGoal: number | null;
  /** The macros' kcal when all three are set, to show beside the user's own kcal goal. */
  macroKcal: number | null;
  /** What is left of each goal (negative when over), from the rounded figures. Null without that goal. */
  left: FoodGoals;
  ring: ReturnType<typeof foodRing>;
  /**
   * The 14 days that end on `day`, oldest first. goal is the kcal goal in force that day and
   * pg, cg and fg the macro goals, each null without one; carbs and fat are left out of an older Mac.
   */
  history: Array<{ d: string; eaten: number | null; burned: number | null; protein: number | null; carbs: number | null; fat: number | null; goal: number | null; pg: number | null; cg: number | null; fg: number | null }>;
};

export function foodDay(log: FoodLog, apple: AppleHealthSnapshot, day: string, today: string): FoodDay {
  const ready = (on: string) => log.entries.filter((entry) => entry.day === on && entry.state === "ready");
  const entries = log.entries.filter((entry) => entry.day === day).sort((a, b) => a.time.localeCompare(b.time))
    .map(({ threadId: _thread, ...rest }) => rest);
  const totals = totalsOf(ready(day).flatMap((entry) => entry.items));
  const energy = burnedOn(apple, day, today);
  const history = dayKeys(day, 14).map((d) => {
    const eaten = ready(d);
    const sum = totalsOf(eaten.flatMap((entry) => entry.items));
    const goals = goalsOn(log, d);
    const any = eaten.length > 0;
    return {
      d, eaten: any ? sum.kcal : null, burned: burnedOn(apple, d, today).burned, protein: any ? sum.protein : null, carbs: any ? sum.carbs : null, fat: any ? sum.fat : null,
      goal: kcalGoalOf(goals), pg: goals.protein, cg: goals.carbs, fg: goals.fat,
    };
  });
  const goals = goalsOn(log, day);
  const kcalGoal = kcalGoalOf(goals);
  const any = entries.some((entry) => entry.state === "ready");
  return {
    ok: true, day, today, entries, totals, burned: energy.burned, burnedPartial: energy.partial,
    activeKcal: energy.active, restingKcal: energy.resting,
    target: kcalGoal,
    settings: mergeSettings(log.settings, {}), goals, kcalGoal, macroKcal: kcalFromMacros(goals), left: leftOf(totals, goals),
    ring: foodRing(any ? totals.kcal : null, kcalGoal), history,
  };
}

/** The food part of the widget's feed: today's kcal and macros against today's goals, and the burned energy as information. */
export function foodNow(log: FoodLog, apple: AppleHealthSnapshot, today: string) {
  const day = foodDay(log, apple, today, today);
  const any = day.entries.some((entry) => entry.state === "ready");
  return {
    eaten: any ? day.totals.kcal : null, burned: day.burned, burnedPartial: day.burnedPartial,
    protein: any ? day.totals.protein : null, proteinGoal: day.goals.protein,
    carbs: any ? day.totals.carbs : null, fat: any ? day.totals.fat : null,
    goals: day.goals, kcalGoal: day.kcalGoal, left: day.left, ring: day.ring,
  };
}

// MARK: - Requests

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const foodRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), text: z.string().trim().max(1000).default(""), meal: z.enum(meals).optional(), at: z.iso.datetime({ offset: true }).optional(), photo: z.string().max(4 * 1024 * 1024).optional() }).strict(),
  z.object({ op: z.literal("edit"), id: z.string().min(1).max(64), items: z.array(foodItem).min(1).max(40).optional(), meal: z.enum(meals).optional() }).strict(),
  z.object({ op: z.literal("delete"), id: z.string().min(1).max(64) }).strict(),
  // Every field may be left out, and a field left out keeps its value: an older phone sends only proteinGoal and kcalOffset.
  z.object({
    op: z.literal("settings"),
    proteinGoal: z.number().finite().min(0).max(1000).nullable().optional(),
    kcalOffset: z.number().finite().min(-5000).max(5000).optional(),
    kcalGoal: z.number().finite().min(0).max(10_000).nullable().optional(),
    carbsGoal: z.number().finite().min(0).max(2000).nullable().optional(),
    fatGoal: z.number().finite().min(0).max(1000).nullable().optional(),
  }).strict(),
]);
export type FoodRequest = z.infer<typeof foodRequest>;

/** A JPEG starts with FF D8 FF. Returns the bytes, or a reason it was refused. */
export function readPhoto(base64: string): Buffer | string {
  const clean = base64.replace(/^data:image\/jpeg;base64,/, "");
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) return "The photo is not valid base64.";
  const bytes = Buffer.from(clean, "base64");
  if (bytes.length > foodPhotoLimit) return "The photo is larger than 2 MB.";
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return "The photo must be a JPEG.";
  return bytes;
}

// MARK: - The store on disk

export function createFoodStore(directory = path.join(os.homedir(), ".config", "navaigate")) {
  const file = path.join(directory, "food-log.json");
  const photos = path.join(directory, "food-photos");

  function read(): FoodLog {
    try {
      const got = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<FoodLog>;
      const history = Array.isArray(got.goalHistory) ? got.goalHistory.filter((row) => row && typeof row.from === "string") : [];
      return {
        entries: Array.isArray(got.entries) ? got.entries : [], settings: { ...emptyLog().settings, ...(got.settings ?? {}) },
        ...(history.length ? { goalHistory: history } : {}),
      };
    } catch {
      return emptyLog();
    }
  }

  /** Written whole, through a temporary file, readable by the owner only. */
  function write(log: FoodLog) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const next = { ...log, entries: prune(log.entries, localClock(new Date()).day) };
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  }

  function savePhoto(id: string, bytes: Buffer): { name: string; full: string } {
    fs.mkdirSync(photos, { recursive: true, mode: 0o700 });
    fs.chmodSync(photos, 0o700);
    const name = `${id}.jpg`;
    const full = path.join(photos, name);
    fs.writeFileSync(full, bytes, { mode: 0o600 });
    fs.chmodSync(full, 0o600);
    return { name, full };
  }

  function removePhoto(name: string | null) {
    if (!name || name.includes("/") || name.includes("..")) return;
    try { fs.rmSync(path.join(photos, name)); } catch { /* already gone */ }
  }

  /** Runs one change on the log under a simple in-process lock, so two writes never cross. */
  let queue = Promise.resolve();
  function change<T>(work: (log: FoodLog) => { log: FoodLog; value: T }): Promise<T> {
    const run = queue.then(() => {
      const { log, value } = work(read());
      write(log);
      return value;
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  return { file, photos, read, change, savePhoto, removePhoto, photoPath: (name: string) => path.join(photos, name) };
}
export type FoodStore = ReturnType<typeof createFoodStore>;

// MARK: - The estimating chat

/** What the hidden chat is told. It answers by running one command, once. */
export function estimatePrompt(entry: FoodEntry, photoPath: string | null): string {
  const resultFile = `/tmp/navfit-food-${entry.id}.json`;
  return [
    "You work out the nutrition of one meal for the user's own food log. This is a background task: do it, run one command, and stop.",
    "",
    `What they said they ate (${entry.meal}, ${entry.time}): ${entry.text ? JSON.stringify(entry.text) : "(no words, see the photo)"}`,
    photoPath ? `A photo of the meal is at ${photoPath}. Open it with your file reading tool and look at it.` : "There is no photo.",
    "",
    "Rules:",
    "- List each item separately with metric grams, kcal, protein, carbs and fat in grams for that item.",
    "- When no portion is given, use a typical portion and say in the note which portions you assumed.",
    "- Give a confidence word: low, medium or high.",
    "- No advice and no judgement of the meal. Only the figures and one plain note of what you assumed.",
    "- Do not send, post or publish anything, and do not change any file other than the one below.",
    "",
    `Write this JSON to ${resultFile} (numbers, not strings; meal is optional and only when the words name one):`,
    '{"items":[{"name":"boiled egg","grams":50,"kcal":78,"protein":6.3,"carbs":0.6,"fat":5.3}],"confidence":"medium","note":"Assumed two medium eggs.","meal":"breakfast"}',
    "",
    `Then run exactly once: bb navfit food-result ${entry.id} ${resultFile}`,
    "If the command reports a problem with the JSON, fix the file and run it again. Then stop.",
  ].join("\n");
}

type Chats = {
  /** Starts the hidden chat and returns its id. */
  start(entry: FoodEntry, prompt: string): Promise<string>;
  /** Removes a hidden chat. */
  remove(threadId: string): Promise<void>;
};

export function createFood(store: FoodStore, chats: Chats, apple: () => AppleHealthSnapshot, clock = { now: () => Date.now(), later: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown }) {
  const removeLater = (threadId: string) => clock.later(() => void chats.remove(threadId).catch(() => {}), foodChatLingerMs);

  async function add(input: { text: string; meal?: Meal; at?: Date; offsetMinutes?: number; photo?: Buffer; source: "phone" | "chat" }): Promise<FoodEntry> {
    let entry = newEntry({ text: input.text, meal: input.meal, at: input.at, offsetMinutes: input.offsetMinutes, source: input.source }, new Date(clock.now()));
    let photoPath: string | null = null;
    if (input.photo) {
      const saved = store.savePhoto(entry.id, input.photo);
      entry = { ...entry, photo: saved.name };
      photoPath = saved.full;
    }
    await store.change((log) => ({ log: { ...log, entries: [...log.entries, entry] }, value: null }));
    try {
      const threadId = await chats.start(entry, estimatePrompt(entry, photoPath));
      entry = { ...entry, threadId };
      await store.change((log) => ({ log: { ...log, entries: log.entries.map((e) => (e.id === entry.id ? { ...e, threadId } : e)) }, value: null }));
    } catch (cause) {
      const reason = `The estimate could not start: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 300);
      entry = { ...entry, state: "failed", reason };
      await store.change((log) => ({ log: { ...log, entries: log.entries.map((e) => (e.id === entry.id ? { ...e, state: "failed" as const, reason } : e)) }, value: null }));
    }
    return entry;
  }

  /** The estimating chat's answer. */
  async function result(id: string, json: unknown, fromThread?: string): Promise<FoodEntry> {
    const parsed = foodResult.safeParse(json);
    if (!parsed.success) throw new Error("The result does not match the shape: " + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "root"} ${i.message}`).join("; "));
    const saved = await store.change((log) => {
      const entry = log.entries.find((e) => e.id === id);
      if (!entry) throw new Error(`No food entry ${id}.`);
      if (fromThread && entry.threadId && entry.threadId !== fromThread) throw new Error("Only the chat working out this meal can answer for it.");
      const next = applyResult(entry, parsed.data);
      return { log: { ...log, entries: log.entries.map((e) => (e.id === id ? next : e)) }, value: next };
    });
    if (saved.threadId) removeLater(saved.threadId);
    return saved;
  }

  async function edit(id: string, change: { items?: FoodItem[]; meal?: Meal }) {
    return store.change((log) => {
      const entry = log.entries.find((e) => e.id === id);
      if (!entry) throw new Error(`No food entry ${id}.`);
      const next: FoodEntry = {
        ...entry,
        ...(change.meal ? { meal: change.meal } : {}),
        ...(change.items ? { items: change.items, totals: totalsOf(change.items), state: "ready" as const, reason: null } : {}),
      };
      return { log: { ...log, entries: log.entries.map((e) => (e.id === id ? next : e)) }, value: next };
    });
  }

  async function remove(id: string) {
    const gone = await store.change((log) => {
      const entry = log.entries.find((e) => e.id === id);
      if (!entry) throw new Error(`No food entry ${id}.`);
      return { log: { ...log, entries: log.entries.filter((e) => e.id !== id) }, value: entry };
    });
    store.removePhoto(gone.photo);
    if (gone.threadId) void chats.remove(gone.threadId).catch(() => {});
    return gone;
  }

  /** Saves a change to the goals and the offset, and dates a goal change from today on, in one write. */
  async function settings(change: Partial<FoodSettings>) {
    return store.change((log) => {
      const next = mergeSettings(log.settings, change);
      const goalHistory = nextGoalHistory(log, goalsOf(next), today());
      const { goalHistory: _old, ...rest } = log;
      return { log: { ...rest, settings: next, ...(goalHistory ? { goalHistory } : {}) }, value: next };
    });
  }

  /** Marks slow estimates as failed and removes their chats. Run every half minute. */
  async function sweep() {
    const stale = await store.change((log) => {
      const { log: next, stale } = expire(log, clock.now());
      return { log: next, value: stale };
    });
    for (const threadId of stale) await chats.remove(threadId).catch(() => {});
    return stale.length;
  }

  const today = () => localClock(new Date(clock.now())).day;
  const day = (on = today()) => foodDay(store.read(), apple(), on, today());
  const now = () => foodNow(store.read(), apple(), today());

  return { add, result, edit, remove, settings, sweep, day, now, today };
}
export type Food = ReturnType<typeof createFood>;

// MARK: - The phone's route

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const refuse = (status: number, error: string, headers?: Record<string, string>) => reply(status, { ok: false, error }, headers);

async function readBounded(request: Request, limit: number): Promise<string | null> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

const strip = (entry: FoodEntry) => {
  const { threadId: _thread, ...rest } = entry;
  return rest;
};

export function createFoodRoute(food: Food, tokenFile?: string) {
  async function handle(request: Request): Promise<Response> {
    if (!hasPhoneToken(request, tokenFile)) return refuse(401, "Missing or wrong token.", { "www-authenticate": "Bearer" });
    if (request.method === "GET") {
      const asked = new URL(request.url).searchParams.get("day");
      if (asked && !isoDay.safeParse(asked).success) return refuse(400, "day must look like 2026-11-29.");
      return reply(200, food.day(asked || undefined));
    }
    if (request.method !== "POST") return refuse(405, "Use GET or POST.");
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return refuse(415, "Send JSON.");
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > foodBodyLimit) return refuse(413, "The request is larger than 3 MB.");
    const text = await readBounded(request, foodBodyLimit);
    if (text === null) return refuse(413, "The request is larger than 3 MB.");
    let json: unknown;
    try { json = JSON.parse(text); } catch { return refuse(400, "The request is not valid JSON."); }
    const parsed = foodRequest.safeParse(json);
    if (!parsed.success) return refuse(400, "The request does not match: " + (parsed.error.issues[0]?.path.join(".") || "op") + " " + (parsed.error.issues[0]?.message ?? ""));
    const body = parsed.data;
    try {
      switch (body.op) {
        case "add": {
          let photo: Buffer | undefined;
          if (body.photo) {
            const read = readPhoto(body.photo);
            if (typeof read === "string") return refuse(400, read);
            photo = read;
          }
          if (!body.text && !photo) return refuse(400, "Say what you ate or send a photo.");
          const entry = await food.add({ text: body.text, meal: body.meal, at: body.at ? new Date(body.at) : undefined, offsetMinutes: body.at ? offsetOf(body.at) : undefined, photo, source: "phone" });
          return reply(200, { ok: true, entry: strip(entry) });
        }
        case "edit":
          return reply(200, { ok: true, entry: strip(await food.edit(body.id, { items: body.items, meal: body.meal })) });
        case "delete":
          await food.remove(body.id);
          return reply(200, { ok: true });
        case "settings":
        {
          const { op: _op, ...change } = body;
          return reply(200, { ok: true, settings: await food.settings(change) });
        }
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return refuse(/^No food entry/.test(message) ? 404 : 500, message.slice(0, 200));
    }
  }
  return { handle };
}

// MARK: - The `bb navfit` command

const mealText = (entry: FoodEntry | Omit<FoodEntry, "threadId">) => {
  const minutes = localClock(new Date(entry.time)).minutes;
  const clock = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const head = `${entry.id}  ${clock}  ${entry.meal}  ${entry.state}`;
  if (entry.state !== "ready") return `${head}  ${JSON.stringify(entry.text).slice(0, 80)}${entry.reason ? `  (${entry.reason})` : ""}`;
  const items = entry.items.map((item) => `    ${item.name}: ${item.grams} g, ${item.kcal} kcal, ${item.protein} g protein`).join("\n");
  return `${head}  ${entry.totals.kcal} kcal, ${entry.totals.protein} g protein\n${items}`;
};

export const navfitUsage = [
  "bb navfit food add \"<what you ate>\" [--meal breakfast|lunch|dinner|snack] [--at <ISO time>]",
  "bb navfit food list [yyyy-mm-dd]",
  "bb navfit food delete <id>",
  "bb navfit food-result <entry id> <path to a JSON file in /tmp>",
];

/**
 * The parts of the food log the command uses. The log on this Mac is one; in "nas" mode (server-navfit.ts) the
 * same commands go to NavFit on the NAS through an object of this shape, so a day may arrive later.
 */
export type NavfitFood = {
  add: Food["add"];
  result: Food["result"];
  remove: (id: string) => Promise<{ id: string }>;
  day: (on?: string) => FoodDay | Promise<FoodDay>;
};

/** Runs one `bb navfit …` command. Kept apart from bb so it can be tested. */
export async function runNavfit(argv: string[], food: NavfitFood, context: { threadId?: string; readFile?: (file: string) => string } = {}): Promise<{ exitCode: number; stdout?: string; stderr?: string }> {
  const fail = (message: string) => ({ exitCode: 1, stderr: message + "\n" });
  const [command, sub, ...rest] = argv;
  try {
    if (command === "food-result") {
      const [id, file] = [sub, rest[0]];
      if (!id || !file) return fail("Usage: " + navfitUsage[3]);
      const real = path.resolve(file);
      if (!/^\/(private\/)?tmp\//.test(real)) return fail("The result file must be in /tmp.");
      let json: unknown;
      try { json = JSON.parse((context.readFile ?? ((f) => fs.readFileSync(f, "utf8")))(real)); } catch { return fail("The result file is missing or not valid JSON."); }
      const entry = await food.result(id, json, context.threadId);
      return { exitCode: 0, stdout: `Saved ${entry.items.length} items for ${entry.id}: ${entry.totals.kcal} kcal, ${entry.totals.protein} g protein.\n` };
    }
    if (command === "food" && sub === "add") {
      let meal: Meal | undefined;
      let at: Date | undefined;
      let offsetMinutes: number | undefined;
      const words: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--meal") {
          const value = rest[++i];
          if (!value || !(meals as readonly string[]).includes(value)) return fail("--meal must be breakfast, lunch, dinner or snack.");
          meal = value as Meal;
        } else if (arg === "--at") {
          const value = rest[++i];
          const when = value ? new Date(value) : null;
          if (!when || Number.isNaN(when.getTime())) return fail("--at must be an ISO time, for example 2026-11-29T12:30:00+01:00.");
          at = when;
          offsetMinutes = offsetOf(value!);
        } else words.push(arg);
      }
      const text = words.join(" ").trim();
      if (!text) return fail("Usage: " + navfitUsage[0]);
      if (text.length > 1000) return fail("Keep the description under 1,000 characters.");
      const entry = await food.add({ text, meal, at, offsetMinutes, source: "chat" });
      return { exitCode: entry.state === "failed" ? 1 : 0, stdout: entry.state === "failed" ? undefined : `Logged ${entry.id} (${entry.meal}). NavFit is working out the items; run \`bb navfit food list\` in a minute to see them.\n`, stderr: entry.state === "failed" ? `${entry.reason}\n` : undefined };
    }
    if (command === "food" && sub === "list") {
      const asked = rest[0];
      if (asked && !isoDay.safeParse(asked).success) return fail("The day must look like 2026-11-29.");
      const day = await food.day(asked);
      const lines = day.entries.slice(0, 50).map(mealText);
      const burned = day.burned === null ? "burned unknown" : `burned ${day.burned} kcal${day.burnedPartial ? " so far" : ""}`;
      const goal = day.kcalGoal === null ? "no kcal goal" : `goal ${day.kcalGoal} kcal, ${day.left.kcal! >= 0 ? `${day.left.kcal} left` : `over by ${-day.left.kcal!}`}`;
      return { exitCode: 0, stdout: `${day.day}: eaten ${day.totals.kcal} kcal (${goal}), ${day.totals.protein} g protein, ${burned}\n${lines.length ? lines.join("\n") : "Nothing logged."}\n` };
    }
    if (command === "food" && sub === "delete") {
      const id = rest[0];
      if (!id) return fail("Usage: " + navfitUsage[2]);
      const gone = await food.remove(id);
      return { exitCode: 0, stdout: `Deleted ${gone.id}.\n` };
    }
    return fail("Commands:\n  " + navfitUsage.join("\n  "));
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause));
  }
}
