import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkSummary, createSummary, createSummaryStore, factNumbers, foodFacts, runSummary, summariesForFeed, summaryDue, summaryLimit, summaryPrompt,
  summaryTimeoutMs, type SummaryFacts, type SummaryLog, type SummaryVersion,
} from "../server-summary";

const today = "2026-11-29";
const facts = (change: Partial<SummaryFacts> = {}): SummaryFacts => ({
  day: today,
  recovery: { value: 96, band: "Excellent", coverage: "Based on 5 of 5 signals, ring" },
  parts: [{ signal: "Sleeping heart rate", lastNight: "66 bpm", usual: "73 bpm", effect: "Lifted the score" }],
  week: { count: "This week: 3 nights Good or better, 3 Low or worse, 1 Fair.", lines: ["Sleep: −1h 56m against your usual over 6 nights"] },
  sleep: { asleep: "8h 33m", score: 83 },
  strainSoFar: 20, steps: "4,000", workouts: { count: 0, minutes: 0 }, food: null, morning: null,
  ...change,
});
const good = { title: "A strong night", text: "Recovery is 96 after 8h 33m of sleep, with your sleeping heart rate at 66 against a usual 73. Your week was rougher than normal, so a solid session fits today, and an early night keeps it going." };
const version = (workouts: number, at = "2026-11-29T07:00:00.000Z"): SummaryVersion => ({ at, kind: "morning", title: "t", text: "x", ms: 30_000, workouts });
const log = (change: Partial<SummaryLog> = {}): SummaryLog => ({ days: {}, starts: {}, pending: null, ...change });

describe("NavFit day summary: when one is due", () => {
  it("waits for last night's score, then writes the morning one, then one after each new workout", () => {
    const now = Date.parse("2026-11-29T08:00:00Z");
    expect(summaryDue(log(), facts({ recovery: null }), now)).toBeNull();
    expect(summaryDue(log(), facts(), now)).toBe("morning");
    expect(summaryDue(log({ days: { [today]: [version(0)] } }), facts(), now)).toBeNull();
    expect(summaryDue(log({ days: { [today]: [version(0)] } }), facts({ workouts: { count: 1, minutes: 40 } }), now)).toBe("workout");
    // The workouts already known when the morning one was written never start a second one.
    expect(summaryDue(log({ days: { [today]: [version(1)] } }), facts({ workouts: { count: 1, minutes: 40 } }), now)).toBeNull();
  });

  it("stops at three a day and waits while one is being written", () => {
    const now = Date.parse("2026-11-29T08:00:00Z");
    expect(summaryDue(log({ starts: { [today]: summaryLimit } }), facts(), now)).toBeNull();
    const pending = { id: "p", day: today, kind: "morning" as const, threadId: "t", startedAt: now - 1000, workouts: 0, numbers: [] };
    expect(summaryDue(log({ pending }), facts(), now)).toBeNull();
    expect(summaryDue(log({ pending: { ...pending, startedAt: now - summaryTimeoutMs } }), facts(), now)).toBe("morning");
  });
});

describe("NavFit day summary: the chat's answer", () => {
  const numbers = factNumbers(facts());

  it("takes plain prose that names at least two real numbers", () => {
    expect(numbers).toEqual(expect.arrayContaining(["96", "8", "33", "66", "73", "56"]));
    expect(checkSummary(good, numbers)).toEqual({ title: "A strong night", text: good.text });
  });

  it("refuses emojis, more than 60 words, invented numbers, medical claims and a long title, and says why", () => {
    const problem = (change: Partial<typeof good>) => (checkSummary({ ...good, ...change }, numbers) as { problem?: string }).problem;
    expect(problem({ title: "A strong night \u{1F4AA}" })).toBe("No emojis.");
    expect(problem({ text: good.text + " and so on".repeat(8) })).toMatch(/has 6\d words; keep it to 60 or fewer/);
    expect(problem({ text: good.text + " " + "x".repeat(300) })).toMatch(/420 characters/);
    expect(problem({ text: "Recovery is 12 after 3h of sleep. Rest today and go to bed early tonight, it will help you." })).toMatch(/two of the real numbers/);
    expect(problem({ text: "Recovery is 96 after 8h 33m of sleep. This could be a symptom of something, so see a doctor today." })).toMatch(/medical/);
    expect(problem({ title: "A very long title that goes on and on and on and on" })).toMatch(/3 to 48/);
    expect(problem({ text: "Recovery is 96 after 8h 33m of sleep! A big day for training, so go hard and enjoy it." })).toMatch(/exclamation/);
    expect(checkSummary("text", numbers)).toHaveProperty("problem");
    // Never a weekly score: the word Trend followed by a number is refused.
    expect(problem({ text: "Recovery is 96 after 8h 33m of sleep. The Trend for the last 7 days is still Low at 48, so take it steady today." })).toMatch(/weekly score/);
    expect(problem({ title: "Trend 48, a tired week" })).toMatch(/weekly score/);
    expect(problem({ text: "Recovery is 96 after 8h 33m of sleep, and this week had 3 nights Good or better, so a solid session fits today." })).toBeUndefined();
  });

  it("tells the chat the rules and only the day's numbers", () => {
    const prompt = summaryPrompt("20261129-a", "morning", facts());
    expect(prompt).toContain("at most 60 words");
    expect(prompt).toContain("No medical claims");
    expect(prompt).toContain("no emojis");
    expect(prompt).toContain("British English");
    expect(prompt).toContain("bb navfit summary-result 20261129-a /tmp/navfit-summary-20261129-a.json");
    expect(prompt).toContain('"asleep": "8h 33m"');
    expect(prompt).toContain("Never state a weekly score");
    expect(prompt).toContain("This week: 3 nights Good or better");
    expect(prompt).not.toMatch(/"value": 48|"band": "Low"/);
  });
});

