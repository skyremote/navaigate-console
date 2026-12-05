// NavFit's workout database: custom exercises, plans and workout sessions, shared by the user's
// iPhones (and later their trainer) through one route, /health/workouts, with the phone token.
// The contract with the iPhone app is frozen in /tmp/navfit-phase7/contract/CONTRACT.md (schema 1).
// This data cannot be rebuilt from Apple Health or Oura, so the store is written with care: whole,
// through a temporary file, a dated copy kept before the first write of each day (the last 14), and a
// file that cannot be read is moved aside, never written over.
// From outside: <bb address>/api/v1/plugins/navaigate-skin/http/health/workouts
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { hasPhoneToken } from "./server-health-ingest";
import { localClock } from "./server-food";
import { dayKeys } from "./src/health-view";

export const workoutsPath = "/health/workouts";
export const workoutsSchema = 1;
export const workoutsBodyLimit = 1_000_000;
/** The version of the file on disk. Raise it with a step in `migrations` when the file's layout changes. */
export const workoutsStoreVersion = 1;
export const workoutsBackupDays = 14;

// MARK: - Shapes (the contract, schema 1)

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/, "must be a UUID-like id");
const when = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const note = z.string().max(2000).nullish();
const kg = z.number().finite().min(0).max(1000);
const count = z.number().int().min(0).max(10_000);
const seconds = z.number().finite().min(0).max(86_400);
/**
 * Who wrote a record. NavFit's schema 1 wire value for the phone's owner is fixed by the NavFit app and
 * navfit-server (github.com/skyremote/navfit), so it is kept as the app sends it; the Console only ever shows it as "you".
 */
export const OWNER_BY = "daniel";
const by = z.enum([OWNER_BY, "trainer", "agent"]);
export const equipments = ["barbell", "dumbbell", "machine", "cable", "bodyweight", "band", "kettlebell", "other"] as const;
export const muscles = ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "core", "glutes", "quads", "hamstrings", "calves", "full"] as const;
const equipment = z.enum(equipments);
const muscle = z.enum(muscles);
const setKind = z.enum(["warmup", "work"]);

/** Every record: an id, when it last changed and who changed it. `deleted: true` is a tombstone. */
const base = { id, updatedAt: when, by, deleted: z.boolean().optional(), rev: z.unknown().optional() };
/** A tombstone needs only the base fields, so one deleted record can never block a whole upload. */
const tombstone = z.looseObject({ ...base, deleted: z.literal(true) });

export const exerciseRecord = z.looseObject({
  ...base, name: text(120), equipment, primary: z.array(muscle).max(12), secondary: z.array(muscle).max(12),
  kind: z.enum(["weight_reps", "reps", "duration"]), custom: z.literal(true),
});
export const planRecord = z.looseObject({
  ...base, name: text(120), note,
  items: z.array(z.looseObject({
    id, exerciseId: id, exerciseName: text(120), supersetGroup: z.string().max(20).nullish(), note,
    sets: z.array(z.looseObject({ kind: setKind, kg: kg.nullish(), reps: count.nullish(), seconds: seconds.nullish(), restSeconds: seconds })).max(100),
  })).max(200),
});
export const sessionRecord = z.looseObject({
  ...base, planId: id.nullish(), name: text(120), startedAt: when, endedAt: when.nullish(),
  effort: z.number().int().min(1).max(10).nullish(), note, device: z.enum(["iphone", "watch"]),
  healthWorkoutId: z.string().max(100).nullish(), avgHeartRate: z.number().finite().min(0).max(300).nullish(),
  energyKcal: z.number().finite().min(0).max(20_000).nullish(),
  items: z.array(z.looseObject({
    id, exerciseId: id, exerciseName: text(120), equipment, supersetGroup: z.string().max(20).nullish(), note,
    sets: z.array(z.looseObject({
      id, kind: setKind, plannedKg: kg.nullish(), plannedReps: count.nullish(), plannedSeconds: seconds.nullish(),
      plannedRestSeconds: seconds.nullish(), kg: kg.nullish(), reps: count.nullish(), seconds: seconds.nullish(),
      startedAt: when.nullish(), endedAt: when.nullish(), restTakenSeconds: seconds.nullish(), done: z.boolean(),
    })).max(100),
  })).max(200),
});

