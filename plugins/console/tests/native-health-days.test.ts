import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureHealthIngestToken } from "../server-health-ingest";
import { askedDays, clockMinutes, createHealthDays, healthDays, healthMeasures, ouraPartList } from "../server-health-days";
import type { AppleHealthDay, AppleHealthSnapshot } from "../health-data";
import { dayKeys } from "../src/health-view";

const blank = (day: string): AppleHealthDay => ({
  day, watchSteps: null, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null,
  heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null,
});
const ouraDay = (day: string, extra: Record<string, unknown> = {}) => ({ day, sleep: null, readiness: null, activity: null, steps: null, sleepSeconds: null, hrv: null, restingHeartRate: null, stressSeconds: null, ...extra });
const oura = (days: ReturnType<typeof ouraDay>[]) => ({ status: "ready" as const, checkedAt: "2026-11-28T08:00:00.000Z", message: null, days });
const apple = (days: AppleHealthDay[], importedAt = "2026-11-30T09:00:00.000Z"): AppleHealthSnapshot => ({ importedAt, days });
const today = "2026-11-28";

describe("the NavFit app's day-history feed", () => {
  it("gives one row per day, oldest first, with the three scores and each reading's text and source", () => {
    const answer = healthDays(
      oura([ouraDay("2026-11-27", { readiness: 64, sleep: 70, sleepSeconds: 27_000, hrv: 40 }), ouraDay(today, { readiness: 71, sleep: 80, steps: 600 })]),
      apple([{ ...blank("2026-11-13"), weightKg: 88.05 }, { ...blank(today), watchSteps: 5000, workoutMinutes: 30 }]),
      today, 3,
    );
    expect(answer.days.map((row) => row.d)).toEqual(["2026-11-26", "2026-11-27", today]);
    expect(answer.today).toBe(today);
    const [empty, yesterday, now] = answer.days;
    expect(empty).toEqual({ d: "2026-11-26", st: null, re: null, sl: null, m: {} });
    expect([yesterday!.re, yesterday!.sl]).toEqual([64, 70]);
    expect(yesterday!.m.sleepLength).toMatchObject({ v: 27_000, t: "7h 30m", s: "O" });
    expect(yesterday!.m.overnightHrv).toMatchObject({ t: "40 ms", s: "O" });
    // Strain: half of the steps half (5,000 of 10,000) plus half of the workout half (30 of 60 minutes).
    expect([now!.st, now!.re, now!.sl]).toEqual([50, 71, 80]);
    expect(now!.m.steps).toMatchObject({ v: 5000, t: "5,000", s: "W", so: true });
    expect(now!.m.workoutMinutes).toMatchObject({ t: "30 min", s: "H", so: true });
    // A now-and-then reading stays on the day it was taken; the phone carries it forward.
    expect(now!.m.weight).toBeUndefined();
  });

  it("describes every measure once, with what the phone needs to draw it", () => {
    const answer = healthDays(null, null, today, 1);
    expect(answer.measures).toBe(healthMeasures);
    expect(answer.measures.map((m) => m.key)).toEqual([
      "sleepLength", "overnightHrv", "lowestHeartRate", "stress", "watchHrv", "watchRestingHeartRate",
      "steps", "workoutMinutes", "ouraActivity", "vo2Max", "heartRateRecovery", "weight", "bodyFat", "leanMass",
    ]);
    const weight = answer.measures.find((m) => m.key === "weight")!;
    expect(weight).toMatchObject({ group: "body", unit: "kg", taken: "sometimes", colour: "blue", joins: true, format: "tenth" });
    expect(answer.measures.find((m) => m.key === "workoutMinutes")).toMatchObject({ taken: "daily", joins: true, none: "No workout" });
    expect(answer.measures.find((m) => m.key === "ouraActivity")).toMatchObject({ score: true });
    expect(answer.measures.find((m) => m.key === "stress")).toMatchObject({ colour: "gold", format: "duration" });
    expect(answer.scores.map((s) => [s.key, s.colour])).toEqual([["strain", "green"], ["recovery", "violet"], ["sleep", "blue"]]);
    expect(answer.sources).toEqual({ O: "Oura", W: "Apple Watch", H: "Apple Health" });
    expect(answer.groups.map((g) => g.title)).toEqual(["Sleep and recovery", "Activity", "Body and fitness"]);
  });

  it("places each reading against its own last 30 days, even before the first day asked for, but never today's growing totals", () => {
    const month = dayKeys(today, 40);
    // HRV climbs 30, 31, 32 ... so the last day is a 30-day high; steps climb too, but today's are a part day.
    const answer = healthDays(
      oura(month.map((day, i) => ouraDay(day, { hrv: 30 + i }))),
      apple(month.map((day, i) => ({ ...blank(day), watchSteps: 1000 + 100 * i }))),
      today, 7,
    );
    expect(answer.days).toHaveLength(7);
    const last = answer.days.at(-1)!;
    expect(last.m.overnightHrv).toMatchObject({ p: "high", g: 1 });
    expect(last.m.steps!.p).toBeUndefined();
    expect(last.m.steps!.so).toBe(true);
    // Yesterday's steps are a whole day, and the highest of their 30.
    expect(answer.days.at(-2)!.m.steps!.p).toBe("high");
  });

  it("takes the higher step count on the day of the last upload", () => {
    const answer = healthDays(oura([ouraDay(today, { steps: 4000 })]), apple([{ ...blank(today), watchSteps: 1000 }], "2026-11-28T10:00:00.000Z"), today, 1);
    expect(answer.days[0]!.m.steps).toMatchObject({ v: 4000, s: "O" });
    expect(answer.days[0]!.st).toBe(20);
  });

  it("keeps a full year with every measure under 400 KB", () => {
    const year = dayKeys(today, 365 + 29);
    const wobble = (i: number, base: number, size: number) => base + ((i * 37) % 17) * size;
    const answer = healthDays(
      oura(year.map((day, i) => ouraDay(day, {
        readiness: wobble(i, 60, 2), sleep: wobble(i, 65, 2), activity: wobble(i, 70, 1.5), steps: wobble(i, 4000, 433),
        sleepSeconds: wobble(i, 21_600, 613), hrv: wobble(i, 30, 1.7), restingHeartRate: wobble(i, 52, 0.7), stressSeconds: wobble(i, 1800, 211),
      }))),
      apple(year.slice(-365).map((day, i) => ({
        day, watchSteps: wobble(i, 3000, 517), watchSleepSeconds: wobble(i, 20_000, 701), watchHrv: wobble(i, 35, 1.3),
        watchRestingHeartRate: wobble(i, 55, 0.9), vo2Max: wobble(i, 38, 0.21), heartRateRecovery: wobble(i, 20, 0.6),
        weightKg: wobble(i, 86, 0.19), bodyFatPercent: wobble(i, 15, 0.17), leanMassKg: wobble(i, 72, 0.13),
        workoutMinutes: wobble(i, 20, 3.3), workoutCount: 1,
      }))),
      today, 365,
    );
    expect(answer.days).toHaveLength(365);
    expect(Object.keys(answer.days.at(-2)!.m)).toHaveLength(14);
    const size = JSON.stringify(answer).length;
    console.info(`a full year is ${size} bytes`);
    expect(size).toBeLessThan(400_000);
  });

  it("carries Oura's part scores and the night's detail with short keys, and leaves them out of days without", () => {
    const answer = healthDays(
      oura([
        ouraDay("2026-11-27"),
        ouraDay(today, {
          readiness: 71, readinessParts: { previous_night: 80, hrv_balance: 74.4, sleep_regularity: 90, something_new: 50 },
          sleepParts: { deep_sleep: 99, rem_sleep: 64 },
          night: { bedStart: "2026-11-27T23:41:12+01:00", bedEnd: "2026-11-28T07:12:40+01:00", inBedSeconds: 27088.4, latencySeconds: 540, remSeconds: 6000, breathing: 14.625 },
        }),
      ]),
      apple([
        { ...blank("2026-11-27"), feel: 3, tags: ["travel"], drinks: 4 },
        { ...blank(today), watchSteps: 5000, feel: 4, tags: ["alcohol", "lateMeal"], drinks: 0, feelAt: "2026-11-28T07:40:00+01:00", feelAfterScore: false },
      ]),
      today, 2,
    );
    const [before, last] = answer.days;
    // Drinks are left out once Alcohol is switched off.
    expect(before).toEqual({ d: "2026-11-27", st: null, re: null, sl: null, m: {}, f: 3, tg: ["travel"] });
    // In the order of `parts`: previous night, sleep balance, HRV balance ... sleep regularity last; a part Oura did not give is null.
    expect(last!.rp).toEqual([80, null, 74, null, null, null, null, null, 90]);
    // Total sleep, efficiency, restfulness, REM, deep: nothing after deep, so the list stops there.
    expect(last!.sp).toEqual([null, null, null, 64, 99]);
    expect(last!.n).toEqual({ bs: -19, be: 432, ib: 451, la: 9, rm: 100, br: 14.6 });
    expect([last!.f, last!.tg, last!.dr, last!.fa, last!.fs]).toEqual([4, ["alcohol", "lateMeal"], 0, "2026-11-28T07:40:00+01:00", false]);
    // Each short key is spelt out once at the top.
    expect(answer.parts).toBe(ouraPartList);
    expect(answer.parts.filter((part) => part.of === "readiness")).toHaveLength(9);
    expect(answer.nightKeys.bs).toContain("minutes from midnight");
    expect(answer.tags).toEqual({ alcohol: "Alcohol", lateMeal: "Late meal", ill: "Ill", travel: "Travel" });
  });

  it("writes a bedtime as minutes from the midnight that starts the night's day", () => {
    expect(clockMinutes("2026-11-27T23:30:00+01:00", "2026-11-28")).toBe(-30);
    expect(clockMinutes("2026-11-28T00:41:00+01:00", "2026-11-28")).toBe(41);
    expect(clockMinutes("2026-11-28T11:37:00-05:00", "2026-11-28")).toBe(697);
    expect(clockMinutes("2026-11-20T23:30:00+01:00", "2026-11-28")).toBeUndefined();
    expect(clockMinutes(undefined, "2026-11-28")).toBeUndefined();
  });

  // 480 KB since NavFit's own Sleep and Strain (ns, nb, ts every day; nx, tx the last week; 1 Dec 2026): 450 KB before.
  it("keeps a full year with Oura's parts, the night's detail, a rating and NavFit's own Sleep and Strain under 480 KB", () => {
    const year = dayKeys(today, 365 + 29);
    const wobble = (i: number, base: number, size: number) => base + ((i * 37) % 17) * size;
    const readiness = Object.fromEntries(ouraPartList.filter((p) => p.of === "readiness").map((p, k) => [p.oura, 60 + k]));
    const sleepParts = Object.fromEntries(ouraPartList.filter((p) => p.of === "sleep").map((p, k) => [p.oura, 70 + k]));
    const answer = healthDays(
      oura(year.map((day, i) => ouraDay(day, {
        readiness: wobble(i, 60, 2), sleep: wobble(i, 65, 2), activity: wobble(i, 70, 1.5), steps: wobble(i, 4000, 433),
        sleepSeconds: wobble(i, 21_600, 613), hrv: wobble(i, 30, 1.7), restingHeartRate: wobble(i, 52, 0.7), stressSeconds: wobble(i, 1800, 211),
        readinessParts: readiness, sleepParts,
        night: { bedStart: day + "T00:41:12+01:00", bedEnd: day + "T07:12:40+01:00", inBedSeconds: wobble(i, 27_000, 311), latencySeconds: wobble(i, 600, 37),
          deepSeconds: wobble(i, 4000, 97), remSeconds: wobble(i, 6000, 113), lightSeconds: wobble(i, 15_000, 211), awakeSeconds: wobble(i, 2000, 71), breathing: wobble(i, 14, 0.13),
          averageHeartRate: wobble(i, 58, 0.4), temperatureDeviation: wobble(i, -0.3, 0.04), phases: "4422211112223333".repeat(7) },
      }))),
      apple(year.slice(-365).map((day, i) => ({
        day, watchSteps: wobble(i, 3000, 517), watchSleepSeconds: wobble(i, 20_000, 701), watchHrv: wobble(i, 35, 1.3),
        watchRestingHeartRate: wobble(i, 55, 0.9), vo2Max: wobble(i, 38, 0.21), heartRateRecovery: wobble(i, 20, 0.6),
        weightKg: wobble(i, 86, 0.19), bodyFatPercent: wobble(i, 15, 0.17), leanMassKg: wobble(i, 72, 0.13),
        workoutMinutes: wobble(i, 20, 3.3), workoutCount: 1, feel: 1 + (i % 5), tags: ["travel", "alcohol"], drinks: 2,
        feelAt: day + "T07:40:00+01:00", feelAfterScore: false,
      }))),
      today, 365, undefined, undefined,
      // The longest written summaries the checks allow, three on each of the last week's days.
      Object.fromEntries(dayKeys(today, 7).map((day) => [day, [0, 1, 2].map((k) => ({
        at: day + "T0" + (7 + k) + ":00:00.000Z", kind: k ? "workout" as const : "morning" as const, title: "t".repeat(48), text: "x".repeat(420), ms: 40_000, workouts: k,
      }))])),
    );
    expect(answer.days.filter((row) => row.sm).length).toBe(7);
    expect(answer.days.at(-1)!.sm).toHaveLength(3);
    expect(answer.days.at(-2)!.sm).toHaveLength(1);
    expect(answer.days.at(-2)!.rp).toHaveLength(9);
    // NavFit recovery v2 on every day, its detail on the last week, the five-minute stages on the last 14 nights.
    expect(answer.days.filter((row) => row.lv !== undefined).length).toBeGreaterThan(300);
    expect(answer.days.filter((row) => row.lx).length).toBe(7);
    expect(answer.days.filter((row) => row.n?.ph).length).toBe(14);
    expect(Object.keys(answer.days.at(-2)!.n!)).toHaveLength(10);
    const size = JSON.stringify(answer).length;
    console.info(`a full year with parts and v2 is ${size} bytes`);
    expect(size).toBeLessThan(480_000);
  });

  it("carries NavFit recovery v2: the value, band and source per day, the detail on the last week only, described once", () => {
    const year = dayKeys(today, 120);
    const jitter = (i: number, salt: number) => (((i * 2_654_435_761 + salt * 40_503) >>> 0) % 2001) / 1000 - 1;
    const answer = healthDays(
      oura(year.map((day, i) => ouraDay(day, {
        readiness: 68, sleep: 80, sleepSeconds: 25_200 + 1800 * jitter(i, 1), hrv: 30 * Math.exp(0.15 * jitter(i, 2)),
        night: { averageHeartRate: 60 + 2 * jitter(i, 3), breathing: 15 + 0.3 * jitter(i, 4), temperatureDeviation: 0.15 * jitter(i, 5), phases: "42211233334" },
      }))),
      apple([{ ...blank(today), feel: 4 }]), today, 30,
    );
    // Recovery v3 is shown since main's go (1 Dec 2026); on ring nights it gives v2's number.
    expect(answer.recovery).toMatchObject({ version: "v3", weights: { hrv: 0.25, heart: 0.25, sleep: 0.2, breathing: 0.15, temperature: 0.15 }, sources: { r: "ring", w: "watch-only", b: "ring and Watch" } });
    expect(answer.recovery.bands).toEqual({ e: "Excellent", g: "Good", f: "Fair", l: "Low", v: "Very low" });
    expect(answer.recovery.note).toBe("The weights are NavFit's own. No vendor publishes its formula.");
    const last = answer.days.at(-1)!;
    expect(last.lv).toBeGreaterThanOrEqual(5);
    expect(last.lv).toBeLessThanOrEqual(99);
    expect(last.ls).toBeUndefined(); // a ring night, the usual case
    expect(answer.recovery.bands[last.lb!]).toBeTruthy();
    expect(last.lx).toMatchObject({ cv: "Based on 5 of 5 signals, Oura ring" });
    expect(last.lx!.p.map((part) => part.k)).toEqual(["hrv", "heart", "sleep", "breathing", "temperature"]);
    expect(last.lx!.p[0]).toMatchObject({ t: "Heart rate variability", w: 0.25 });
    expect(last.lx!.t).toHaveProperty("l");
    // The week goes out as a count of nights; the weekly score and its band never do.
    expect(last.lx!.t).toHaveProperty("w");
    expect(last.lx!.t!.w).toMatch(/^This week: \d+ nights? (Good or better|Low or worse|Fair)/);
    for (const row of answer.days) for (const key of ["v", "c", "b"]) expect(row.lx?.t ?? {}).not.toHaveProperty(key);
    expect(last.n!.ph).toBe("42211233334");
    expect(answer.days.at(-8)!.lx).toBeUndefined();
    expect(answer.days.at(-15)!.n!.ph).toBeUndefined();
  });

  it("reads the number of days asked for, and refuses anything outside 1 to 365", () => {
    const at = (query: string) => askedDays("https://bb.example/health/days" + query);
    expect([at(""), at("?days="), at("?days=1"), at("?days=365"), at("?days=7")]).toEqual([90, 90, 1, 365, 7]);
    expect([at("?days=0"), at("?days=366"), at("?days=abc"), at("?days=7.5"), at("?days=-3")]).toEqual([null, null, null, null, null]);
  });

  it("answers with the Watch readings when Oura cannot be reached, and refuses a missing or wrong token", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "health-days-"));
    const tokenFile = path.join(dir, "token");
    ensureHealthIngestToken(tokenFile);
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const audited: number[] = [];
    const route = createHealthDays({ oura: async () => { throw new Error("offline"); }, apple: () => apple([{ ...blank("2026-11-13"), weightKg: 88 }]), tokenFile, audit: (results) => { audited.push(results.length); } });
    const ask = (query: string, auth?: string) => route.handle(new Request("https://bb.example/health/days" + query, { headers: auth ? { authorization: auth } : {} }));
    expect((await ask("")).status).toBe(401);
    expect((await ask("", "Bearer wrong")).status).toBe(401);
    expect((await ask("?days=0", "Bearer " + token)).status).toBe(400);
    expect((await ask("?days=366", "Bearer " + token)).status).toBe(400);
    expect((await ask("?days=abc", "Bearer " + token)).status).toBe(400);
    const asked: boolean[] = [];
    const fresh = createHealthDays({ oura: async (_zone, again) => { asked.push(again === true); throw new Error("offline"); }, apple: () => null, tokenFile });
    await fresh.handle(new Request("https://bb.example/health/days?days=7&fresh=1", { headers: { authorization: "Bearer " + token } }));
    await fresh.handle(new Request("https://bb.example/health/days?days=7", { headers: { authorization: "Bearer " + token } }));
    expect(asked).toEqual([true, false]);
    const good = await ask("?days=365", "Bearer " + token);
    expect(good.status).toBe(200);
    const body = await good.json() as { ok: boolean; ouraCheckedAt: string | null; days: Array<{ d: string; re: number | null; m: Record<string, { t: string; s: string }> }> };
    expect(body.ok).toBe(true);
    expect(body.ouraCheckedAt).toBeNull();
    expect(body.days).toHaveLength(365);
    expect(body.days.every((row) => row.re === null)).toBe(true);
    expect(body.days.find((row) => row.m.weight)?.m.weight).toEqual({ v: 88, t: "88 kg", s: "H" });
    // The audit hook is asked once per answer, with whatever v2 could work out.
    expect(audited.length).toBeGreaterThan(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
