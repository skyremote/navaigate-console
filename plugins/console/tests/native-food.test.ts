import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppleHealthDay, AppleHealthSnapshot } from "../health-data";
import { ensureHealthIngestToken } from "../server-health-ingest";
import { createHealthNow } from "../server-health-now";
import {
  burnedOn, createFood, createFoodRoute, createFoodStore, estimatePrompt, expire, foodDay, foodEstimateTimeoutMs, foodNow, foodRing, goalsOf, goalsOn, goalsSince,
  kcalFromMacros, kcalGoalOf, leftOf, localClock, mealAt, mergeSettings, newEntry, nextGoalHistory, offsetOf, readPhoto, runNavfit, totalsOf,
  type FoodEntry, type FoodLog, type FoodSettings,
} from "../server-food";

const blank = (day: string, extra: Partial<AppleHealthDay> = {}): AppleHealthDay => ({
  day, watchSteps: null, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null,
  heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null, ...extra,
});
const egg = { name: "boiled egg", grams: 50, kcal: 78, protein: 6.3, carbs: 0.6, fat: 5.3 };
const toast = { name: "buttered toast", grams: 40, kcal: 140, protein: 3.5, carbs: 18, fat: 6.2 };
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-food-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function setup(apple: AppleHealthSnapshot = null, now = Date.now()) {
  const store = createFoodStore(dir);
  const started: Array<{ id: string; prompt: string }> = [];
  const removed: string[] = [];
  const later: Array<() => void> = [];
  const clock = { now: () => now, later: (fn: () => void) => { later.push(fn); } };
  const food = createFood(store, {
    async start(entry, prompt) { started.push({ id: entry.id, prompt }); return `thr_${entry.id}`; },
    async remove(threadId) { removed.push(threadId); },
  }, () => apple, clock);
  return { store, food, started, removed, later, setNow: (t: number) => { now = t; } };
}

describe("NavFit's food log: the rules", () => {
  it("guesses the meal from the user's own clock when none is given", () => {
    const berlin = (time: string) => mealAt(new Date(time), undefined, "Europe/Berlin");
    expect(berlin("2026-11-29T06:30:00Z")).toBe("breakfast");
    expect(berlin("2026-11-29T11:45:00Z")).toBe("lunch");
    expect(berlin("2026-11-29T18:10:00Z")).toBe("dinner");
    expect(berlin("2026-11-29T14:12:00Z")).toBe("snack");
    expect(berlin("2026-11-29T22:30:00Z")).toBe("snack");
    // The phone's own offset wins: 13:00 in Texas is lunch there, whatever the Mac's zone.
    expect(mealAt(new Date("2026-11-29T19:00:00Z"), offsetOf("2026-11-29T13:00:00-06:00"), "Europe/Berlin")).toBe("lunch");
  });

  it("puts a meal on the local day it was eaten", () => {
    expect(localClock(new Date("2026-11-29T23:30:00Z"), undefined, "Europe/Berlin")).toEqual({ day: "2026-11-30", minutes: 30 });
    expect(localClock(new Date("2026-11-30T02:00:00Z"), -360)).toEqual({ day: "2026-11-29", minutes: 20 * 60 });
    expect([offsetOf("2026-11-29T12:00:00Z"), offsetOf("2026-11-29T12:00:00+01:00"), offsetOf("2026-11-29T12:00:00-0530"), offsetOf("2026-11-29T12:00:00")]).toEqual([0, 60, -330, undefined]);
  });

  it("adds up the items", () => {
    expect(totalsOf([egg, egg, toast])).toEqual({ kcal: 296, protein: 16.1, carbs: 19.2, fat: 16.8 });
    expect(totalsOf([])).toEqual({ kcal: 0, protein: 0, carbs: 0, fat: 0 });
  });

  it("counts active plus resting energy, and says when the figure is partial", () => {
    const apple: AppleHealthSnapshot = { importedAt: "2026-11-29T10:00:00.000Z", days: [
      blank("2026-11-28", { activeEnergyKcal: 600, restingEnergyKcal: 1900 }),
      blank("2026-11-29", { activeEnergyKcal: 200 }),
      blank("2026-11-27"),
    ] };
    expect(burnedOn(apple, "2026-11-28", "2026-11-29")).toMatchObject({ burned: 2500, partial: false });
    expect(burnedOn(apple, "2026-11-29", "2026-11-29")).toMatchObject({ burned: 200, partial: true });
    expect(burnedOn(apple, "2026-11-27", "2026-11-29")).toMatchObject({ burned: null, partial: false });
    // An older app sends no energy at all: nothing is invented.
    expect(burnedOn(null, "2026-11-28", "2026-11-29").burned).toBeNull();
  });

  it("marks an estimate failed after five minutes and hands back its chat", () => {
    const start = Date.parse("2026-11-29T12:00:00Z");
    const entry = { ...newEntry({ text: "soup", source: "phone" }, new Date(start)), threadId: "thr_1" };
    const log: FoodLog = { entries: [entry], settings: { proteinGoal: null, kcalOffset: 0 } };
    expect(expire(log, start + foodEstimateTimeoutMs - 1).stale).toEqual([]);
    const done = expire(log, start + foodEstimateTimeoutMs);
    expect(done.stale).toEqual(["thr_1"]);
    expect(done.log.entries[0]).toMatchObject({ state: "failed", threadId: null });
  });

  it("accepts only a JPEG of at most 2 MB", () => {
    expect(readPhoto(jpeg.toString("base64"))).toBeInstanceOf(Buffer);
    expect(readPhoto(Buffer.from("PNG....").toString("base64"))).toBe("The photo must be a JPEG.");
    expect(readPhoto(Buffer.alloc(2 * 1024 * 1024 + 1, 0xff).toString("base64"))).toBe("The photo is larger than 2 MB.");
    expect(readPhoto("not base64 at all!")).toBe("The photo is not valid base64.");
  });

  it("tells the estimating chat to answer with one command and to give no advice", () => {
    const entry = newEntry({ text: "chicken wrap", source: "chat" });
    const prompt = estimatePrompt(entry, "/x/food-photos/a.jpg");
    expect(prompt).toContain(`bb navfit food-result ${entry.id} /tmp/navfit-food-${entry.id}.json`);
    expect(prompt).toContain("No advice and no judgement");
    expect(prompt).toContain("/x/food-photos/a.jpg");
  });
});

