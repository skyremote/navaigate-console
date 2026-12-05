import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureHealthIngestToken } from "../server-health-ingest";
import {
  cardSessions, checkUpload, createWorkoutStore, createWorkoutsRoute, emptyWorkouts, mergeWorkouts, migrateWorkouts, navfitMinutesByDay, runWorkouts,
  sessionDay, sessionLines, summaryLine, withNavfitMinutes, workoutsBackupDays, workoutsFeed, workoutsStoreVersion, type WorkoutsState,
} from "../server-workouts";
import type { AppleHealthDay } from "../health-data";
import { healthDays, recoveryResults } from "../server-health-days";
import { healthNow } from "../server-health-now";
import { summaryFacts } from "../server-summary";
import { navfitDay, OWNER_BY } from "../server-workouts";
import upload from "./fixtures/navfit-workouts/example-upload.json";
import uploadReply from "./fixtures/navfit-workouts/example-upload-reply.json";
import feed from "./fixtures/navfit-workouts/example-feed.json";

const base = "http://127.0.0.1/api/v1/plugins/navaigate-skin/http/health/workouts";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const session0 = () => clone(upload.sessions[0]!) as Record<string, unknown>;

let dir: string;
let tokenFile: string;
let token: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-workouts-"));
  tokenFile = path.join(dir, "token");
  ensureHealthIngestToken(tokenFile);
  token = fs.readFileSync(tokenFile, "utf8").trim();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function setup(options: Parameters<typeof createWorkoutStore>[1] = {}) {
  const store = createWorkoutStore(path.join(dir, "store"), { log: () => {}, ...options });
  const route = createWorkoutsRoute(store, tokenFile);
  const post = (body: unknown, auth = token) => route.handle(new Request(base, {
    method: "POST", headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  const get = (after?: string, auth = token) => route.handle(new Request(after === undefined ? base : `${base}?after=${after}`, { headers: { authorization: `Bearer ${auth}` } }));
  return { store, route, post, get };
}

describe("NavFit workouts: the contract's example files", () => {
  it("an upload to an empty store gives the example reply, and a GET after 0 gives the example feed", async () => {
    const { post, get } = setup();
    const replied = await post(upload);
    expect(replied.status).toBe(200);
    expect(await replied.json()).toEqual(uploadReply);
    const fed = await get("0");
    expect(fed.status).toBe(200);
    expect(await fed.json()).toEqual(feed);
    // Missing after is the same as 0, and the records come back exactly as sent, with rev last.
    const all = await (await get()).json();
    expect(all).toEqual(feed);
    expect(JSON.stringify(all.sessions[0])).toBe(JSON.stringify(feed.sessions[0]));
  });

  it("keeps unknown fields on every record, item and set, and sends them back unchanged", async () => {
    const { post, get } = setup();
    const body = clone(upload) as typeof upload & Record<string, unknown>;
    const session = body.sessions[0] as Record<string, unknown> & { items: Array<Record<string, unknown> & { sets: Array<Record<string, unknown>> }> };
    session.mood = { word: "strong", future: [1, 2] };
    session.items[0]!.tempo = "3-1-1";
    session.items[0]!.sets[0]!.rpe = 6.5;
    (body.exercises[0] as Record<string, unknown>).video = "https://example.invalid/press";
    expect((await post(body)).status).toBe(200);
    const fed = await (await get("0")).json();
    expect(fed.sessions[0].mood).toEqual({ word: "strong", future: [1, 2] });
    expect(fed.sessions[0].items[0].tempo).toBe("3-1-1");
    expect(fed.sessions[0].items[0].sets[0].rpe).toBe(6.5);
    expect(fed.exercises[0].video).toBe("https://example.invalid/press");
  });
});

describe("NavFit workouts: the merge", () => {
  const state = () => mergeWorkouts(emptyWorkouts(), clone(upload)).state;

  it("stores a newer copy and keeps the Mac's copy when the upload is older or the same", () => {
    const start = state();
    const newer = { ...session0(), name: "Chest, triceps and core", updatedAt: "2026-11-29T19:00:00+01:00" };
    const older = { ...clone(upload.plans[0]!), name: "Old name", updatedAt: "2026-11-29T17:00:00+01:00" };
    const same = clone(upload.exercises[0]!);
    const got = mergeWorkouts(start, { exercises: [same], plans: [older], sessions: [newer] });
    expect(got.accepted).toEqual({ exercises: 0, plans: 0, sessions: 1 });
    expect(got.kept.sort()).toEqual([older.id, same.id].sort());
    expect(got.state.rev).toBe(4);
    expect(got.state.sessions[newer.id as string]).toMatchObject({ name: "Chest, triceps and core", rev: 4 });
    expect(got.state.plans[older.id]).toMatchObject({ name: "Chest and triceps", rev: 2 });
  });

  it("compares updatedAt as moments, not as text, across offsets", () => {
    const start = state();
    // 17:30Z is 18:30+01:00: later than the stored 18:53+01:00? No, earlier. 18:00Z is 19:00+01:00: later.
    const earlier = { ...session0(), name: "earlier", updatedAt: "2026-11-29T17:30:00Z" };
    const later = { ...session0(), name: "later", updatedAt: "2026-11-29T18:00:00Z" };
    expect(mergeWorkouts(start, { exercises: [], plans: [], sessions: [earlier] }).kept).toEqual([earlier.id]);
    expect(mergeWorkouts(start, { exercises: [], plans: [], sessions: [later] }).state.sessions[later.id as string]!.name).toBe("later");
  });

  it("never removes a record that is missing from an upload", () => {
    const start = state();
    const other = { ...session0(), id: "d0000000-0000-4000-8000-000000000001", updatedAt: "2026-11-29T20:00:00+01:00" };
    const got = mergeWorkouts(start, { exercises: [], plans: [], sessions: [other] });
    expect(Object.keys(got.state.sessions).sort()).toEqual([other.id, upload.sessions[0]!.id].sort());
    expect(Object.keys(got.state.exercises)).toEqual([upload.exercises[0]!.id]);
    expect(Object.keys(got.state.plans)).toEqual([upload.plans[0]!.id]);
  });

  it("stores a tombstone like any other record and sends it in the feed", async () => {
    const { post, get } = setup();
    await post(upload);
    const gone = { id: upload.plans[0]!.id, by: OWNER_BY, updatedAt: "2026-11-29T20:00:00+01:00", deleted: true };
    const replied = await (await post({ schema: 1, exercises: [], plans: [gone], sessions: [] })).json();
    expect(replied).toEqual({ ok: true, schema: 1, rev: 4, accepted: { exercises: 0, plans: 1, sessions: 0 }, kept: [] });
    const fed = await (await get("3")).json();
    expect(fed.plans).toEqual([{ ...gone, rev: 4 }]);
    expect(fed.exercises).toEqual([]);
    // An older live copy cannot bring it back.
    const back = await (await post({ schema: 1, plans: [upload.plans[0]] })).json();
    expect(back.kept).toEqual([upload.plans[0]!.id]);
    expect((await (await get("0")).json()).plans[0].deleted).toBe(true);
  });

  it("works as a cursor when two phones upload in turn", async () => {
    const { post, get } = setup();
    // Phone A uploads everything and reads its cursor.
    const a1 = await (await post(upload)).json();
    let cursorA = (await (await get(String(0))).json()).rev;
    expect(a1.rev).toBe(3);
    expect(cursorA).toBe(3);
    // Phone B has not synced: it uploads a new session of its own, then reads everything from 0.
    const fromB = { ...session0(), id: "b0000000-0000-4000-8000-00000000000b", name: "Legs", device: "watch", startedAt: "2026-11-30T08:00:00+01:00", endedAt: "2026-11-30T09:00:00+01:00", updatedAt: "2026-11-30T09:01:00+01:00" };
    const b1 = await (await post({ schema: 1, exercises: [], plans: [], sessions: [fromB] })).json();
    expect(b1).toMatchObject({ rev: 4, accepted: { sessions: 1 }, kept: [] });
    const feedB = await (await get("0")).json();
    expect(feedB.sessions.map((s: { id: string }) => s.id)).toEqual([upload.sessions[0]!.id, fromB.id]);
    const cursorB = feedB.rev;
    // Phone A edits its plan; phone B then sees only that change from its cursor.
    const edited = { ...clone(upload.plans[0]!), name: "Chest day", updatedAt: "2026-11-30T10:00:00+01:00" };
    await post({ schema: 1, exercises: [], plans: [edited], sessions: [] });
    const nextB = await (await get(String(cursorB))).json();
    expect(nextB).toMatchObject({ rev: 5, exercises: [], sessions: [] });
    expect(nextB.plans.map((p: { name: string; rev: number }) => [p.name, p.rev])).toEqual([["Chest day", 5]]);
    // Phone A, from its cursor of 3, sees B's session and its own edit.
    const nextA = await (await get(String(cursorA))).json();
    expect(nextA.sessions.map((s: { id: string }) => s.id)).toEqual([fromB.id]);
    expect(nextA.plans.map((p: { rev: number }) => p.rev)).toEqual([5]);
    cursorA = nextA.rev;
    expect(cursorA).toBe(5);
    expect(await (await get(String(cursorA))).json()).toMatchObject({ rev: 5, exercises: [], plans: [], sessions: [] });
    // A phone that sends back records carrying the Mac's rev does not set the rev itself.
    const echoed = { ...clone(feedB.sessions[1]), note: "after", updatedAt: "2026-11-30T11:00:00+01:00", rev: 999 };
    const echo = await (await post({ schema: 1, sessions: [echoed] })).json();
    expect(echo.rev).toBe(6);
    expect((await (await get("5")).json()).sessions[0].rev).toBe(6);
  });

  it("writes nothing when an upload changes nothing", async () => {
    const { post, store } = setup();
    const empty = await (await post({ schema: 1, exercises: [], plans: [], sessions: [] })).json();
    expect(empty).toEqual({ ok: true, schema: 1, rev: 0, accepted: { exercises: 0, plans: 0, sessions: 0 }, kept: [] });
    expect(fs.existsSync(store.file)).toBe(false);
  });
});

describe("NavFit workouts: the route's guards", () => {
  it("refuses a missing or wrong token with 401, for GET and POST", async () => {
    const { post, get, route } = setup();
    expect((await get("0", "x".repeat(64))).status).toBe(401);
    expect((await post(upload, "y".repeat(64))).status).toBe(401);
    const bare = await route.handle(new Request(base));
    expect(bare.status).toBe(401);
    expect(bare.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("refuses more than 1 MB with 413, by the declared length and by the bytes read", async () => {
    const { post, route, store } = setup();
    const big = JSON.stringify({ schema: 1, exercises: [], plans: [], sessions: [], padding: "x".repeat(1_000_001) });
    expect((await post(big)).status).toBe(413);
    // No declared length: the stream is cut off once it passes 1 MB.
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    const streamed = await route.handle(new Request(base, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: stream, duplex: "half" } as RequestInit));
    expect(streamed.status).toBe(413);
    expect(fs.existsSync(store.file)).toBe(false);
    // Just under the limit is fine.
    const fits = JSON.stringify({ schema: 1, exercises: [], plans: [], sessions: [], padding: "x".repeat(990_000) });
    expect((await post(fits)).status).toBe(200);
  });

  it("refuses a body that does not match with 400 and a reason, and stores nothing", async () => {
    const { post, get, store } = setup();
    const bad = async (body: unknown) => { const r = await post(body); expect(r.status).toBe(400); const j = await r.json(); expect(j.ok).toBe(false); return j.error as string; };
    expect(await bad("{not json")).toMatch(/not valid JSON/);
    expect(await bad({ schema: 2, exercises: [] })).toMatch(/schema/);
    expect(await bad({ schema: 1, sessions: [{ ...session0(), effort: 11 }] })).toMatch(/sessions\.0\.effort/);
    expect(await bad({ schema: 1, sessions: [{ ...session0(), startedAt: "yesterday" }] })).toMatch(/sessions\.0\.startedAt/);
    expect(await bad({ schema: 1, sessions: [{ ...session0(), device: "toaster" }] })).toMatch(/device/);
    expect(await bad({ schema: 1, exercises: [{ ...clone(upload.exercises[0]!), equipment: "spoon" }] })).toMatch(/exercises\.0\.equipment/);
    expect(await bad({ schema: 1, exercises: [{ ...clone(upload.exercises[0]!), custom: false }] })).toMatch(/custom/);
    expect(await bad({ schema: 1, plans: [{ ...clone(upload.plans[0]!), id: "../etc/passwd" }] })).toMatch(/plans\.0\.id/);
    expect(await bad({ schema: 1, plans: [{ ...clone(upload.plans[0]!), updatedAt: "2026-11-29T18:06:00" }] })).toMatch(/updatedAt/);
    expect(await bad({ schema: 1, sessions: "none" })).toMatch(/sessions/);
    expect(await bad({ schema: 1, sessions: [{ id: "c9d8e7f6-1111-4222-8333-444455556666", updatedAt: "2026-11-29T20:00:00+01:00", by: OWNER_BY, deleted: false }] })).toMatch(/sessions\.0/);
    // One bad record refuses the whole upload: nothing is half-saved.
    expect(await bad({ schema: 1, exercises: upload.exercises, sessions: [{ ...session0(), by: "stranger" }] })).toMatch(/by/);
    expect(fs.existsSync(store.file)).toBe(false);
    expect((await get("x")).status).toBe(400);
    expect((await get("-1")).status).toBe(400);
  });

  it("accepts a tombstone with only the base fields, and nulls for optional fields", () => {
    expect("upload" in checkUpload({ schema: 1, sessions: [{ id: "c9d8e7f6-1111-4222-8333-444455556666", updatedAt: "2026-11-29T20:00:00Z", by: "trainer", deleted: true }] })).toBe(true);
    expect("upload" in checkUpload({ schema: 1, sessions: [{ ...session0(), endedAt: null, effort: null, healthWorkoutId: null }] })).toBe(true);
    expect("upload" in checkUpload({ schema: 1 })).toBe(true);
  });
});

describe("NavFit workouts: the store on disk", () => {
  it("writes owner-only, through a temporary file, and leaves no temporary file behind", async () => {
    const { post, store } = setup();
    await post(upload);
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(store.file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(fs.readFileSync(store.file, "utf8"))).toMatchObject({ version: workoutsStoreVersion, rev: 3 });
  });

  it("leaves the old store whole when a write fails before the rename", async () => {
    const { post, store, get } = setup();
    await post(upload);
    const before = fs.readFileSync(store.file, "utf8");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("disk full"); });
    const failed = await post({ schema: 1, sessions: [{ ...session0(), name: "never saved", updatedAt: "2026-11-30T09:00:00+01:00" }] });
    expect(failed.status).toBe(500);
    expect(fs.readFileSync(store.file, "utf8")).toBe(before);
    expect(fs.readdirSync(path.dirname(store.file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect((await (await get("0")).json()).rev).toBe(3);
  });

  it("moves a store it cannot parse aside, says so, and never writes over it", async () => {
    const logged: string[] = [];
    const { post, store } = setup({ log: (m) => logged.push(m), now: () => new Date("2026-11-29T18:00:00Z") });
    fs.mkdirSync(path.dirname(store.file), { recursive: true });
    fs.writeFileSync(store.file, '{"version":1,"rev":3,"sessions":{"broken');
    const replied = await (await post(upload)).json();
    expect(replied.rev).toBe(3);
    const aside = `${store.file}.corrupt-2026-11-29T18-00-00-000Z`;
    expect(fs.readFileSync(aside, "utf8")).toBe('{"version":1,"rev":3,"sessions":{"broken');
    expect(logged.join("\n")).toMatch(/could not be read.*Moved aside/);
    // A file of the right JSON but the wrong shape is moved aside too.
    fs.writeFileSync(store.file, JSON.stringify({ version: 1, rev: "three", exercises: {}, plans: {}, sessions: {} }));
    expect(store.read().rev).toBe(0);
    expect(fs.existsSync(store.file)).toBe(false);
  });

  it("leaves a store from a newer plugin alone and refuses to write it", async () => {
    const { post, get, store } = setup();
    fs.mkdirSync(path.dirname(store.file), { recursive: true });
    const newer = JSON.stringify({ version: workoutsStoreVersion + 1, rev: 9, exercises: {}, plans: {}, sessions: {} });
    fs.writeFileSync(store.file, newer);
    expect((await post(upload)).status).toBe(500);
    expect((await get("0")).status).toBe(500);
    expect(fs.readFileSync(store.file, "utf8")).toBe(newer);
    expect(store.safeRead().rev).toBe(0);
  });

  it("keeps a dated copy before the first write of each day, the newest 14 only", async () => {
    let now = new Date("2026-11-01T10:00:00Z");
    const { post, store } = setup({ now: () => now });
    await post(upload); // the first write makes the store: nothing to copy yet
    expect(fs.existsSync(store.backups)).toBe(false);
    for (let day = 1; day <= 20; day++) {
      now = new Date(Date.UTC(2026, 10, day, 12));
      for (const hour of [1, 2]) {
        await post({ schema: 1, sessions: [{ ...session0(), note: `day ${day} ${hour}`, updatedAt: new Date(Date.UTC(2026, 11, day, 12, hour)).toISOString() }] });
      }
    }
    const copies = fs.readdirSync(store.backups).sort();
    expect(copies.length).toBe(workoutsBackupDays);
    expect(copies[0]).toBe("navfit-workouts-2026-11-07.json");
    expect(copies.at(-1)).toBe("navfit-workouts-2026-11-20.json");
    // The copy is the store as it was before that day's first write.
    const copy = JSON.parse(fs.readFileSync(path.join(store.backups, "navfit-workouts-2026-11-20.json"), "utf8")) as WorkoutsState;
    expect(Object.values(copy.sessions)[0]!.note).toBe("day 19 2");
    expect(fs.statSync(path.join(store.backups, copies[0]!)).mode & 0o777).toBe(0o600);
  });

  it("migrates a version 0 file (plain lists) to version 1 and keeps its records", async () => {
    const { store, get, post } = setup();
    const old = { rev: 2, exercises: [{ ...clone(upload.exercises[0]!), rev: 1 }], plans: [{ ...clone(upload.plans[0]!), rev: 2 }], sessions: [] };
    const migrated = migrateWorkouts(clone(old));
    expect(migrated.version).toBe(1);
    expect(migrated.rev).toBe(2);
    expect(Object.keys(migrated.plans)).toEqual([upload.plans[0]!.id]);
    fs.mkdirSync(path.dirname(store.file), { recursive: true });
    fs.writeFileSync(store.file, JSON.stringify(old));
    expect((await (await get("0")).json()).plans[0].rev).toBe(2);
    await post({ schema: 1, sessions: upload.sessions });
    const onDisk = JSON.parse(fs.readFileSync(store.file, "utf8"));
    expect(onDisk).toMatchObject({ version: 1, rev: 3 });
    expect(Object.keys(onDisk.exercises)).toEqual([upload.exercises[0]!.id]);
  });
});

describe("NavFit workouts: the Strain rule", () => {
  const withSessions = (...sessions: Array<Record<string, unknown>>) => mergeWorkouts(emptyWorkouts(), { exercises: [], plans: [], sessions }).state;

  it("a finished session without a Health match adds its length to the day it started", () => {
    const minutes = navfitMinutesByDay(withSessions(session0()));
    expect([...minutes]).toEqual([["2026-11-29", 43]]); // 18:10:00 to 18:52:30 is 42.5 minutes, rounded
    expect(withNavfitMinutes(null, minutes.get("2026-11-29"))).toBe(43);
    expect(withNavfitMinutes(20, minutes.get("2026-11-29"))).toBe(63);
    expect(withNavfitMinutes(null, undefined)).toBeNull();
    expect(withNavfitMinutes(15, undefined)).toBe(15);
  });

  it("a session with healthWorkoutId never adds, nor one still running, nor a tombstone", () => {
    const matched = { ...session0(), id: "a0000000-0000-4000-8000-000000000001", healthWorkoutId: "4F2C9A10-1D3E-4E8B-9C11-2B3C4D5E6F70" };
    const running = { ...session0(), id: "a0000000-0000-4000-8000-000000000002", endedAt: undefined };
    const gone = { id: "a0000000-0000-4000-8000-000000000003", by: OWNER_BY, updatedAt: "2026-11-29T20:00:00+01:00", deleted: true };
    expect(navfitMinutesByDay(withSessions(matched, running, gone)).size).toBe(0);
  });

  it("stops adding once the phone matches the session later", async () => {
    const { post, store } = setup();
    await post({ schema: 1, sessions: [session0()] });
    expect(navfitMinutesByDay(store.read()).get("2026-11-29")).toBe(43);
    await post({ schema: 1, sessions: [{ ...session0(), healthWorkoutId: "4F2C9A10-1D3E-4E8B-9C11-2B3C4D5E6F70", avgHeartRate: 128, energyKcal: 310, updatedAt: "2026-11-29T19:10:00+01:00" }] });
    expect(navfitMinutesByDay(store.read()).size).toBe(0);
  });

  it("uses the session's own local date from startedAt, not the Mac's day", () => {
    expect(sessionDay("2026-11-29T23:30:00+01:00")).toBe("2026-11-29");
    expect(sessionDay("2026-11-29T23:30:00-08:00")).toBe("2026-11-29");
    expect(sessionDay("2026-11-30T00:30:00+01:00")).toBe("2026-11-30");
    expect(sessionDay("2026-11-29T23:30:00Z", "Europe/Berlin")).toBe("2026-11-30");
    const late = { ...session0(), startedAt: "2026-11-29T23:40:00-06:00", endedAt: "2026-11-30T00:40:00-06:00" };
    expect([...navfitMinutesByDay(withSessions(late))]).toEqual([["2026-11-29", 60]]);
  });
});

describe("NavFit workouts: the lines for the card, the summary and the command", () => {
  it("counts the ticked sets and the weight lifted", async () => {
    const state = mergeWorkouts(emptyWorkouts(), clone(upload)).state;
    const [line] = sessionLines(state);
    // Ticked: warm-up 40 x 10, 82.5 x 8, landmine 30 x 10, plank 50 s. Not ticked: the third bench set.
    expect(line).toMatchObject({ day: "2026-11-29", name: "Chest and triceps", sets: 4, kg: 1360, effort: 7, minutes: 43, running: false, matched: false });
    expect(summaryLine(line!)).toBe("Chest and triceps: 4 sets, 1,360 kg in total, effort 7 of 10");
    expect(cardSessions(state)[0]).toMatchObject({ label: "Sun 29 Nov", sets: 4, kg: 1360 });
  });

  it("shows only the last three on the card, newest first, and leaves tombstones out", () => {
    const sessions = [1, 2, 3, 4].map((n) => ({ ...session0(), id: `e000000${n}-0000-4000-8000-000000000000`, name: `Day ${n}`, startedAt: `2026-11-2${n}T18:00:00+01:00`, endedAt: `2026-11-2${n}T19:00:00+01:00` }));
    const gone = { id: sessions[3]!.id, by: OWNER_BY, updatedAt: "2026-11-30T20:00:00+01:00", deleted: true };
    let state = mergeWorkouts(emptyWorkouts(), { exercises: [], plans: [], sessions }).state;
    expect(cardSessions(state).map((s) => s.name)).toEqual(["Day 4", "Day 3", "Day 2"]);
    state = mergeWorkouts(state, { exercises: [], plans: [], sessions: [gone] }).state;
    expect(cardSessions(state).map((s) => s.name)).toEqual(["Day 3", "Day 2", "Day 1"]);
    expect(cardSessions(emptyWorkouts())).toEqual([]);
  });

  it("bb navfit workout list and plans print the store and change nothing", async () => {
    const { post, store } = setup();
    expect(runWorkouts(["workout", "list"], store, "2026-11-29").stdout).toBe("No workouts in the last 14 days.\n");
    await post(upload);
    const before = fs.readFileSync(store.file, "utf8");
    const list = runWorkouts(["workout", "list", "--days", "3"], store, "2026-11-30");
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toBe("2026-11-29  Chest and triceps  4 sets  1,360 kg  effort 7/10  43 min, adds to Strain\n");
    expect(runWorkouts(["workout", "list", "--days", "1"], store, "2026-12-05").stdout).toMatch(/No workouts in the last 1 day\./);
    expect(runWorkouts(["workout", "list", "--days", "zero"], store).exitCode).toBe(1);
    const plans = runWorkouts(["workout", "plans"], store);
    expect(plans.stdout).toBe("Chest and triceps  3 exercises, 5 sets  by you, changed 2026-11-29\n    Bench Press, Landmine Press, Plank\n");
    expect(runWorkouts(["workout", "nonsense"], store).exitCode).toBe(1);
    expect(fs.readFileSync(store.file, "utf8")).toBe(before);
  });
});

describe("NavFit workouts: Strain wherever it is worked out", () => {
  const blank = (day: string, extra: Partial<AppleHealthDay> = {}): AppleHealthDay => ({
    day, watchSteps: null, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null,
    heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null, ...extra,
  });
  const apple = { importedAt: "2026-11-29T20:00:00.000Z", days: [blank("2026-11-29", { watchSteps: 5000 }), blank("2026-11-28", { watchSteps: 5000, workoutMinutes: 30 })] };
  const unmatched = () => mergeWorkouts(emptyWorkouts(), { exercises: [], plans: [], sessions: [session0()] }).state;
  const matched = () => mergeWorkouts(unmatched(), { exercises: [], plans: [], sessions: [{ ...session0(), healthWorkoutId: "4F2C9A10-1D3E-4E8B-9C11-2B3C4D5E6F70", updatedAt: "2026-11-29T19:30:00+01:00" }] }).state;

  it("adds an unmatched session's 43 minutes to health/days and health/now, and nothing once it is matched", () => {
    // 5,000 steps is 25; 43 of 60 workout minutes is another 36 (35.8).
    const days = (state: WorkoutsState) => {
      const minutes = navfitMinutesByDay(state);
      return healthDays(null, apple, "2026-11-29", 2, Date.parse("2026-11-29T20:00:00Z"), recoveryResults(null, apple, minutes), {}, minutes).days;
    };
    expect(days(emptyWorkouts()).map((row) => [row.d, row.st])).toEqual([["2026-11-28", 50], ["2026-11-29", 25]]);
    expect(days(unmatched()).map((row) => [row.d, row.st])).toEqual([["2026-11-28", 50], ["2026-11-29", 61]]);
    expect(days(matched()).map((row) => [row.d, row.st])).toEqual([["2026-11-28", 50], ["2026-11-29", 25]]);
    // The feed's workout tile stays Apple Health's own: no workout data travels on health/days.
    expect(days(unmatched())[1]!.m.workoutMinutes).toBeUndefined();
    expect(healthNow(null, apple, "2026-11-29", Date.now(), navfitMinutesByDay(unmatched())).rings.strain).toBe(61);
    expect(healthNow(null, apple, "2026-11-29", Date.now(), navfitMinutesByDay(matched())).rings.strain).toBe(25);
    expect(healthNow(null, apple, "2026-11-29").rings.strain).toBe(25);
  });

  it("gives the day summary the minutes and today's finished sessions as plain lines", () => {
    const facts = summaryFacts(null, apple, null, "2026-11-29", navfitDay(unmatched(), "2026-11-29"));
    expect(facts.strainSoFar).toBe(61);
    expect(facts.workoutsLoggedToday).toEqual(["Chest and triceps: 4 sets, 1,360 kg in total, effort 7 of 10"]);
    // Matched: the line stays (it is still the user's workout), the minutes do not add.
    const later = summaryFacts(null, apple, null, "2026-11-29", navfitDay(matched(), "2026-11-29"));
    expect(later.strainSoFar).toBe(25);
    expect(later.workoutsLoggedToday).toHaveLength(1);
    // A running session and another day's session are left out, and the key is absent with none.
    const running = mergeWorkouts(emptyWorkouts(), { exercises: [], plans: [], sessions: [{ ...session0(), endedAt: undefined }] }).state;
    expect(summaryFacts(null, apple, null, "2026-11-29", navfitDay(running, "2026-11-29")).workoutsLoggedToday).toBeUndefined();
    expect(summaryFacts(null, apple, null, "2026-11-30", navfitDay(unmatched(), "2026-11-30")).workoutsLoggedToday).toBeUndefined();
    expect("workoutsLoggedToday" in summaryFacts(null, apple, null, "2026-11-29")).toBe(false);
  });
});