describe("NavFit day summary: food against the user's goals", () => {
  const base = { eaten: 1840, burned: 2950, burnedPartial: true, protein: 80, proteinGoal: 200, carbs: 210, fat: 60 };
  it("gives the goals and what is left, so the words can say what is still to go", () => {
    const food = foodFacts({ ...base, goals: { kcal: 2600, protein: 200, carbs: 300, fat: 70 }, kcalGoal: 2600,
      left: { kcal: 760, protein: 120, carbs: 90, fat: 10 }, ring: { state: "under", share: 71, over: null } });
    expect(food).toEqual({ eatenKcal: 1840, kcalGoal: 2600, kcalLeft: 760, kcalOver: null, burnedKcal: 2950, proteinG: 80, proteinGoalG: 200, proteinLeftG: 120,
      carbsG: 210, carbsGoalG: 300, carbsLeftG: 90, fatG: 60, fatGoalG: 70, fatLeftG: 10 });
    // "120 g of protein still to go" passes the checker: 120 is one of the real numbers.
    expect(factNumbers(facts({ food }))).toContain("120");
    const words = { title: "Room left for protein", text: "Recovery is 96 after 8h 33m of sleep. You have eaten 1,840 of 2,600 kcal, with 120 g of protein still to go, so a protein-rich dinner fits today." };
    expect(checkSummary(words, factNumbers(facts({ food })))).toEqual(words);
  });

  it("says how far over the kcal goal, and never a negative left", () => {
    const food = foodFacts({ ...base, eaten: 3100, goals: { kcal: 2600, protein: 200, carbs: null, fat: null }, kcalGoal: 2600,
      left: { kcal: -500, protein: -20, carbs: null, fat: null }, ring: { state: "over", share: 100, over: 500 } });
    expect(food).toMatchObject({ kcalLeft: 0, kcalOver: 500, proteinLeftG: 0, carbsGoalG: null, carbsLeftG: null });
  });

  it("keeps the goals in the facts before anything is eaten, and leaves food out with no meal and no goal", () => {
    const empty = { ...base, eaten: null, protein: null, carbs: null, fat: null };
    expect(foodFacts({ ...empty, goals: { kcal: 2600, protein: null, carbs: null, fat: null }, kcalGoal: 2600, proteinGoal: null,
      left: { kcal: 2600, protein: null, carbs: null, fat: null }, ring: { state: "under", share: 0, over: null } })).toMatchObject({ eatenKcal: 0, kcalGoal: 2600, kcalLeft: 2600 });
    expect(foodFacts({ ...empty, goals: { kcal: null, protein: null, carbs: null, fat: null }, kcalGoal: null, proteinGoal: null,
      left: { kcal: null, protein: null, carbs: null, fat: null }, ring: { state: "none", share: null, over: null } })).toBeNull();
    expect(foodFacts(null)).toBeNull();
  });
});