const anyRecord = z.looseObject({});
const uploadShape = z.looseObject({
  schema: z.literal(workoutsSchema),
  exercises: z.array(anyRecord).max(5000).default([]),
  plans: z.array(anyRecord).max(5000).default([]),
  sessions: z.array(anyRecord).max(5000).default([]),
});
const recordShapes: Record<"exercises" | "plans" | "sessions", z.ZodType> = { exercises: exerciseRecord, plans: planRecord, sessions: sessionRecord };
export type WorkoutsUpload = Record<"exercises" | "plans" | "sessions", Array<Record<string, unknown>>>;

/**
 * Checks an upload against the contract. Each record is checked against its own kind, or as a
 * tombstone when it says `deleted: true`. Returns the records exactly as sent, or the first problem.
 */
export function checkUpload(json: unknown): { upload: WorkoutsUpload } | { error: string } {
  const say = (issue: z.core.$ZodIssue | undefined, prefix: Array<string | number> = []) =>
    `The upload does not match: ${[...prefix, ...(issue?.path ?? [])].join(".") || "body"} ${issue?.message ?? ""}`.trim().slice(0, 300);
  const top = uploadShape.safeParse(json);
  if (!top.success) return { error: say(top.error.issues[0]) };
  for (const kind of ["exercises", "plans", "sessions"] as const) {
    for (const [i, record] of top.data[kind].entries()) {
      const shape = (record as { deleted?: unknown }).deleted === true ? tombstone : recordShapes[kind];
      const got = shape.safeParse(record);
      if (!got.success) return { error: say(got.error.issues[0], [kind, i]) };
    }
  }
  return { upload: { exercises: top.data.exercises, plans: top.data.plans, sessions: top.data.sessions } };
}

/** A record as stored: exactly what the phone sent (unknown fields too), plus the Mac's `rev`. */
export type StoredRecord = Record<string, unknown> & { id: string; updatedAt: string; rev: number; deleted?: boolean };
export type Kind = "exercises" | "plans" | "sessions";
export const kinds: readonly Kind[] = ["exercises", "plans", "sessions"];
export type WorkoutsState = { version: number; rev: number } & Record<Kind, Record<string, StoredRecord>>;
export const emptyWorkouts = (): WorkoutsState => ({ version: workoutsStoreVersion, rev: 0, exercises: {}, plans: {}, sessions: {} });

// MARK: - The merge

/**
 * Lays an upload over the store, record by record: a record is stored when its id is new or its
 * `updatedAt` is later than the stored one; otherwise the stored record stays and its id goes in
 * `kept`. A record missing from an upload is never removed, and a tombstone is a record like any
 * other. Each stored record gets the next revision number, in the order exercises, plans, sessions.
 */
export function mergeWorkouts(state: WorkoutsState, upload: Record<Kind, Array<Record<string, unknown>>>) {
  const next: WorkoutsState = { ...state, exercises: { ...state.exercises }, plans: { ...state.plans }, sessions: { ...state.sessions } };
  const accepted: Record<Kind, number> = { exercises: 0, plans: 0, sessions: 0 };
  const kept = new Set<string>();
  for (const kind of kinds) {
    for (const raw of upload[kind] ?? []) {
      const { rev: _phoneRev, ...record } = raw as Record<string, unknown> & { id: string; updatedAt: string };
      const had = next[kind][record.id];
      if (had && !(Date.parse(record.updatedAt) > Date.parse(had.updatedAt))) {
        kept.add(record.id);
        continue;
      }
      next.rev += 1;
      next[kind][record.id] = { ...record, rev: next.rev } as StoredRecord;
      accepted[kind] += 1;
    }
  }
  return { state: next, accepted, kept: [...kept] };
}