describe("NavFit's food log: the store and the estimate", () => {
  it("saves a meal as working, takes the chat's answer, and removes the chat 20 seconds later", async () => {
    const { food, store, started, removed, later } = setup();
    const entry = await food.add({ text: "two boiled eggs and a slice of buttered toast", source: "phone" });
    expect(entry.state).toBe("working");
    expect(started).toHaveLength(1);
    expect(store.read().entries[0]!.threadId).toBe(`thr_${entry.id}`);
    // The log is readable by its owner only.
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);

    const saved = await food.result(entry.id, { items: [egg, egg, toast], confidence: "medium", note: "Assumed two medium eggs." }, `thr_${entry.id}`);
    expect(saved).toMatchObject({ state: "ready", confidence: "medium", totals: { kcal: 296 } });
    expect(removed).toEqual([]);
    later.forEach((run) => run());
    expect(removed).toEqual([`thr_${entry.id}`]);
  });

  it("refuses an answer of the wrong shape or from another chat", async () => {
    const { food } = setup();
    const entry = await food.add({ text: "apple", source: "chat" });
    await expect(food.result(entry.id, { items: [{ ...egg, kcal: "lots" }], confidence: "medium", note: "x" })).rejects.toThrow(/does not match/);
    await expect(food.result(entry.id, { items: [egg], confidence: "sure", note: "x" })).rejects.toThrow(/does not match/);
    await expect(food.result(entry.id, { items: [egg], confidence: "high", note: "x", advice: "eat less" })).rejects.toThrow(/does not match/);
    await expect(food.result(entry.id, { items: [egg], confidence: "high", note: "x" }, "thr_someone_else")).rejects.toThrow(/Only the chat/);
    await expect(food.result("food_missing", { items: [egg], confidence: "high", note: "x" })).rejects.toThrow(/No food entry/);
  });

  it("keeps a photo readable by its owner only, and deletes it with its meal", async () => {
    const { food, store } = setup();
    const entry = await food.add({ text: "", photo: jpeg, source: "phone" });
    const photo = store.photoPath(entry.photo!);
    expect(fs.statSync(store.photos).mode & 0o777).toBe(0o700);
    expect(fs.statSync(photo).mode & 0o777).toBe(0o600);
    await food.remove(entry.id);
    expect(fs.existsSync(photo)).toBe(false);
    expect(store.read().entries).toEqual([]);
  });

  it("edits items and meal, and saves the protein goal and offset", async () => {
    const { food } = setup();
    const entry = await food.add({ text: "eggs", source: "phone" });
    const edited = await food.edit(entry.id, { items: [egg], meal: "lunch" });
    expect(edited).toMatchObject({ meal: "lunch", state: "ready", totals: { kcal: 78 } });
    expect(await food.settings({ proteinGoal: 160, kcalOffset: -300 })).toEqual({ proteinGoal: 160, kcalOffset: -300, kcalGoal: null, carbsGoal: null, fatGoal: null });
  });

  it("gives a day with its totals, burned, target and 14 days of history", async () => {
    const now = Date.now();
    const { food } = setup(null, now);
    const a = await food.add({ text: "eggs", source: "phone" });
    await food.result(a.id, { items: [egg, egg], confidence: "high", note: "Two eggs." });
    await food.add({ text: "still working", source: "phone" });
    await food.settings({ proteinGoal: 150, kcalOffset: 200 });
    const day = food.day();
    expect(day.entries).toHaveLength(2);
    expect(day.entries.every((e) => !("threadId" in e))).toBe(true);
    // Only worked-out meals count.
    expect(day.totals.kcal).toBe(156);
    expect(day.history).toHaveLength(14);
    expect(day.history.at(-1)!.eaten).toBe(156);
    expect(food.now()).toMatchObject({ eaten: 156, protein: 12.6, proteinGoal: 150, burned: null });
  });

  it("makes the target the day's kcal goal, never burned plus the offset", () => {
    const log: FoodLog = { entries: [], settings: { proteinGoal: null, kcalOffset: -500 } };
    const apple: AppleHealthSnapshot = { importedAt: "2026-11-29T10:00:00.000Z", days: [blank("2026-11-28", { activeEnergyKcal: 700, restingEnergyKcal: 1800 })] };
    // Burned stays as information; with no goal there is no target and no ring.
    expect(foodDay(log, apple, "2026-11-28", "2026-11-29")).toMatchObject({ burned: 2500, burnedPartial: false, target: null, kcalGoal: null, ring: { state: "none", share: null } });
    const withGoal: FoodLog = { ...log, settings: { ...log.settings, kcalGoal: 2600 } };
    expect(foodDay(withGoal, apple, "2026-11-28", "2026-11-29")).toMatchObject({ burned: 2500, target: 2600, kcalGoal: 2600 });
  });

  it("marks a meal failed when its chat cannot start", async () => {
    const store = createFoodStore(dir);
    const food = createFood(store, { async start() { throw new Error("no provider"); }, async remove() {} }, () => null);
    const entry = await food.add({ text: "rice", source: "chat" });
    expect(entry).toMatchObject({ state: "failed" });
    expect(store.read().entries[0]!.reason).toMatch(/could not start: no provider/);
  });
});

