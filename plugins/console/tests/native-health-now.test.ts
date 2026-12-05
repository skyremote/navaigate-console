import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureHealthIngestToken } from "../server-health-ingest";
import { createHealthNow, healthNow } from "../server-health-now";
import type { AppleHealthDay, AppleHealthSnapshot } from "../health-data";

const blank = (day: string): AppleHealthDay => ({
  day, watchSteps: null, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null,
  heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null,
});
const ouraDay = (day: string, extra: Record<string, unknown> = {}) => ({ day, sleep: null, readiness: null, activity: null, steps: null, sleepSeconds: null, hrv: null, restingHeartRate: null, stressSeconds: null, ...extra });
const oura = (days: ReturnType<typeof ouraDay>[]) => ({ status: "ready" as const, checkedAt: null, message: null, days });
const apple = (days: AppleHealthDay[], importedAt = "2026-11-30T09:00:00.000Z"): AppleHealthSnapshot => ({ importedAt, days });

describe("the widget's health feed", () => {
  it("gives today's three scores and readings, with body readings carried from their last day", () => {
    const now = healthNow(
      oura([ouraDay("2026-11-28", { readiness: 71, sleep: 80, steps: 600, sleepSeconds: 15_660, hrv: 38, restingHeartRate: 60 })]),
      apple([{ ...blank("2026-11-13"), weightKg: 88.05, bodyFatPercent: 15.8 }, { ...blank("2026-11-28"), watchSteps: 5000, workoutMinutes: 30, vo2Max: 39.08 }]),
      "2026-11-28",
    );
    expect(now.dayLabel).toBe("Today");
    // Strain: half of the steps half (5,000 of 10,000) plus half of the workout half (30 of 60 minutes).
    // Too few nights for NavFit's own v2: the Recovery ring stays empty, never Oura's readiness on NavFit's scale.
    expect(now.rings).toEqual({ strain: 50, recovery: null, sleep: 80, readiness: 71 });
    expect(now.recoveryFrom).toBeUndefined();
    expect(now.recoveryBand).toBeUndefined();
    expect(Object.fromEntries(now.stats.map((s) => [s.key, s.text]))).toEqual({
      steps: "5,000", sleep: "4h 21m", hrv: "38 ms", restingHeartRate: "60 bpm", vo2Max: "39.1", weight: "88.1 kg", bodyFat: "15.8 %",
    });
  });

  it("draws NavFit's v2 last night as the recovery, with Oura's readiness beside it under its own name", () => {
    const days = Array.from({ length: 80 }, (_, i) => new Date(Date.parse("2026-09-10T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10));
    const jitter = (i: number, salt: number) => (((i * 2_654_435_761 + salt * 40_503) >>> 0) % 2001) / 1000 - 1;
    const now = healthNow(oura(days.map((day, i) => ouraDay(day, {
      readiness: 68, sleep: 80, sleepSeconds: 25_200 + 1800 * jitter(i, 1), hrv: 30 * Math.exp(0.15 * jitter(i, 2)),
      night: { averageHeartRate: 60 + 2 * jitter(i, 3), breathing: 15 + 0.3 * jitter(i, 4), temperatureDeviation: 0.15 * jitter(i, 5) },
    }))), null, days.at(-1)!);
    expect(now.recoveryFrom).toBe("navfit");
    expect(now.rings.readiness).toBe(68);
    expect(now.rings.recovery).not.toBe(68);
    expect(now.rings.recovery).toBeGreaterThanOrEqual(5);
    expect(now.recoveryBand).toMatch(/^(Excellent|Good|Fair|Low|Very low)$/);
    expect(now.recoveryNote).toBeUndefined();
    // A thin last night (no ring heart rate or HRV): the latest v2 of the week stands in, with its date.
    const thin = healthNow(oura([...days.slice(0, -1).map((day, i) => ouraDay(day, {
      readiness: 68, sleep: 80, sleepSeconds: 25_200 + 1800 * jitter(i, 1), hrv: 30 * Math.exp(0.15 * jitter(i, 2)),
      night: { averageHeartRate: 60 + 2 * jitter(i, 3), breathing: 15 + 0.3 * jitter(i, 4), temperatureDeviation: 0.15 * jitter(i, 5) },
    })), ouraDay(days.at(-1)!, { readiness: 70, sleep: 75, sleepSeconds: 20_000 })]), null, days.at(-1)!);
    expect(thin.recoveryFrom).toBe("navfit");
    expect(thin.recoveryNote).toMatch(/^From \w{3} \d{1,2} \w{3}$/);
    expect(thin.rings.readiness).toBe(70);
  });

  it("names the day when Oura has no score for today yet", () => {
    const now = healthNow(oura([ouraDay("2026-11-27", { readiness: 64, sleep: 70 })]), null, "2026-11-28");
    expect([now.day, now.dayLabel, now.rings.sleep, now.rings.readiness]).toEqual(["2026-11-27", "Fri 27 Nov", 70, 64]);
  });

  it("takes the higher step count on the day of the last upload, and leaves out what nobody measured", () => {
    const now = healthNow(oura([ouraDay("2026-11-28", { readiness: 71, steps: 4000 })]), apple([{ ...blank("2026-11-28"), watchSteps: 1000 }], "2026-11-28T10:00:00.000Z"), "2026-11-28");
    expect(now.stats.map((s) => s.key)).toEqual(["steps"]);
    expect(now.stats[0]!.text).toBe("4,000");
    expect(now.rings.sleep).toBeNull();
  });

  it("still answers with the Watch readings when Oura cannot be reached, and refuses a request with no token", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "health-now-"));
    const tokenFile = path.join(dir, "token");
    ensureHealthIngestToken(tokenFile);
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const route = createHealthNow({ oura: async () => { throw new Error("offline"); }, apple: () => apple([{ ...blank("2026-11-13"), weightKg: 88 }]), tokenFile });
    const ask = (auth?: string) => route.handle(new Request("https://bb.example/health/now", { headers: auth ? { authorization: auth } : {} }));
    expect((await ask()).status).toBe(401);
    expect((await ask("Bearer wrong")).status).toBe(401);
    const good = await ask("Bearer " + token);
    expect(good.status).toBe(200);
    const body = await good.json() as { ok: boolean; rings: { recovery: number | null }; stats: Array<{ key: string }> };
    expect(body.ok).toBe(true);
    expect(body.rings.recovery).toBeNull();
    expect(body.stats.map((s) => s.key)).toEqual(["weight"]);
    expect(body).not.toHaveProperty("summary");
    // With today's written summaries: all of them, oldest first, short keys.
    const versions = [
      { at: "2026-11-29T07:01:00.000Z", kind: "morning" as const, title: "A strong night", text: "Recovery is 96 after 8h 33m of sleep.", ms: 41_000, workouts: 0 },
      { at: "2026-11-29T13:20:00.000Z", kind: "workout" as const, title: "A good session", text: "Strain is 52 after 45 minutes of training.", ms: 38_000, workouts: 1 },
    ];
    const withWords = createHealthNow({ oura: async () => { throw new Error("offline"); }, apple: () => null, tokenFile, summary: () => versions });
    const answer = await (await withWords.handle(new Request("https://bb.example/health/now", { headers: { authorization: "Bearer " + token } }))).json() as { summary: unknown };
    expect(answer.summary).toEqual([
      { h: "A strong night", x: "Recovery is 96 after 8h 33m of sleep.", a: "2026-11-29T07:01:00.000Z" },
      { h: "A good session", x: "Strain is 52 after 45 minutes of training.", a: "2026-11-29T13:20:00.000Z", k: "w" },
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
