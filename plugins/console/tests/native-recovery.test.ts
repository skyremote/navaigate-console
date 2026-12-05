import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppleHealthDay } from "../health-data";
import { readAudit, writeAudit } from "../server-recovery-audit";
import {
  bandOf, bandWords, createRecovery, displayValue, normalShare, recoveryNights, recoveryWeights, trendCentred, weekCount, type NightInputs,
} from "../server-recovery";
import { dayKeys } from "../src/health-view";

const today = "2026-11-29";
/** A steady, repeatable wobble from -1 to 1, different for each signal (a small linear congruential generator). */
const wobble = (i: number, salt: number, size: number) => {
  let x = (i * 2_654_435_761 + salt * 40_503) >>> 0;
  x = (x * 1_103_515_245 + 12_345) >>> 0;
  return ((x % 2001) / 1000 - 1) * size;
};
/** A usual night with a little independent day-to-day wobble on every signal. */
const usual = (i: number) => ({ hrv: 30 * Math.exp(wobble(i, 1, 0.15)), heart: 60 + wobble(i, 2, 2), sleep: 7 + wobble(i, 3, 0.5), breathing: 15 + wobble(i, 4, 0.3), temperature: wobble(i, 5, 0.15) });
const ring = (day: string, values: Partial<Record<keyof ReturnType<typeof usual>, number>>, ill = false): NightInputs =>
  ({ day, device: "ring", ill, values, ring: values, watch: {} });
const history = (count: number, last: string) => dayKeys(last, count).map((day, i) => ring(day, usual(i)));

describe("NavFit recovery v2: the numbers", () => {
  it("shows the user's middle night as 75: 1 reads 5, 50 reads 75, 99 reads 99, straight lines between", () => {
    expect([displayValue(1), displayValue(50), displayValue(99)]).toEqual([5, 75, 99]);
    expect(displayValue(25)).toBe(39);
    expect(displayValue(75)).toBe(87);
    expect(displayValue(0)).toBe(5);
  });

  it("names the band from the display value in plain words: Excellent, Good, Fair, Low, Very low", () => {
    const words = [99, 90, 89, 75, 74, 50, 49, 25, 24, 5].map((value) => bandWords[bandOf(value)]);
    expect(words).toEqual(["Excellent", "Excellent", "Good", "Good", "Fair", "Fair", "Low", "Low", "Very low", "Very low"]);
    expect(Object.values(bandWords).some((word) => /usual/i.test(word))).toBe(false);
  });

  it("uses the normal curve and the spec's weights", () => {
    expect(normalShare(0)).toBeCloseTo(0.5, 6);
    expect(normalShare(1.96)).toBeCloseTo(0.975, 3);
    expect(normalShare(-1)).toBeCloseTo(0.1587, 3);
    expect(recoveryWeights).toEqual({ hrv: 0.25, heart: 0.25, sleep: 0.2, breathing: 0.15, temperature: 0.15 });
  });
});