describe("NavFit's food goals", () => {
  const day = "2026-11-29";
  const ate = (kcal: number, protein = 0, carbs = 0, fat = 0): FoodEntry => ({
    ...newEntry({ text: "x", source: "phone" }, new Date(`${day}T12:00:00Z`)), day, state: "ready",
    items: [{ name: "x", grams: 100, kcal, protein, carbs, fat }], totals: { kcal, protein, carbs, fat },
  });

  it("works out kcal from the macros only when all three are set", () => {
    expect(kcalFromMacros({ protein: 200, carbs: 300, fat: 70 })).toBe(2630);
    expect(kcalFromMacros({ protein: 200, carbs: 300, fat: null })).toBeNull();
    // The user's own kcal wins over the macros' sum; the sum stands in only when kcal is empty.
    expect(kcalGoalOf({ kcal: 2500, protein: 200, carbs: 300, fat: 70 })).toBe(2500);
    expect(kcalGoalOf({ kcal: null, protein: 200, carbs: 300, fat: 70 })).toBe(2630);
    // Old data: a protein goal alone is no kcal goal (never 600 kcal).
    expect(kcalGoalOf(goalsOf({ proteinGoal: 150, kcalOffset: 0 }))).toBeNull();
  });

  it("fills the ring under goal, fills it at goal within 5 per cent, and says how far over", () => {
    expect(foodRing(1840, 2600)).toEqual({ state: "under", share: 71, over: null });
    expect(foodRing(949, 1000)).toEqual({ state: "under", share: 95, over: null });
    expect(foodRing(950, 1000)).toEqual({ state: "at", share: 100, over: null });
    expect(foodRing(1000, 1000)).toEqual({ state: "at", share: 100, over: null });
    expect(foodRing(1050, 1000)).toEqual({ state: "at", share: 100, over: null });
    expect(foodRing(1051, 1000)).toEqual({ state: "over", share: 100, over: 51 });
    expect(foodRing(3100, 2600)).toEqual({ state: "over", share: 100, over: 500 });
    // Nothing eaten yet against a goal is an empty ring at 0; no goal is no ring at all.
    expect(foodRing(null, 2600)).toEqual({ state: "under", share: 0, over: null });
    expect(foodRing(1840, null)).toEqual({ state: "none", share: null, over: null });
    expect(foodRing(1840, 0)).toEqual({ state: "none", share: null, over: null });
  });

  it("gives what is left of each goal from the rounded figures", () => {
    const goals = { kcal: 2600, protein: 200, carbs: 300, fat: null };
    expect(leftOf({ kcal: 1840, protein: 79.6, carbs: 210.4, fat: 60 }, goals)).toEqual({ kcal: 760, protein: 120, carbs: 90, fat: null });
    expect(leftOf({ kcal: 2700, protein: 210, carbs: 0, fat: 0 }, goals)).toMatchObject({ kcal: -100, protein: -10 });
  });

  it("shows the day's eaten, goal and left, and the ring, on the day and in the widget's feed", () => {
    const log: FoodLog = { entries: [ate(1840, 80, 210, 60)], settings: { proteinGoal: 200, kcalOffset: 0, kcalGoal: 2600, carbsGoal: 300, fatGoal: 70 } };
    const got = foodDay(log, null, day, day);
    expect(got).toMatchObject({ target: 2600, kcalGoal: 2600, macroKcal: 2630, goals: { kcal: 2600, protein: 200, carbs: 300, fat: 70 },
      left: { kcal: 760, protein: 120, carbs: 90, fat: 10 }, ring: { state: "under", share: 71 } });
    expect(got.history.at(-1)).toMatchObject({ d: day, eaten: 1840, protein: 80, carbs: 210, fat: 60, goal: 2600, pg: 200, cg: 300, fg: 70 });
    expect(foodNow(log, null, day)).toMatchObject({ eaten: 1840, protein: 80, proteinGoal: 200, carbs: 210, fat: 60, kcalGoal: 2600, left: { kcal: 760, protein: 120 }, ring: { state: "under", share: 71 } });
    const over = foodNow({ ...log, entries: [ate(3100)] }, null, day);
    expect(over.ring).toEqual({ state: "over", share: 100, over: 500 });
    const none = foodNow({ ...log, settings: { proteinGoal: null, kcalOffset: 0 } }, null, day);
    expect(none).toMatchObject({ kcalGoal: null, ring: { state: "none", share: null }, proteinGoal: null });
  });

  it("keeps a dated history: a change applies from today on, and past days keep their own goal", () => {
    let log: FoodLog = { entries: [], settings: { proteinGoal: 150, kcalOffset: 0 } };
    const change = (next: Partial<FoodSettings>, today: string) => {
      const settings = mergeSettings(log.settings, next);
      const goalHistory = nextGoalHistory(log, goalsOf(settings), today);
      log = { entries: [], settings, ...(goalHistory ? { goalHistory } : {}) };
    };
    // Old data with no history: every day reads today's settings.
    expect(goalsOn(log, "2026-01-01")).toEqual({ kcal: null, protein: 150, carbs: null, fat: null });
    change({ kcalGoal: 2600, proteinGoal: 200, carbsGoal: 300, fatGoal: 70 }, "2026-11-20");
    expect(log.goalHistory).toEqual([
      { from: goalsSince, kcal: null, protein: 150, carbs: null, fat: null },
      { from: "2026-11-20", kcal: 2600, protein: 200, carbs: 300, fat: 70 },
    ]);
    change({ kcalGoal: 2400 }, "2026-11-25");
    // Two changes on one day keep only the last.
    change({ kcalGoal: 2300 }, "2026-11-25");
    expect(log.goalHistory).toHaveLength(3);
    expect(goalsOn(log, "2026-11-19").protein).toBe(150);
    expect(goalsOn(log, "2026-11-20").kcal).toBe(2600);
    expect(goalsOn(log, "2026-11-24").kcal).toBe(2600);
    expect(goalsOn(log, "2026-11-25").kcal).toBe(2300);
    expect(goalsOn(log, "2026-12-01").kcal).toBe(2300);
    const days = foodDay(log, null, "2026-11-26", "2026-11-26").history;
    expect(days.find((row) => row.d === "2026-11-19")).toMatchObject({ goal: null, pg: 150 });
    expect(days.find((row) => row.d === "2026-11-21")).toMatchObject({ goal: 2600, pg: 200 });
    expect(days.find((row) => row.d === "2026-11-26")).toMatchObject({ goal: 2300 });
    // Saving the same goals again adds nothing.
    change({ kcalGoal: 2300 }, "2026-11-27");
    expect(log.goalHistory).toHaveLength(3);
  });

  it("leaves no trace when a goal is set and put back on the same day", () => {
    let log: FoodLog = { entries: [], settings: { proteinGoal: null, kcalOffset: 0 } };
    const set = (next: Partial<FoodSettings>) => {
      const settings = mergeSettings(log.settings, next);
      const goalHistory = nextGoalHistory(log, goalsOf(settings), day);
      log = { entries: [], settings, ...(goalHistory ? { goalHistory } : {}) };
    };
    set({ kcalGoal: 1234, proteinGoal: 99 });
    expect(log.goalHistory).toHaveLength(2);
    set({ kcalGoal: null, proteinGoal: null });
    expect(log.goalHistory).toBeUndefined();
    expect(log.settings).toEqual({ proteinGoal: null, kcalOffset: 0, kcalGoal: null, carbsGoal: null, fatGoal: null });
  });

  it("keeps the history only as far back as the log, with the goal still in force on the first kept day", () => {
    const log: FoodLog = { entries: [], settings: { proteinGoal: null, kcalOffset: 0, kcalGoal: 2000 }, goalHistory: [
      { from: goalsSince, kcal: null, protein: null, carbs: null, fat: null },
      { from: "2024-01-01", kcal: 1800, protein: null, carbs: null, fat: null },
      { from: "2025-01-01", kcal: 1900, protein: null, carbs: null, fat: null },
      { from: "2026-06-01", kcal: 2000, protein: null, carbs: null, fat: null },
    ] };
    const next = nextGoalHistory(log, { kcal: 2100, protein: null, carbs: null, fat: null }, day)!;
    expect(next.map((row) => row.from)).toEqual(["2025-01-01", "2026-06-01", day]);
  });

  it("stores the goals and their history on disk, and an older phone's two fields leave the rest alone", async () => {
    const { food, store } = setup();
    await food.settings({ kcalGoal: 2600, proteinGoal: 200, carbsGoal: 300, fatGoal: 70 });
    expect(store.read().goalHistory).toHaveLength(2);
    // The older phone sends only proteinGoal and kcalOffset.
    await food.settings({ proteinGoal: 180, kcalOffset: 0 });
    expect(store.read().settings).toEqual({ proteinGoal: 180, kcalOffset: 0, kcalGoal: 2600, carbsGoal: 300, fatGoal: 70 });
    // A write after a read keeps the history (it is not dropped by the reader).
    const entry = await food.add({ text: "eggs", source: "phone" });
    await food.edit(entry.id, { items: [egg] });
    expect(store.read().goalHistory).toHaveLength(2);
    expect(store.read().goalHistory!.at(-1)).toMatchObject({ kcal: 2600, protein: 180 });
    expect(food.day().settings.proteinGoal).toBe(180);
  });

  it("reads an old file that has only proteinGoal and kcalOffset", () => {
    fs.writeFileSync(path.join(dir, "food-log.json"), JSON.stringify({ entries: [], settings: { proteinGoal: 150, kcalOffset: -200 } }));
    const { food } = setup();
    const got = food.day();
    expect(got.settings).toEqual({ proteinGoal: 150, kcalOffset: -200, kcalGoal: null, carbsGoal: null, fatGoal: null });
    expect(got).toMatchObject({ goals: { kcal: null, protein: 150, carbs: null, fat: null }, kcalGoal: null, target: null, ring: { state: "none" } });
    expect(food.now()).toMatchObject({ proteinGoal: 150, kcalGoal: null });
  });
});