/** Every record whose rev is greater than `after`, oldest first, tombstones included. */
export function workoutsFeed(state: WorkoutsState, after = 0) {
  const pick = (kind: Kind) => Object.values(state[kind]).filter((r) => r.rev > after).sort((a, b) => a.rev - b.rev);
  return { ok: true as const, schema: workoutsSchema, rev: state.rev, exercises: pick("exercises"), plans: pick("plans"), sessions: pick("sessions") };
}

// MARK: - Reading a session

type SetLike = { kind?: string; kg?: number | null; reps?: number | null; done?: boolean };
type SessionLike = StoredRecord & { name?: string; startedAt?: string; endedAt?: string | null; effort?: number | null; healthWorkoutId?: string | null; items?: Array<{ sets?: SetLike[] }> };

/** The local day a session started on: at the offset it was written with, or this Mac's zone for "Z". */
export function sessionDay(startedAt: string, zone?: string): string {
  const hit = /([+-])(\d{2}):?(\d{2})$/.exec(startedAt);
  const offset = hit ? (hit[1] === "-" ? -1 : 1) * (Number(hit[2]) * 60 + Number(hit[3])) : undefined;
  return localClock(new Date(startedAt), offset, zone).day;
}

/** Length in minutes (end minus start), or null while it is still running. */
export function sessionMinutes(session: SessionLike): number | null {
  if (!session.endedAt || !session.startedAt) return null;
  const length = (Date.parse(session.endedAt) - Date.parse(session.startedAt)) / 60_000;
  return Number.isFinite(length) && length > 0 ? length : 0;
}

/** Sets ticked done, and the total weight lifted: kg times reps over every ticked set. */
export function sessionTotals(session: SessionLike) {
  const sets = (session.items ?? []).flatMap((item) => item.sets ?? []).filter((set) => set.done === true);
  const weight = sets.reduce((sum, set) => sum + (typeof set.kg === "number" && typeof set.reps === "number" ? set.kg * set.reps : 0), 0);
  return { sets: sets.length, kg: Math.round(weight * 10) / 10 };
}

/**
 * The Strain rule: a finished session without `healthWorkoutId` adds its length in minutes to the
 * day it started on. A session with one never adds (Apple Health already counts that workout), so a
 * session the phone matches later stops adding. Tombstones never add.
 */
export function navfitMinutesByDay(state: WorkoutsState, zone?: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const session of Object.values(state.sessions) as SessionLike[]) {
    if (session.deleted === true || session.healthWorkoutId) continue;
    const minutes = sessionMinutes(session);
    if (!minutes || !session.startedAt) continue;
    const day = sessionDay(session.startedAt, zone);
    out.set(day, (out.get(day) ?? 0) + minutes);
  }
  for (const [day, minutes] of out) out.set(day, Math.round(minutes));
  return out;
}

/**
 * Strain t2's strength part (navfit-scores.ts): every finished NavFit session that is not a tombstone, on
 * the day it started, with its minutes and the user's effort (1 to 10, null when not given). Matched sessions
 * count too: the Watch's heart rate already holds their minutes, the strength part adds the muscular work.
 */
export function navfitStrengthByDay(state: WorkoutsState, zone?: string): Map<string, Array<{ m: number; e: number | null }>> {
  const out = new Map<string, Array<{ m: number; e: number | null }>>();
  for (const session of Object.values(state.sessions) as SessionLike[]) {
    if (session.deleted === true || !session.startedAt) continue;
    const minutes = sessionMinutes(session);
    if (!minutes) continue;
    const day = sessionDay(session.startedAt, zone);
    out.set(day, [...(out.get(day) ?? []), { m: Math.round(minutes), e: typeof session.effort === "number" ? session.effort : null }]);
  }
  return out;
}

export { withNavfitMinutes } from "./src/health-view";