describe("NavFit day summary: the store and the three-a-day limit", () => {
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-summary-"));
    const store = createSummaryStore(dir);
    let clock = Date.parse("2026-11-29T07:00:00Z");
    const started: string[] = [];
    const removed: string[] = [];
    const summary = createSummary(store, {
      start: async (id) => { started.push(id); return `thread-${started.length}`; },
      remove: async (id) => { removed.push(id); },
    }, { now: () => clock, later: (fn) => { fn(); return 0; } });
    return { dir, store, summary, started, removed, tick: (ms: number) => { clock += ms; } };
  };

  it("keeps every version of the day owner-only, and never starts more than three chats a day", async () => {
    const { dir, store, summary, started, removed, tick } = setup();
    // Two checks at the same moment start one chat only.
    const [a, b] = await Promise.all([summary.check(facts()), summary.check(facts())]);
    expect([a.started, b.started].filter(Boolean)).toEqual(["morning"]);
    expect(started).toHaveLength(1);
    const first = store.read().pending!;
    tick(42_000);
    // Only the chat that was started may answer.
    await expect(summary.result(first.id, good, "thread-9")).rejects.toThrow(/Only the chat/);
    await expect(summary.result(first.id, { title: "x", text: "y" }, "thread-1")).rejects.toThrow(/3 to 48/);
    const saved = await summary.result(first.id, good, "thread-1");
    expect(saved).toMatchObject({ kind: "morning", title: "A strong night", ms: 42_000, workouts: 0 });
    expect(removed).toEqual(["thread-1"]);
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    expect((await summary.check(facts())).started).toBeNull();

    // A workout arrives: a second one. Another: a third. A fourth workout: nothing more today.
    for (const count of [1, 2]) {
      expect((await summary.check(facts({ workouts: { count, minutes: 30 * count } }))).started).toBe("workout");
      tick(30_000);
      await summary.result(store.read().pending!.id, good);
    }
    const fourth = await summary.check(facts({ workouts: { count: 3, minutes: 90 } }));
    expect(fourth).toEqual({ started: null, reason: "Three summaries already today." });
    expect(summary.day(today).map((v) => v.kind)).toEqual(["morning", "workout", "workout"]);
    expect(started).toHaveLength(3);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("gives up a chat that never answers after five minutes, and it still counts towards the three", async () => {
    const { dir, store, summary, removed, tick } = setup();
    await summary.check(facts());
    tick(summaryTimeoutMs + 1000);
    expect((await summary.check(facts())).started).toBe("morning");
    expect(removed).toEqual(["thread-1"]);
    expect(store.read().starts[today]).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("answers the bb commands: the result from a file in /tmp, the day's versions, and a start by hand", async () => {
    const { dir, store, summary } = setup();
    const run = (argv: string[], threadId?: string) => runSummary(argv, summary, async () => facts(), { threadId, readFile: () => JSON.stringify(good) });
    expect((await run(["summary"]))!.stdout).toBe("No summary for 2026-11-29.\n");
    expect((await run(["summary", "now"]))!.stdout).toMatch(/Started the morning summary/);
    const id = store.read().pending!.id;
    expect((await run(["summary-result", id, "/etc/passwd"], "thread-1"))!.stderr).toMatch(/must be in \/tmp/);
    expect((await run(["summary-result", id, "/tmp/x.json"], "thread-1"))!.stdout).toBe('Saved the summary "A strong night".\n');
    expect((await run(["summary"]))!.stdout).toContain("A strong night");
    expect(await run(["food", "list"])).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("NavFit day summary: withdrawn versions", () => {
  it("withdraws today's shown versions, keeps them on disk marked, hides them everywhere, and writes a new one within the three", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-summary-"));
    const store = createSummaryStore(dir);
    let clock = Date.parse("2026-11-29T07:00:00Z");
    const summary = createSummary(store, { start: async () => "thread-1", remove: async () => {} }, { now: () => clock, later: () => 0 });
    await summary.check(facts());
    await summary.result(store.read().pending!.id, { ...good, title: "The old one" });
    clock += 60_000;
    const redone = await summary.redo(facts());
    expect(redone).toMatchObject({ withdrawn: 1, started: "morning" });
    // Withdrawn: still on disk, never shown.
    expect(store.read().days[today]![0]).toMatchObject({ title: "The old one", withdrawn: "2026-11-29T07:01:00.000Z" });
    expect(summary.day(today)).toEqual([]);
    expect(summary.all()).toEqual({});
    await summary.result(store.read().pending!.id, good);
    expect(summary.day(today).map((v) => v.title)).toEqual(["A strong night"]);
    expect(summariesForFeed(store.read().days, today)[today]!.map((v) => v.h)).toEqual(["A strong night"]);
    expect(store.read().starts[today]).toBe(2);
    expect(store.read().days[today]).toHaveLength(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("NavFit day summary: the feeds", () => {
  it("sends the latest version of each of the last 7 days, and all of today's", () => {
    const days = {
      "2026-11-21": [version(0, "2026-11-21T07:00:00Z")],
      "2026-11-27": [version(0, "2026-11-27T07:00:00Z"), { ...version(1, "2026-11-27T18:00:00Z"), kind: "workout" as const, title: "later" }],
      [today]: [version(0, "2026-11-29T07:00:00Z"), { ...version(1, "2026-11-29T12:00:00Z"), kind: "workout" as const }],
    };
    const out = summariesForFeed(days, today);
    expect(Object.keys(out).sort()).toEqual(["2026-11-27", today]);
    expect(out["2026-11-27"]).toEqual([{ h: "later", x: "x", a: "2026-11-27T18:00:00Z", k: "w" }]);
    expect(out[today]!.map((v) => v.k ?? "m")).toEqual(["m", "w"]);
  });
});