describe("NavFit recovery v2: last night", () => {
  it("scores a usual night near the middle and an illness-like night far below, with the several-signals line", () => {
    const nights = history(80, "2026-11-28");
    const calm = createRecovery([...nights, ring(today, { hrv: 30, heart: 60, sleep: 7, breathing: 15, temperature: 0 })]).lastNight(today)!;
    expect(calm.coverage).toBe("Based on 5 of 5 signals, ring");
    expect(calm.centred).toBeGreaterThanOrEqual(40);
    expect(calm.centred).toBeLessThanOrEqual(75);
    expect(calm.band).toBe(bandOf(calm.display!));
    expect(calm.several).toBe(false);
    const ill = createRecovery([...nights, ring(today, { hrv: 22, heart: 66, sleep: 6.5, breathing: 16.2, temperature: 0.6 })]).lastNight(today)!;
    expect(ill.centred).toBeLessThanOrEqual(10);
    expect(ill.display).toBe(displayValue(ill.centred!));
    expect(ill.band).toBe("v");
    expect(ill.several).toBe(true);
    const heart = ill.parts.find((part) => part.signal === "heart")!;
    expect(heart.d).toBeGreaterThan(2);
    expect(heart.phrase).toBe("Lowered the score a lot");
    expect(heart.rawText).toBe("66 bpm");
  });

  it("caps the credit for a high reading at 1 and counts breathing and temperature only above 1 spread", () => {
    const nights = history(80, "2026-11-28");
    const strong = createRecovery([...nights, ring(today, { hrv: 60, heart: 50, sleep: 10, breathing: 13, temperature: -0.5 })]).lastNight(today)!;
    const d = Object.fromEntries(strong.parts.map((part) => [part.signal, part.d]));
    expect(d).toEqual({ hrv: -1, heart: -1, sleep: -1, breathing: 0, temperature: 0 });
    expect(strong.parts.find((part) => part.signal === "breathing")!.phrase).toBe("Within your usual");
  });

  it("gives no number without enough: below 0.60 of the weight, or without both heart signals, or under 14 nights", () => {
    const nights = history(80, "2026-11-28");
    const thin = createRecovery([...nights, ring(today, { sleep: 7, breathing: 15, temperature: 0 })]).lastNight(today)!;
    expect(thin.display).toBeNull();
    expect(thin.coverage).toBe("Based on 3 of 5 signals, ring");
    const hrvOnly = createRecovery([...nights, ring(today, { hrv: 30, sleep: 7, breathing: 15 })]).lastNight(today)!;
    expect(hrvOnly.weightPresent).toBe(0.6);
    expect(hrvOnly.display).not.toBeNull();
    const young = createRecovery([...history(13, "2026-11-28"), ring(today, usual(0))]).lastNight(today)!;
    expect(young.parts).toHaveLength(0);
    expect(young.display).toBeNull();
  });

  it("builds each baseline from the 60 nights before, never last night, never an ill night, never the other device", () => {
    const nights = history(90, "2026-11-28");
    // Ten ill nights with a high heart rate: left out, so tonight's 60 bpm is still usual.
    const ill = nights.map((night, i) => (i >= 80 ? ring(night.day, { ...night.values, heart: 80 }, true) : night));
    const calc = createRecovery([...ill, ring(today, { hrv: 30, heart: 60, sleep: 7 })]);
    expect(calc.baseline("heart", "ring", today)!.n).toBe(60);
    expect(calc.baseline("heart", "ring", today)!.m).toBeLessThan(62);
    // The Watch keeps its own baseline from its own values, even on ring nights.
    const both = nights.map((night) => ({ ...night, watch: { hrv: 50, heart: 55, sleep: 6 } }));
    const watchCalc = createRecovery([...both, { day: today, device: "watch" as const, ill: false, values: { hrv: 50, heart: 55, sleep: 6 }, ring: {}, watch: { hrv: 50, heart: 55, sleep: 6 } }]);
    const watch = watchCalc.lastNight(today)!;
    expect(watch.coverage).toBe("Based on 3 of 5 signals, watch-only");
    expect(watch.parts.find((part) => part.signal === "hrv")!.usualText).toBe("50 ms (Watch)");
    expect(watchCalc.baseline("hrv", "ring", today)!.m).toBeCloseTo(Math.log(30), 1);
  });

  it("takes the ring's night when it has one, else the Watch's, and reads the ill tag", () => {
    const blank = (day: string): AppleHealthDay => ({
      day, watchSteps: null, watchSleepSeconds: 25_200, watchHrv: 48, watchRestingHeartRate: 57, vo2Max: null, heartRateRecovery: null,
      weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null,
    });
    const ouraDay = (day: string) => ({
      day, sleep: 80, readiness: 70, activity: null, steps: null, sleepSeconds: 27_000, hrv: 31, restingHeartRate: 55, stressSeconds: null,
      night: { averageHeartRate: 61.5, breathing: 15.2, temperatureDeviation: -0.1 },
    });
    const nights = recoveryNights([ouraDay("2026-11-28")], [blank("2026-11-27"), { ...blank("2026-11-28"), tags: ["ill"] }]);
    expect(nights.map((n) => [n.day, n.device, n.ill])).toEqual([["2026-11-27", "watch", false], ["2026-11-28", "ring", true]]);
    expect(nights[1]!.values).toEqual({ hrv: 31, heart: 61.5, sleep: 7.5, breathing: 15.2, temperature: -0.1 });
    expect(nights[1]!.watch).toEqual({ hrv: 48, heart: 57, sleep: 7 });
  });
});

describe("NavFit recovery v2: the 7-day Trend", () => {
  it("puts a usual week near the middle, a strained week low, and needs three ring nights", () => {
    const nights = history(120, "2026-11-22");
    const week = (heart: number, hrv: number) => dayKeys(today, 7).map((day) => ring(day, { hrv, heart, sleep: 7 }));
    const steady = createRecovery([...nights, ...week(60, 30)]).trend(today);
    expect(steady.centred).not.toBeNull();
    const strained = createRecovery([...nights, ...week(66, 22)]).trend(today);
    expect(strained.centred!).toBeLessThan(steady.centred!);
    expect(strained.lines[0]).toMatch(/^Heart rate variability: 22 ms this week, usual \d+ to \d+ ms$/);
    expect(strained.lines.some((line) => line.startsWith("Sleeping heart rate: 66 bpm this week"))).toBe(true);
    expect(strained.band === "e" || strained.band === "g").toBe(false);
    const sparse = createRecovery([...nights, ring(today, { hrv: 30, heart: 60 })]).trend(today);
    expect(sparse.T).toBeNull();
    expect(sparse.display).toBeNull();
  });
});