export type SessionLine = { id: string; day: string; name: string; sets: number; kg: number; effort: number | null; minutes: number | null; running: boolean; matched: boolean };

/** The sessions that are not deleted, newest first, as plain lines. */
export function sessionLines(state: WorkoutsState, zone?: string): SessionLine[] {
  return (Object.values(state.sessions) as SessionLike[])
    .filter((s) => s.deleted !== true && typeof s.startedAt === "string")
    .sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!))
    .map((s) => {
      const minutes = sessionMinutes(s);
      return {
        id: s.id, day: sessionDay(s.startedAt!, zone), name: typeof s.name === "string" ? s.name : "Workout", ...sessionTotals(s),
        effort: typeof s.effort === "number" ? s.effort : null, minutes: minutes === null ? null : Math.round(minutes),
        running: minutes === null, matched: Boolean(s.healthWorkoutId),
      };
    });
}

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });

/** What the day summary is given (server-summary.ts): minutes by day for Strain, and today's finished sessions as lines. */
export function navfitDay(state: WorkoutsState, today: string, zone?: string) {
  const sessions = sessionLines(state, zone).filter((line) => line.day === today && !line.running).reverse().map(summaryLine);
  return { minutes: navfitMinutesByDay(state, zone), sessions };
}
/** "Chest and triceps: 4 sets, 1,360 kg in total, effort 7 of 10": for the day summary. */
export const summaryLine = (line: SessionLine) =>
  `${line.name}: ${line.sets} set${line.sets === 1 ? "" : "s"}, ${whole.format(line.kg)} kg in total${line.effort === null ? "" : `, effort ${line.effort} of 10`}`;

// MARK: - Migration

/**
 * One step per old file version, each turning version n into n + 1. Version 0 is a file without a
 * version number that holds plain lists of records; version 1 keeps each kind by id.
 */
export const migrations: Record<number, (old: Record<string, unknown>) => Record<string, unknown>> = {
  0: (old) => {
    const byId = (list: unknown) => Object.fromEntries((Array.isArray(list) ? list : []).filter((r) => r && typeof r === "object" && typeof (r as { id?: unknown }).id === "string").map((r) => [(r as { id: string }).id, r]));
    const out: Record<string, unknown> = { ...old, version: 1, exercises: byId(old.exercises), plans: byId(old.plans), sessions: byId(old.sessions) };
    const revs = kinds.flatMap((kind) => Object.values(out[kind] as Record<string, { rev?: unknown }>).map((r) => (typeof r.rev === "number" ? r.rev : 0)));
    out.rev = Math.max(typeof old.rev === "number" ? old.rev : 0, 0, ...revs);
    return out;
  },
};

const storedShape = z.looseObject({ id: z.string().min(1), updatedAt: z.string(), rev: z.number().int().min(1) });
const fileShape = z.looseObject({
  version: z.literal(workoutsStoreVersion), rev: z.number().int().min(0),
  exercises: z.record(z.string(), storedShape), plans: z.record(z.string(), storedShape), sessions: z.record(z.string(), storedShape),
});

export class NewerStoreError extends Error {}

/** Brings a parsed file up to the current version. Throws NewerStoreError for a file from a newer plugin, and a plain Error for a file that does not match. */
export function migrateWorkouts(raw: unknown): WorkoutsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The store is not a JSON object.");
  let file = raw as Record<string, unknown>;
  let version = file.version === undefined ? 0 : file.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) throw new Error("The store has no valid version.");
  if (version > workoutsStoreVersion) throw new NewerStoreError(`The workout store is version ${version}; this plugin knows up to ${workoutsStoreVersion}. It is left as it is.`);
  while (version < workoutsStoreVersion) {
    const step = migrations[version];
    if (!step) throw new Error(`No migration from store version ${version}.`);
    file = step(file);
    version += 1;
  }
  const parsed = fileShape.safeParse(file);
  if (!parsed.success) throw new Error("The store does not match: " + (parsed.error.issues[0]?.path.join(".") || "root") + " " + (parsed.error.issues[0]?.message ?? ""));
  return file as unknown as WorkoutsState;
}

