// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localDateKey } from "../health-data";
import { dayKeys, shiftDay } from "../src/health-view";
import { createRecovery, recoveryNights } from "../server-recovery";
import { createScores } from "../navfit-scores";

const today = localDateKey(Date.now());
const days = dayKeys(today, 40);
// Day i (0 is the oldest of 40): scores that differ every day, so a wrong day shows as a wrong number.
// Time stressed is 0 today and over an hour on every earlier day: today's figure is a part day, not a 30-day low.
const oura = {
  status: "ready" as const, checkedAt: new Date().toISOString(), message: null,
  days: days.map((day, i) => ({ day, sleep: 40 + i, readiness: 50 + i, activity: 99, steps: 4000, sleepSeconds: 20_000 + i * 60, hrv: 30 + i, restingHeartRate: 60, stressSeconds: i === 39 ? 0 : 3600 + i * 60 })),
};
const blank = { watchSteps: null, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null, heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null };
const apple = {
  importedAt: new Date().toISOString(),
  days: [
    { ...blank, day: shiftDay(today, -5), weightKg: 88.1, bodyFatPercent: 15.8 },
    { ...blank, day: shiftDay(today, -1), watchSteps: 5000, workoutMinutes: 30, workoutCount: 1 },
    { ...blank, day: today, watchSteps: 1000 },
  ],
};
const calls = vi.hoisted(() => ({ fail: false, food: null as unknown, summaries: null as unknown, workouts: null as unknown }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  return { ...actual, useRpc: () => ({ call: async (name: string) => {
    if (calls.fail) throw new Error("offline");
    return name === "oura_home" ? oura : name === "apple_health_home" ? apple : name === "food_day" ? calls.food : name === "navfit_summaries" ? calls.summaries : name === "navfit_workouts" ? calls.workouts : null;
  } }) };
});

import { OuraCard } from "../src/oura-card";
import { PLACE_KEY } from "../src/navfit-food-view";