describe("NavFit's food log: the phone's route", () => {
  async function route() {
    const tokenFile = path.join(dir, "token");
    ensureHealthIngestToken(tokenFile);
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const { food } = setup();
    const r = createFoodRoute(food, tokenFile);
    const ask = (init: { method?: string; query?: string; body?: unknown; auth?: string | null; type?: string }) => r.handle(new Request(`https://bb.example/health/food${init.query ?? ""}`, {
      method: init.method ?? "GET",
      headers: { ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${token}` }), ...(init.body ? { "content-type": init.type ?? "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    }));
    return { ask, food };
  }

  it("refuses a missing or wrong token", async () => {
    const { ask } = await route();
    expect((await ask({ auth: null })).status).toBe(401);
    expect((await ask({ auth: "Bearer wrong" })).status).toBe(401);
  });

  it("answers a day, adds, edits and deletes a meal, and saves settings", async () => {
    const { ask } = await route();
    const empty = await (await ask({})).json() as { ok: boolean; entries: unknown[]; history: unknown[] };
    expect(empty.ok).toBe(true);
    expect(empty.entries).toEqual([]);
    expect(empty.history).toHaveLength(14);

    const added = await ask({ method: "POST", body: { op: "add", text: "porridge", meal: "breakfast", photo: jpeg.toString("base64") } });
    expect(added.status).toBe(200);
    const { entry } = await added.json() as { entry: { id: string; state: string; photo: string; threadId?: string } };
    expect(entry.state).toBe("working");
    expect(entry.photo).toBe(`${entry.id}.jpg`);
    expect(entry.threadId).toBeUndefined();

    expect((await ask({ method: "POST", body: { op: "edit", id: entry.id, items: [egg] } })).status).toBe(200);
    expect((await ask({ method: "POST", body: { op: "settings", proteinGoal: 140, kcalOffset: 0 } })).status).toBe(200);
    const goals = await ask({ method: "POST", body: { op: "settings", kcalGoal: null, carbsGoal: 300, fatGoal: 70 } });
    expect(await goals.json()).toEqual({ ok: true, settings: { proteinGoal: 140, kcalOffset: 0, kcalGoal: null, carbsGoal: 300, fatGoal: 70 } });
    const read = await (await ask({})).json() as { kcalGoal: number; target: number; goals: unknown };
    expect(read).toMatchObject({ kcalGoal: 2390, target: 2390, goals: { kcal: null, protein: 140, carbs: 300, fat: 70 } });
    expect((await ask({ method: "POST", body: { op: "settings", kcalGoal: -5 } })).status).toBe(400);
    expect((await ask({ method: "POST", body: { op: "settings", kcalGoal: 2000, sugarGoal: 10 } })).status).toBe(400);
    expect((await ask({ method: "POST", body: { op: "delete", id: entry.id } })).status).toBe(200);
    expect((await ask({ method: "POST", body: { op: "delete", id: entry.id } })).status).toBe(404);
  });

  it("gives one-line errors for bad requests", async () => {
    const { ask } = await route();
    const say = async (init: Parameters<typeof ask>[0]) => { const res = await ask(init); return [res.status, ((await res.json()) as { error: string }).error]; };
    expect(await say({ query: "?day=yesterday" })).toEqual([400, "day must look like 2026-11-29."]);
    expect((await say({ method: "POST", body: { op: "add", text: "" } }))[0]).toBe(400);
    expect((await say({ method: "POST", body: { op: "eat" } }))[0]).toBe(400);
    expect(await say({ method: "POST", body: { op: "add", text: "x", photo: Buffer.from("GIF89a").toString("base64") } })).toEqual([400, "The photo must be a JPEG."]);
    expect((await say({ method: "POST", body: { op: "add", text: "x" }, type: "text/plain" }))[0]).toBe(415);
    expect((await say({ method: "POST", body: { op: "add", text: "x".repeat(10), photo: "A".repeat(3 * 1024 * 1024) } }))[0]).toBe(413);
  });
});

describe("the bb navfit command", () => {
  it("logs, lists and deletes a meal from any chat", async () => {
    const { food, started } = setup();
    const added = await runNavfit(["food", "add", "chicken", "wrap", "--meal", "lunch"], food);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toMatch(/^Logged food_\w+ \(lunch\)/);
    expect(started).toHaveLength(1);
    const id = /Logged (food_\w+)/.exec(added.stdout!)![1]!;
    const listed = await runNavfit(["food", "list"], food);
    expect(listed.stdout).toContain(`${id}`);
    expect(listed.stdout).toContain("working");
    expect((await runNavfit(["food", "delete", id], food)).stdout).toBe(`Deleted ${id}.\n`);
    expect((await runNavfit(["food", "list"], food)).stdout).toContain("Nothing logged.");
  });

  it("saves the estimating chat's answer from a file in /tmp only", async () => {
    const { food } = setup();
    const entry = await food.add({ text: "eggs", source: "phone" });
    const files: Record<string, string> = { "/tmp/r.json": JSON.stringify({ items: [egg], confidence: "high", note: "One egg." }), "/tmp/bad.json": "{" };
    const readFile = (file: string) => { if (!(file in files)) throw new Error("missing"); return files[file]!; };
    expect((await runNavfit(["food-result", entry.id, "/Users/someone/r.json"], food, { readFile })).stderr).toBe("The result file must be in /tmp.\n");
    expect((await runNavfit(["food-result", entry.id, "/tmp/bad.json"], food, { readFile })).exitCode).toBe(1);
    const ok = await runNavfit(["food-result", entry.id, "/tmp/r.json"], food, { readFile, threadId: `thr_${entry.id}` });
    expect(ok).toEqual({ exitCode: 0, stdout: `Saved 1 items for ${entry.id}: 78 kcal, 6.3 g protein.\n` });
  });

  it("explains its commands and refuses bad options", async () => {
    const { food } = setup();
    expect((await runNavfit([], food)).stderr).toContain("bb navfit food add");
    expect((await runNavfit(["food", "add", "x", "--meal", "brunch"], food)).stderr).toContain("--meal must be");
    expect((await runNavfit(["food", "add", "x", "--at", "soon"], food)).stderr).toContain("--at must be");
    expect((await runNavfit(["food", "list", "today"], food)).exitCode).toBe(1);
  });
});

describe("the widget's feed carries today's food", () => {
  it("adds a food part, and still answers when the food log fails", async () => {
    const tokenFile = path.join(dir, "token");
    ensureHealthIngestToken(tokenFile);
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const ask = (food: () => never | { eaten: number | null; burned: number | null; burnedPartial: boolean; protein: number | null; proteinGoal: number | null }) =>
      createHealthNow({ oura: async () => { throw new Error("offline"); }, apple: () => null, food, tokenFile })
        .handle(new Request("https://bb.example/health/now", { headers: { authorization: "Bearer " + token } }));
    const body = await (await ask(() => ({ eaten: 900, burned: 1500, burnedPartial: true, protein: 60, proteinGoal: 150 }))).json() as { food: unknown };
    expect(body.food).toEqual({ eaten: 900, burned: 1500, burnedPartial: true, protein: 60, proteinGoal: 150 });
    // The real food part: today's goals, what is left and the ring travel on health/now.
    const log: FoodLog = { entries: [], settings: { proteinGoal: 200, kcalOffset: 0, kcalGoal: 2600, carbsGoal: 300, fatGoal: 70 } };
    const real = await (await ask(() => foodNow(log, null, localClock(new Date()).day) as never)).json() as { food: Record<string, unknown> };
    expect(real.food).toMatchObject({ eaten: null, proteinGoal: 200, kcalGoal: 2600, goals: { kcal: 2600, protein: 200, carbs: 300, fat: 70 },
      left: { kcal: 2600, protein: 200, carbs: 300, fat: 70 }, ring: { state: "under", share: 0, over: null } });
    const broken = await ask(() => { throw new Error("disk"); });
    expect(broken.status).toBe(200);
    expect((await broken.json() as { food?: unknown }).food).toBeUndefined();
  });
});