describe("NavFit recovery v2: the Trend is scored against the user's usual, not against recent weeks", () => {
  it("reads today's real week (T 0.232, past weeks median 0.47, MAD 0.312) as Low, where the old rule read 85", () => {
    const past = [...Array.from({ length: 30 }, () => 0.47 - 0.312), ...Array.from({ length: 30 }, () => 0.47 + 0.312)];
    past[0] = 0.47; past[59] = 0.47;
    const centred = trendCentred(0.232, past);
    expect(centred).toBeLessThan(50);
    expect(bandWords[bandOf(displayValue(centred))]).toBe("Low");
    expect(trendCentred(0, past)).toBe(50);
  });

  it("keeps a 0.25 floor on the spread, so a run of identical weeks cannot swing it", () => {
    expect(trendCentred(0.25, Array(60).fill(0.1))).toBe(16);
  });

  it("never puts a week where heart rate variability, heart rate and sleep all lean strained against the user's usual in an above band, even after rough weeks", () => {
    // 120 usual nights, then 50 rough nights, then a week that leans strained on all three.
    const base = history(120, "2026-10-15");
    const rough = dayKeys("2026-11-22", 38).map((day, i) => ring(day, { ...usual(i + 500), hrv: 22 * Math.exp(wobble(i, 7, 0.1)), heart: 66 + wobble(i, 8, 1), sleep: 5.5 + wobble(i, 9, 0.4) }));
    let strainedWeeks = 0;
    for (const [hrv, heart, sleep] of [[21, 67, 5.3], [20, 68, 5], [19, 69, 4.8], [18, 70, 4.5]] as const) {
      const week = dayKeys(today, 7).map((day) => ring(day, { hrv, heart, sleep, breathing: 15, temperature: 0 }));
      const result = createRecovery([...base, ...rough, ...week]).trend(today);
      expect(result.T).not.toBeNull();
      if (result.T! > 0) {
        strainedWeeks++;
        expect(["e", "g"]).not.toContain(result.band);
        expect(result.centred!).toBeLessThan(50);
      }
    }
    expect(strainedWeeks).toBeGreaterThanOrEqual(3);
  });
});

describe("NavFit recovery v2: the week as a count of nights, never a weekly score", () => {
  it("counts the last 7 nights by their band words, only nights with a score", () => {
    expect(weekCount([96, 90, 78, 56, 32, 19, 18])).toBe("This week: 3 nights Good or better, 3 Low or worse, 1 Fair.");
    expect(weekCount([96, null, 78, undefined, 32, 19, 18])).toBe("This week: 2 nights Good or better, 3 Low or worse. 2 nights have no score.");
    expect(weekCount([40, null, null, null, null, null, null])).toBe("This week: 1 night Low or worse. 6 nights have no score.");
    expect(weekCount([null, null])).toBeNull();
    expect(weekCount([75, 74, 50, 49])).toBe("This week: 1 night Good or better, 1 Low or worse, 2 Fair. 3 nights have no score.");
  });
});

describe("NavFit recovery v2: the audit record", () => {
  it("keeps one owner-only record a day with the weights, z, d and baseline sizes, and writes only on a change", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recovery-audit-"));
    const file = path.join(dir, "recovery-audit.json");
    const calc = createRecovery([...history(80, "2026-11-28"), ring(today, usual(3))]);
    const results = [calc.lastNight("2026-11-28")!, calc.lastNight(today)!];
    expect(writeAudit(results, file, Date.parse("2026-11-29T08:00:00Z"))).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(writeAudit(results, file, Date.parse("2026-11-29T09:00:00Z"))).toBe(false);
    const [, last] = readAudit(file);
    expect(last).toMatchObject({ day: today, version: "v2", device: "ring", weights: recoveryWeights, present: ["hrv", "heart", "sleep", "breathing", "temperature"] });
    expect(last!.inputs.hrv).toMatchObject({ baselineNights: 60 });
    expect(typeof last!.inputs.heart!.z).toBe("number");
    expect(last!.display).toBe(results[1]!.display);
    expect(last!.recordedAt).toBe("2026-11-29T08:00:00.000Z");
    // 400 days at most.
    const many = createRecovery(history(450, today));
    writeAudit(dayKeys(today, 450).map((day) => many.lastNight(day)!), file);
    expect(readAudit(file)).toHaveLength(400);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