const importedNow = apple.importedAt;
afterEach(() => { cleanup(); globalThis.localStorage?.removeItem?.(PLACE_KEY); calls.fail = false; calls.food = null; calls.summaries = null; calls.workouts = null; apple.importedAt = importedNow; });
const ring = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}: `) });
/** NavFit's Sleep s1 for a day of the fixture, worked out by the same shared code the card uses. */
const sleepOf = (day: string) => createScores({ oura: oura.days as never, apple: apple.days as never, steps: () => null }).sleep(day)?.value ?? null;
/** The line under the rings names Oura's own sleep score: a different number on every day of the fixture, so it shows the day. */
const ouraLine = () => document.querySelector('[data-nav-part="health-ring-sources"]')!.textContent ?? "";
const shown = async () => { render(<OuraCard />); await waitFor(() => ring("Recovery")); await waitFor(() => screen.getByRole("button", { name: /^Weight: / })); };

describe("Health card", () => {
  it("shows the day's written summary under the rings, cut to four lines, with the earlier ones behind More, and nothing without one", async () => {
    await shown();
    expect(document.querySelector('[data-nav-part="health-summary"]')).toBeNull();
    cleanup();
    calls.summaries = { [today]: [
      { h: "A strong night", x: "Recovery is 96 after 8h 33m of sleep.", a: "2026-11-29T07:01:00.000Z" },
      { h: "A good session", x: "Strain is 52 after 45 minutes of training, so an early night keeps it going.", a: "2026-11-29T13:20:00.000Z", k: "w" },
    ] };
    await shown();
    const card = await waitFor(() => document.querySelector('[data-nav-part="health-summary"]')!);
    expect(card.querySelector("h4")!.textContent).toBe("A good session");
    expect(card.querySelector("p")!.className).toContain("line-clamp-4");
    expect(card.querySelector('[data-nav-part="health-summary-earlier"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(card.querySelector('[data-nav-part="health-summary-earlier"]')!.textContent).toContain("A strong night");
    expect(card.textContent).toContain("after a workout");
  });

  it("shows today's food against the user's goals, macros in their own tones, burned as one quiet line, and lists the meals", async () => {
    const entry = (id: string, meal: string, state: string, items: Array<{ name: string; kcal: number; protein: number }>, text = "") => ({
      id, day: today, time: new Date().toISOString(), meal, text, photo: null, state, confidence: "medium", note: null, reason: null, source: "phone", createdAt: new Date().toISOString(),
      items: items.map((item) => ({ ...item, grams: 100, carbs: 0, fat: 0 })),
      totals: { kcal: items.reduce((t, i) => t + i.kcal, 0), protein: items.reduce((t, i) => t + i.protein, 0), carbs: 0, fat: 0 },
    });
    const goals = { kcal: 2600, protein: 200, carbs: 300, fat: 70 };
    const day = (eaten: number | null) => ({ d: today, eaten, burned: 2950, protein: 80, carbs: 210, fat: 60, goal: 2600, pg: 200, cg: 300, fg: 70 });
    calls.food = {
      ok: true, day: today, today, burned: 2950, burnedPartial: true, activeKcal: 600, restingKcal: 2350, target: 2600,
      settings: { proteinGoal: 200, kcalOffset: 0, kcalGoal: 2600, carbsGoal: 300, fatGoal: 70 }, goals, kcalGoal: 2600, macroKcal: 2630,
      left: { kcal: 760, protein: 120, carbs: 90, fat: 10 }, ring: { state: "under", share: 71, over: null }, history: [day(1840)],
      totals: { kcal: 1840, protein: 80, carbs: 210, fat: 60 },
      entries: [entry("food_a", "breakfast", "ready", [{ name: "boiled egg", kcal: 156, protein: 12.5 }, { name: "buttered toast", kcal: 140, protein: 3.5 }]), entry("food_b", "lunch", "working", [], "chicken wrap")],
    };
    await shown();
    const line = await waitFor(() => document.querySelector('[data-nav-part="health-food"]')!);
    expect(line.textContent).toContain("Food 1,840 of 2,600 kcal, 760 left");
    expect(line.querySelector('[data-nav-part="health-food-protein"]')!.textContent).toBe("Protein80 of 200 g, 120 left");
    expect(line.querySelector('[data-nav-part="health-food-carbs"]')!.textContent).toBe("Carbs210 of 300 g, 90 left");
    expect(line.querySelector('[data-nav-part="health-food-fat"]')!.textContent).toBe("Fat60 of 70 g, 10 left");
    expect(line.querySelector('[data-nav-part="health-food-burned"]')!.textContent).toBe("Burned today: 2,950 kcal so far");
    expect(line.textContent).not.toContain("of 2,950");
    expect(line.textContent).toContain("Meals today (2)");
    expect(line.textContent).toContain("boiled egg, buttered toast");
    expect(line.textContent).toContain("working it out");
    // The ring: eaten against the goal.
    // The Food ring is a button that opens the Food place.
    const food = () => ring("Food");
    expect(food().getAttribute("aria-label")).toBe("Food: 71 out of 100. Open Food.");
    expect(food().textContent).toContain("760 kcal left");
    expect(document.body.textContent).toContain("Food is eaten against your goal");

    // Over goal: full, in the second tone, with how far over.
    cleanup();
    calls.food = { ...(calls.food as object), totals: { kcal: 3100, protein: 80, carbs: 210, fat: 60 }, left: { kcal: -500, protein: 120, carbs: 90, fat: 10 },
      ring: { state: "over", share: 100, over: 500 }, history: [day(3100)] };
    await shown();
    await waitFor(() => food());
    expect(food().getAttribute("aria-label")).toBe("Food: 100 out of 100. Open Food.");
    expect(food().textContent).toContain("Over by 500 kcal");
    expect(document.querySelector('[data-nav-part="health-food"]')!.textContent).toContain("over by 500");

    // No goal: no ring value and no burned yardstick.
    cleanup();
    calls.food = { ...(calls.food as object), settings: { proteinGoal: null, kcalOffset: 0 }, goals: { kcal: null, protein: null, carbs: null, fat: null }, kcalGoal: null, target: null,
      left: { kcal: null, protein: null, carbs: null, fat: null }, ring: { state: "none", share: null, over: null },
      history: [{ ...day(1840), goal: null, pg: null, cg: null, fg: null }] };
    await shown();
    await waitFor(() => food());
    expect(food().getAttribute("aria-label")).toBe("Food: no reading. Open Food.");
    expect(food().textContent).toContain("No goal set");
    expect(document.querySelector('[data-nav-part="health-food"]')!.textContent).toContain("no kcal goal set");

    // A day older than the 14 days the card holds: an empty ring, and never "No goal set".
    cleanup();
    calls.food = { ...(calls.food as object), history: [{ ...day(1840), d: shiftDay(today, -1) }] };
    await shown();
    await waitFor(() => food());
    expect(food().getAttribute("aria-label")).toBe("Food: no reading. Open Food.");
    expect(food().textContent).toBe("–Food");
  });

  it("shows today's rating from NavFit as one quiet line, and nothing on a day without one", async () => {
    await shown();
    expect(document.querySelector('[data-nav-part="health-feel"]')).toBeNull();
    cleanup();
    const todayRow = apple.days.at(-1)! as Record<string, unknown>;
    todayRow.feel = 4;
    todayRow.tags = ["travel", "alcohol"];
    todayRow.drinks = 2;
    try {
      await shown();
      const line = await waitFor(() => document.querySelector('[data-nav-part="health-feel"]')!);
      expect(line.textContent).toBe("Feel today: 4 of 5 (3 is a usual morning) · Last night: Travel, Alcohol (2)");
    } finally {
      delete todayRow.feel;
      delete todayRow.tags;
      delete todayRow.drinks;
    }
  });

  it("leads the Recovery ring with NavFit's v2 last night once there are enough nights, with Oura's readiness and the 7-day Trend as quiet lines", async () => {
    const kept = oura.days;
    const jitter = (i: number, salt: number) => (((i * 2_654_435_761 + salt * 40_503) >>> 0) % 2001) / 1000 - 1;
    oura.days = kept.map((row, i) => ({ ...row, readiness: 50, hrv: 30 * Math.exp(0.15 * jitter(i, 2)),
      night: { averageHeartRate: 60 + 2 * jitter(i, 3), breathing: 15 + 0.3 * jitter(i, 4), temperatureDeviation: 0.15 * jitter(i, 5) } })) as typeof kept;
    try {
      await shown();
      const expected = createRecovery(recoveryNights(oura.days as never, apple.days as never)).lastNight(today)!;
      expect(expected.display).not.toBeNull();
      expect(ring("Recovery").getAttribute("aria-label")).toContain(`${expected.display} out of 100`);
      expect(document.body.textContent).toContain("NavFit, last night");
      const lines = await waitFor(() => document.querySelector('[data-nav-part="health-recovery-navfit"]')!);
      expect(lines.textContent).toContain("Oura readiness 50 (Oura, two weeks)");
      expect(lines.textContent).toMatch(/^Recovery (Excellent|Good|Fair|Low|Very low) · NavFit, last night/);
      expect(lines.textContent).not.toMatch(/usual/);
      // Each ring carries its name and one "Built from" line (contract CONTRACT_v1); the rest sits in the lines under them.
      expect(ring("Recovery").textContent).toContain("Built from Oura ring");
      expect(ring("Recovery").textContent).not.toMatch(/NavFit/);
      expect(ouraLine()).toContain("Sleep and Strain are NavFit’s own");
      // The week as a count of the nightly bands; no weekly score anywhere on the card.
      expect(document.querySelector('[data-nav-part="health-recovery-week"]')!.textContent).toMatch(/^This week: \d+ nights? /);
      expect(document.querySelector('[data-nav-part="health-recovery-trend"]')).toBeNull();
      expect(document.body.textContent).not.toMatch(/Your last 7 days|Trend/);
    } finally {
      oura.days = kept;
    }
  });

  it("when last night has no NavFit score, shows the latest NavFit score of the week with its date, never Oura's number", async () => {
    const kept = oura.days;
    const jitter = (i: number, salt: number) => (((i * 2_654_435_761 + salt * 40_503) >>> 0) % 2001) / 1000 - 1;
    oura.days = kept.map((row, i) => (row.day === today ? { ...row, readiness: 50, hrv: null, night: undefined, sleepSeconds: null }
      : { ...row, readiness: 50, hrv: 30 * Math.exp(0.15 * jitter(i, 2)),
        night: { averageHeartRate: 60 + 2 * jitter(i, 3), breathing: 15 + 0.3 * jitter(i, 4), temperatureDeviation: 0.15 * jitter(i, 5) } })) as typeof kept;
    try {
      const calc = createRecovery(recoveryNights(oura.days as never, apple.days as never));
      expect(calc.lastNight(today)?.display ?? null).toBeNull();
      const yesterday = calc.lastNight(shiftDay(today, -1))!.display!;
      await shown();
      expect(ring("Recovery").getAttribute("aria-label")).toContain(`${yesterday} out of 100`);
      const line = await waitFor(() => document.querySelector('[data-nav-part="health-recovery-standin"]')!);
      expect(line.textContent).toMatch(new RegExp(`^Recovery ${yesterday} is from \\w{3} \\d{1,2} \\w{3}: last night had too little data`));
      expect(line.textContent).toContain("Oura readiness 50 (Oura, two weeks)");
    } finally {
      oura.days = kept;
    }
  });

  it("leaves the food line out when there is no food log", async () => {
    await shown();
    expect(document.querySelector('[data-nav-part="health-food"]')).toBeNull();
  });

  it("shows the three rings for today, with Strain worked from steps and workouts", async () => {
    await shown();
    // No NavFit score in this fixture: the Recovery ring stays empty and never shows Oura's readiness (89).
    expect(ring("Recovery").getAttribute("aria-label")).toContain("no reading");
    // Sleep is NavFit's s1 now; Oura's own score (79) is named in the line under the rings.
    expect(ring("Sleep").getAttribute("aria-label")).toContain(`${sleepOf(today)} out of 100`);
    expect(ouraLine()).toContain("Oura sleep score 79");
    expect(ring("Sleep").textContent).toContain("Built from Oura ring");
    // The export was made today, so its 1,000 Watch steps are a part day: Oura's 4,000 is the fuller count. Never Oura's score of 99.
    expect(ring("Strain").getAttribute("aria-label")).toContain("20 out of 100");
    expect(screen.getByRole("button", { name: /^Steps: / }).getAttribute("aria-label")).toContain("4,000");
    expect(screen.getByText("Today so far")).toBeTruthy();
  });

  it("prefers the Watch for steps on every day the export covers in full", async () => {
    apple.importedAt = new Date(Date.now() + 86_400_000).toISOString(); // as if the export were made tomorrow: today is a full day in it
    await shown();
    expect(screen.getByRole("button", { name: /^Steps: / }).getAttribute("aria-label")).toContain("1,000");
    expect(ring("Strain").getAttribute("aria-label")).toContain("5 out of 100");
  });

  it("flicks back and forward one day, and the rings follow", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    expect(ouraLine()).toContain("Oura sleep score 78");
    expect(ring("Sleep").getAttribute("aria-label")).toContain(`${sleepOf(shiftDay(today, -1))} out of 100`);
    expect(ring("Strain").getAttribute("aria-label")).toContain("50 out of 100"); // 5,000 steps and a 30 minute workout (v1: no Watch heart rate)
    expect(screen.queryByText("Today so far")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(ouraLine()).toContain("Oura sleep score 79");
    expect((screen.getByRole("button", { name: "Next day" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the chosen day on the seven-day strip while flicking past its edge", async () => {
    await shown();
    for (let i = 0; i < 9; i++) fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    const strip = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-day]"));
    expect(strip).toHaveLength(7);
    expect(strip.filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.dataset.day)).toEqual([shiftDay(today, -9)]);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(ouraLine()).toContain("Oura sleep score 79");
  });

  it("offers a week, 30 days, 90 days and a year, and steps back by that length", async () => {
    await shown();
    for (const label of ["Week", "30 days", "90 days", "1 year"]) expect(screen.getByRole("button", { name: label })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    // Recovery is NavFit's own number only: days without one are gaps, never Oura's readiness on NavFit's scale.
    expect(screen.getByText(/No recovery readings from/)).toBeTruthy();
    // The Sleep ring opens the Sleep place, which carries the Sleep trend and keeps the range.
    fireEvent.click(ring("Sleep"));
    expect(document.querySelector('[data-nav-part="health-sleep-place"]')).toBeTruthy();
    expect(screen.getByText(/7 of 7 days with readings/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back a week" }));
    expect(document.querySelector('[data-nav-part="health-sleep-place"]')!.textContent).toContain("Oura sleep score 72"); // seven days earlier
    expect(screen.getByRole("img", { name: /^Sleep: / }).getAttribute("aria-label")).toContain(`${sleepOf(shiftDay(today, -7))} out of 100`);
    fireEvent.click(screen.getByRole("button", { name: "Back to Overview" }));
    fireEvent.click(screen.getByRole("button", { name: "1 year" }));
    expect(screen.getByText(/33 of 358 days with readings/)).toBeTruthy(); // the window stops at the first day BB holds
  });

  it("carries a body reading forward with its date, and shows the trend of a tile that is pressed", async () => {
    await shown();
    const weight = screen.getByRole("button", { name: /^Weight: / });
    expect(weight.getAttribute("aria-label")).toContain("88.1 kg");
    expect(weight.textContent).toContain("Apple Health");
    expect(screen.getByRole("button", { name: /^Body fat: / }).getAttribute("aria-label")).toContain("15.8 %");
    fireEvent.click(weight);
    expect(screen.getByRole("heading", { name: "Weight trend" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Workout duration: / }).getAttribute("aria-label")).toContain("No workout");
  });

  it("flicks with the arrow keys and with a sideways swipe, and ignores a vertical scroll", async () => {
    await shown();
    const strip = screen.getByRole("group", { name: /Choose a day/ });
    fireEvent.keyDown(strip, { key: "ArrowLeft" });
    expect(ouraLine()).toContain("Oura sleep score 78");
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(ouraLine()).toContain("Oura sleep score 79");
    const area = document.querySelector<HTMLElement>('[data-nav-part="health-day"]')!;
    const swipe = (fromX: number, toX: number, toY = 100) => {
      fireEvent.touchStart(area, { touches: [{ clientX: fromX, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ clientX: toX, clientY: toY }] });
    };
    swipe(100, 220); // finger moves right: the day before
    expect(ouraLine()).toContain("Oura sleep score 78");
    swipe(220, 100); // finger moves left: the day after
    expect(ouraLine()).toContain("Oura sleep score 79");
    swipe(100, 160, 400); // mostly downward: a scroll, not a flick
    expect(ouraLine()).toContain("Oura sleep score 79");
  });

  it("on the Home page, folds each group to one line and remembers what is opened by hand", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    const header = (title: RegExp) => screen.getAllByRole("button").find((b) => b.getAttribute("aria-expanded") !== null && title.test(b.textContent ?? ""))!;
    render(<OuraCard collapsible />);
    await waitFor(() => ring("Recovery"));
    await waitFor(() => expect(header(/Body and fitness/)).toBeTruthy());
    // Sleep and recovery starts open. Body and fitness has nothing at a 30-day edge today, so it starts as one line.
    expect(header(/Sleep and recovery/).getAttribute("aria-expanded")).toBe("true");
    expect(header(/Body and fitness/).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /^Weight: / })).toBeNull();
    expect(header(/Body and fitness/).textContent).toContain("Weight 88.1 kg");
    fireEvent.click(header(/Body and fitness/));
    expect(screen.getByRole("button", { name: /^Weight: / })).toBeTruthy();
    expect(JSON.parse(kept.get("nav-skin:health-groups") ?? "{}")).toMatchObject({ body: true });
    cleanup();
    // The next visit keeps it open.
    render(<OuraCard collapsible />);
    await waitFor(() => screen.getByRole("button", { name: /^Weight: / }));
    vi.unstubAllGlobals();
  });

  it("gives no low or high to a total that is still growing today, and does on a finished day", async () => {
    await shown();
    const tile = (name: RegExp) => screen.getByRole("button", { name });
    expect(tile(/^Time stressed: /).textContent).toContain("So far today");
    expect(tile(/^Time stressed: /).textContent).not.toContain("30-day");
    expect(tile(/^Steps: /).textContent).toContain("So far today");
    expect(tile(/^Sleep duration: /).textContent).toContain("30-day high"); // a finished night, the longest of the 30
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    expect(tile(/^Time stressed: /).textContent).toContain("30-day high"); // yesterday is complete, so it counts
  });

  it("switches to the short view: small rings with the usual score, chips for each group, and its own open groups", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    const stored = () => JSON.parse(kept.get("nav-skin:health-groups") ?? "{}") as Record<string, boolean>;
    const header = (title: RegExp) => screen.getAllByRole("button").find((b) => b.getAttribute("aria-expanded") !== null && title.test(b.textContent ?? ""))!;
    render(<OuraCard collapsible />);
    await waitFor(() => ring("Recovery"));
    await waitFor(() => expect(header(/Body and fitness/)).toBeTruthy());
    expect(header(/Activity/).getAttribute("aria-expanded")).toBe("false"); // today's steps are a part day, so nothing moved there
    fireEvent.click(header(/Body and fitness/)); // opened by hand in the full view
    fireEvent.click(screen.getByRole("button", { name: "Short" }));
    expect(stored()).toMatchObject({ __short: true, body: true });

    const small = Array.from(document.querySelectorAll('[data-nav-part="health-short-ring"]')).map((node) => node.getAttribute("aria-label"));
    expect(small).toHaveLength(3);
    expect(small[1]).toMatch(/^Recovery: no reading/);
    expect(small[2]).toMatch(new RegExp(`^Sleep: ${sleepOf(today)} out of 100, usual \\d+$`));
    expect(screen.queryByRole("button", { name: /^Recovery: / })).toBeNull(); // the large rings are gone, not hidden
    expect(document.querySelectorAll("button[data-day]")).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "Previous day" })).toHaveLength(1);

    // Every group is a line of chips, whatever was open in the full view. What moved comes first; a part day says "so far".
    for (const title of [/Sleep and recovery/, /Activity/, /Body and fitness/]) expect(header(title).getAttribute("aria-expanded")).toBe("false");
    const recovery = header(/Sleep and recovery/).textContent ?? "";
    expect(recovery).toContain("2 moved");
    expect(recovery).toMatch(/Sleep 6h 12m\s*↑ high/);
    expect(recovery).toMatch(/Time stressed 0h 0m\s*so far/);
    expect(header(/Body and fitness/).textContent).toContain("Weight 88.1 kg");

    fireEvent.click(header(/Activity/));
    expect(stored()).toMatchObject({ "short:activity": true });
    expect(stored().activity).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: /^Steps: / })); // a tile in the short view opens its trend in the full view
    expect(ring("Recovery")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Steps trend" })).toBeTruthy();
    expect(stored().__short).toBe(false);
    vi.unstubAllGlobals();
  });

  it("shows the last three NavFit workouts, nothing without one, and adds an unmatched session's minutes to Strain", async () => {
    await shown();
    expect(document.querySelector('[data-nav-part="health-workouts"]')).toBeNull();
    // Today's steps: the higher of the Watch (1,000) and Oura (4,000) on the import's part day, so Strain is 20.
    expect(ring("Strain").getAttribute("aria-label")).toMatch(/^Strain: 20 /);
    cleanup();
    const row = (id: string, day: string, label: string, name: string, sets: number, kg: number) => ({ id, day, label, name, sets, kg, effort: 7, minutes: 60, running: false, matched: false });
    calls.workouts = {
      sessions: [row("s1", today, "Today", "Chest and triceps", 4, 1360), row("s2", shiftDay(today, -2), "Fri 27 Nov", "Legs", 12, 5432.5), row("s3", shiftDay(today, -4), "Wed 25 Nov", "Pull", 1, 40)],
      minutes: { [today]: 60 },
    };
    await shown();
    const group = await waitFor(() => document.querySelector('[data-nav-part="health-workouts"]')!);
    expect(group.textContent).toContain("the last three in NavFit");
    expect([...group.querySelectorAll('[data-nav-part="health-workout"]')].map((li) => li.textContent)).toEqual([
      "TodayChest and triceps4 sets, 1,360 kg", "Fri 27 NovLegs12 sets, 5,432.5 kg", "Wed 25 NovPull1 set, 40 kg",
    ]);
    // 60 NavFit minutes fill the workout half: 20 + 50.
    await waitFor(() => expect(ring("Strain").getAttribute("aria-label")).toMatch(/^Strain: 70 /));
  });

  it("says so when Oura cannot load", async () => {
    calls.fail = true;
    render(<OuraCard />);
    await waitFor(() => screen.getByText("BB could not load Oura. It will retry shortly."));
  });
});