// MARK: - The store on disk

type Log = (message: string) => void;

export function createWorkoutStore(directory = path.join(os.homedir(), ".config", "navaigate"), options: { log?: Log; now?: () => Date } = {}) {
  const file = path.join(directory, "navfit-workouts.json");
  const backups = path.join(directory, "navfit-workouts-backups");
  const log = options.log ?? ((message: string) => console.warn(message));
  const now = options.now ?? (() => new Date());

  /** The store, or an empty one when there is none yet. A file that cannot be read is moved aside, never written over. */
  function read(): WorkoutsState {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyWorkouts();
      throw error;
    }
    try {
      return migrateWorkouts(JSON.parse(text));
    } catch (error) {
      if (error instanceof NewerStoreError) throw error;
      const aside = `${file}.corrupt-${now().toISOString().replace(/[:.]/g, "-")}`;
      fs.renameSync(file, aside);
      log(`NavFit workouts: ${file} could not be read (${error instanceof Error ? error.message : String(error)}). Moved aside to ${aside}; starting an empty store.`);
      return emptyWorkouts();
    }
  }

  /** Before the first write of each day, a dated copy of the store as it was. The newest 14 are kept. */
  function backup() {
    if (!fs.existsSync(file)) return;
    fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
    const target = path.join(backups, `navfit-workouts-${localClock(now()).day}.json`);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(file, target);
      fs.chmodSync(target, 0o600);
    }
    const dated = fs.readdirSync(backups).filter((name) => /^navfit-workouts-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
    for (const old of dated.slice(0, Math.max(0, dated.length - workoutsBackupDays))) fs.rmSync(path.join(backups, old), { force: true });
  }

  /** Written whole to a temporary file, flushed, then renamed over the store, readable by the owner only. */
  function write(state: WorkoutsState) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    backup();
    const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      const handle = fs.openSync(temp, "wx", 0o600);
      try {
        fs.writeFileSync(handle, JSON.stringify(state));
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, file);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
  }

  /** Runs one change under a simple in-process lock, so two writes never cross. Nothing is written when nothing changed. */
  let queue = Promise.resolve();
  function change<T>(work: (state: WorkoutsState) => { state: WorkoutsState | null; value: T }): Promise<T> {
    const run = queue.then(() => {
      const { state, value } = work(read());
      if (state) write(state);
      return value;
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** A read that never throws, for the health feeds and the card: an empty store when it cannot be read. */
  function safeRead(): WorkoutsState {
    try { return read(); } catch { return emptyWorkouts(); }
  }

  return { file, backups, read, safeRead, change, write };
}
export type WorkoutStore = ReturnType<typeof createWorkoutStore>;

/** Takes an upload that has already been checked. */
export function uploadWorkouts(store: WorkoutStore, upload: WorkoutsUpload) {
  return store.change((state) => {
    const merged = mergeWorkouts(state, upload);
    const any = merged.accepted.exercises + merged.accepted.plans + merged.accepted.sessions > 0;
    return {
      state: any ? merged.state : null,
      value: { ok: true as const, schema: workoutsSchema, rev: merged.state.rev, accepted: merged.accepted, kept: merged.kept },
    };
  });
}

// MARK: - The phone's route

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const refuse = (status: number, error: string, headers?: Record<string, string>) => reply(status, { ok: false, error }, headers);
const tooLarge = "The upload is larger than 1 MB.";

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

export function createWorkoutsRoute(store: WorkoutStore, tokenFile?: string) {
  async function handle(request: Request): Promise<Response> {
    if (!hasPhoneToken(request, tokenFile)) return refuse(401, "Missing or wrong token.", { "www-authenticate": "Bearer" });
    try {
      if (request.method === "GET") {
        const asked = new URL(request.url).searchParams.get("after");
        if (asked !== null && asked !== "" && !/^\d{1,15}$/.test(asked)) return refuse(400, "after must be a whole number of 0 or more.");
        return reply(200, workoutsFeed(store.read(), asked ? Number(asked) : 0));
      }
      if (request.method !== "POST") return refuse(405, "Use GET or POST.");
      const declared = Number(request.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > workoutsBodyLimit) return refuse(413, tooLarge);
      const body = await readBounded(request, workoutsBodyLimit);
      if (body === null) return refuse(413, tooLarge);
      let json: unknown;
      try { json = JSON.parse(body); } catch { return refuse(400, "The upload is not valid JSON."); }
      const checked = checkUpload(json);
      if ("error" in checked) return refuse(400, checked.error);
      return reply(200, await uploadWorkouts(store, checked.upload));
    } catch {
      return refuse(500, "The workout store could not be read or saved.");
    }
  }
  return { handle };
}

// MARK: - The `bb navfit workout` command (read-only)

export const workoutUsage = ["bb navfit workout list [--days N]", "bb navfit workout plans"];
const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** "Sun 29 Nov" for a day key. */
export const shortDay = (day: string) => dayName.format(Date.parse(day + "T00:00:00Z"));

/** The last three sessions for the BB Health card. */
export function cardSessions(state: WorkoutsState, zone?: string) {
  return sessionLines(state, zone).slice(0, 3).map((line) => ({ ...line, label: shortDay(line.day) }));
}
export type CardSession = ReturnType<typeof cardSessions>[number];

export function runWorkouts(argv: string[], store: WorkoutStore, today = localClock(new Date()).day): { exitCode: number; stdout?: string; stderr?: string } {
  const fail = (message: string) => ({ exitCode: 1, stderr: message + "\n" });
  const [, sub, ...rest] = argv;
  try {
    const state = store.read();
    if (sub === "list") {
      let days = 14;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--days") {
          const value = rest[++i];
          if (!value || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 3650) return fail("--days must be a whole number from 1 to 3650.");
          days = Number(value);
        } else return fail("Usage: " + workoutUsage[0]);
      }
      const first = dayKeys(today, days)[0]!;
      const lines = sessionLines(state).filter((line) => line.day >= first && line.day <= today);
      if (!lines.length) return { exitCode: 0, stdout: `No workouts in the last ${days} day${days === 1 ? "" : "s"}.\n` };
      const out = lines.map((line) => [
        line.day, line.name, `${line.sets} set${line.sets === 1 ? "" : "s"}`, `${whole.format(line.kg)} kg`,
        line.effort === null ? "effort not given" : `effort ${line.effort}/10`,
        line.running ? "still running" : `${line.minutes} min${line.matched ? "" : ", adds to Strain"}`,
      ].join("  "));
      return { exitCode: 0, stdout: out.join("\n") + "\n" };
    }
    if (sub === "plans") {
      if (rest.length) return fail("Usage: " + workoutUsage[1]);
      const plans = (Object.values(state.plans) as Array<StoredRecord & { name?: string; by?: string; items?: Array<{ exerciseName?: string; sets?: unknown[] }> }>)
        .filter((plan) => plan.deleted !== true).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      if (!plans.length) return { exitCode: 0, stdout: "No plans yet.\n" };
      const out = plans.map((plan) => {
        const items = plan.items ?? [];
        const sets = items.reduce((sum, item) => sum + (item.sets?.length ?? 0), 0);
        return `${plan.name}  ${items.length} exercise${items.length === 1 ? "" : "s"}, ${sets} set${sets === 1 ? "" : "s"}  by ${plan.by === OWNER_BY ? "you" : plan.by}, changed ${plan.updatedAt.slice(0, 10)}\n    ${items.map((item) => item.exerciseName).join(", ")}`;
      });
      return { exitCode: 0, stdout: out.join("\n") + "\n" };
    }
    return fail("Commands:\n  " + workoutUsage.join("\n  "));
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause));
  }
}
