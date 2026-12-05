// NavFit's own scores from the ring AND the Watch (navfit-scores.ts, contract CONTRACT_v1, 1 Dec 2026):
// nights matched by overlap, the "worn throughout" guard, Sleep s1, Recovery v3 beside v2, Strain t2 and
// its v1 fallback, the "Built from" lines, and the feeds' new fields. Made-up data only
// (tests/fixtures/navfit-both/card.json, made by a script; never anyone's real numbers).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bandsCoveredMinutes, createScores, nightBuilt, nightWindow, pairNights, partOut, scoreVersions, shownRecovery, sleepBand, sleepReasons, strainRules, wornThroughout, type StrengthSession } from "../navfit-scores";
import { createRecovery, recoveryNights } from "../server-recovery";
import { healthNow } from "../server-health-now";
import { healthDays, recoveryResults } from "../server-health-days";
import { shiftDay } from "../src/health-view";
import type { AppleHealthDay } from "../health-data";

const card = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "navfit-both", "card.json"), "utf8"));
const oura = card.oura;
const apple = card.apple;
const today = card.today as string;
const strength = new Map(Object.entries(card.workouts.strength)) as Map<string, StrengthSession[]>;
const watch = new Map(apple.days.map((row: AppleHealthDay) => [row.day, row])) as Map<string, AppleHealthDay>;
const steps = (day: string) => watch.get(day)?.watchSteps ?? null;
const make = (over: { oura?: unknown[]; apple?: unknown[] } = {}) => {
  const o = (over.oura ?? oura.days) as never[];
  const a = (over.apple ?? apple.days) as never[];
  const v2 = createRecovery(recoveryNights(o, a));
  return createScores({ oura: o, apple: a, steps, strength, v2: (day) => v2.lastNight(day) });
};

describe("nights matched by time overlap", () => {
  const pairs = pairNights(oura.days, apple.days);
  it("matches the night of 30 Nov 19:14 to 1 Dec 03:49 from both devices, filed under 1 Dec", () => {
    const pair = pairs.get(today)!;
    expect(pair.ring?.window && pair.watch?.window).toBeTruthy();
    expect(pair.watchCounts).toBe(true);
    expect(nightBuilt(pair)).toBe("Oura ring and Apple Watch");
  });
  it("matches an evening sleep Oura files under the next date with the Watch night filed under its own date", () => {
    const pair = pairs.get("2026-11-08")!;
    expect(pair.ring!.window!.bed).toBe((19 * 60 + 30 - 720 + 1440) % 1440);
    expect(pair.watch!.day).toBe("2026-11-07");
    expect(pair.watchCounts).toBe(true);
    // The Watch night is used once: 7 Nov keeps its ring night alone.
    expect(nightBuilt(pairs.get("2026-11-07"))).toBe("Oura ring");
  });
  it("leaves the Watch out when it was not worn all night, and stands it alone when the ring has no night", () => {
    expect(nightBuilt(pairs.get("2026-11-25"))).toBe("Oura ring (Watch not worn all night)");
    expect(nightBuilt(pairs.get("2026-11-20"))).toBe("Apple Watch only");
  });
  it("the guard: 70% of the ring's time asleep and 70% of the longer window shared", () => {
    const ring = { device: "ring" as const, day: "d", window: nightWindow("2026-12-01T00:00:00+01:00", "2026-12-01T08:00:00+01:00"), asleep: 7 * 3600, inBed: null, restorative: null, awake: null, rec: {} };
    const at = (start: string, end: string, asleep: number) => ({ ...ring, device: "watch" as const, window: nightWindow(start, end), asleep });
    expect(wornThroughout(ring, at("2026-12-01T00:10:00+01:00", "2026-12-01T07:50:00+01:00", 6.5 * 3600))).toBe(true);
    expect(wornThroughout(ring, at("2026-12-01T00:10:00+01:00", "2026-12-01T07:50:00+01:00", 4.8 * 3600))).toBe(false); // 69% asleep
    expect(wornThroughout(ring, at("2026-12-01T02:30:00+01:00", "2026-12-01T08:00:00+01:00", 5.2 * 3600))).toBe(false); // 69% shared
  });
  it("reads clock times from each timestamp's own offset, never the process zone", () => {
    const window = nightWindow("2026-12-01T23:10:00-06:00", "2026-12-02T06:40:00-06:00")!;
    expect([window.bed, window.wake]).toEqual([23 * 60 + 10 - 720, 6 * 60 + 40 + 1440 - 1080]);
    expect(nightWindow("2026-12-01T23:10:00+01:00", "2026-12-01T22:00:00+01:00")).toBeNull();
  });
});

describe("Sleep s1", () => {
  const scores = make();
  it("pools each part over the devices that count, by the part's device shares", () => {
    const s = scores.sleep(today)!;
    const pair = scores.pairs.get(today)!;
    const asleep = 0.5 * pair.ring!.asleep! + 0.5 * pair.watch!.asleep!;
    // The score uses the 50/50 blend; the one figure shown is the ring's, and the part names both devices.
    expect(s.blendedAsleep).toBe(Math.round(asleep));
    expect(s.asleep).toBe(pair.ring!.asleep);
    const hm = (seconds: number) => `${Math.floor(Math.round(seconds / 60) / 60)}h ${Math.round(seconds / 60) % 60}m`;
    expect(s.parts.find((p) => p.key === "asleep")).toMatchObject({ reading: `${hm(pair.ring!.asleep!)} ring, ${hm(pair.watch!.asleep!)} Watch`, single: hm(pair.ring!.asleep!), score: Math.round(100 * Math.min(1, Math.max(0, (asleep / 3600 - 3) / 5))) });
    const efficiency = 0.6 * (pair.ring!.asleep! / pair.ring!.inBed!) + 0.4 * (pair.watch!.asleep! / pair.watch!.inBed!);
    expect(s.parts.find((p) => p.key === "efficiency")!.score).toBe(Math.round(100 * Math.min(1, Math.max(0, (efficiency - 0.65) / 0.25))));
    expect(s.parts.find((p) => p.key === "efficiency")!.reading).toBe(`${Math.round(100 * pair.ring!.asleep! / pair.ring!.inBed!)}% ring, ${Math.round(100 * pair.watch!.asleep! / pair.watch!.inBed!)}% Watch`);
    // The feed's part has no single figure (it is for the words only).
    expect(Object.keys(partOut(s.parts[0]!))).toEqual(["k", "t", "r", "u", "s", "w", "ph"]);
    expect(s.parts.map((p) => p.key)).toEqual(["asleep", "restorative", "efficiency", "awake", "bedtime", "wake"]);
    expect(s.parts.reduce((sum, p) => sum + p.weight, 0)).toBeCloseTo(1);
    expect(s.value).toBe(Math.round(s.parts.reduce((sum, p) => sum + p.weight * p.score, 0)));
    expect(s.band).toBe(sleepBand(s.value));
  });
  it("scores time asleep against a fixed 8-hour need, not the user's usual", () => {
    const night = (hours: number) => ({ ...oura.days.at(-1), night: { ...oura.days.at(-1).night, inBedSeconds: hours * 3600 + 600, awakeSeconds: 600, latencySeconds: 300 }, sleepSeconds: hours * 3600 });
    const asleepPart = (hours: number) => make({ oura: [...oura.days.slice(0, -1), night(hours)], apple: apple.days.slice(0, -1) }).sleep(today)!.parts.find((p) => p.key === "asleep")!;
    expect(asleepPart(8).score).toBe(100);
    expect(asleepPart(5.5).score).toBe(50);
    expect(asleepPart(3).score).toBe(0);
    expect(asleepPart(8).usual).toBe("Need 8h 0m");
  });
  it("uses the ring alone when the Watch was not worn all night, and the Watch alone without a ring night", () => {
    const partial = scores.sleep("2026-11-25")!;
    expect(partial.built).toBe("Oura ring (Watch not worn all night)");
    expect(partial.asleep).toBe(scores.pairs.get("2026-11-25")!.ring!.asleep);
    const watchOnly = scores.sleep("2026-11-20")!;
    expect(watchOnly.built).toBe("Apple Watch only");
    expect(watchOnly.asleep).toBe(watch.get("2026-11-20")!.watchAsleepSeconds);
  });
  it("never scores the split watchSleepSeconds", () => {
    const only = [{ ...apple.days.at(-1), watchNightStart: null, watchNightEnd: null, watchAsleepSeconds: null }];
    expect(make({ oura: [], apple: only }).sleep(today)).toBeNull();
  });
});

describe("Recovery v3 beside v2", () => {
  it("equals v2 on nights the ring alone recorded (the same five signals, baselines and mapping)", () => {
    const ringOnly = apple.days.map((row: AppleHealthDay) => ({ ...row, watchNightStart: null, watchNightEnd: null, watchAsleepSeconds: null }));
    const v2 = createRecovery(recoveryNights(oura.days, ringOnly));
    const scores = make({ apple: ringOnly });
    let compared = 0;
    for (let back = 0; back < 20; back++) {
      const day = shiftDay(today, -back);
      const a = v2.lastNight(day);
      if (a?.display == null || a.device !== "ring") continue;
      expect(scores.recoveryV3(day)!.display, day).toBe(a.display);
      compared++;
    }
    expect(compared).toBeGreaterThan(10);
  });
  it("pools each signal over both devices by its device weights, source b, and is the shown version (main's go, 1 Dec 2026)", () => {
    const scores = make();
    const v3 = scores.recoveryV3(today)!;
    expect(v3.source).toBe("b");
    expect(v3.version).toBe("v3");
    expect(v3.coverage).toBe("Based on 5 of 5 signals, Oura ring and Apple Watch");
    expect(v3.parts.find((p) => p.signal === "hrv")!.rawText).toMatch(/^\d+ ms ring, \d+ ms Watch$/);
    expect(scores.recoveryV3("2026-11-25")!.source).toBe("r");
    expect(shownRecovery).toBe("v3");
    expect(scoreVersions()).toEqual({ sleep: "s1", recovery: "v3", strain: "t2" });
    expect(scores.shownRecoveryOn(today)).toMatchObject({ version: "v3", value: v3.display, source: "b", built: "Oura ring and Apple Watch" });
    // v2 is still worked out beside it (the recovery audit keeps it).
    expect(scores.shownRecoveryOn(today, "v2")!.version).toBe("v2");
  });
});

describe("Strain t2", () => {
  const scores = make();
  it("counts heart-rate minutes by Karvonen zone, NavFit sessions and steps, against the user's own 90 days", () => {
    const t = scores.strain(today)!;
    expect(t.version).toBe("t2");
    const load = scores.strainLoad(today)!;
    expect(t.load).toBeCloseTo(load.cardio + load.strength + load.stepPoints, 0);
    expect(load.stepPoints).toBe(steps(today)! / strainRules.stepsPerPoint);
    // Each 10 bpm band goes to the zone its middle falls in: zone z (1 to 5) from 40 + 10z % of the reserve above resting.
    const row = watch.get(today)! as unknown as Record<string, number>;
    const zones = [0, 0, 0, 0, 0];
    for (let x = 80; x <= 190; x += 10) {
      const share = (x + 5 - load.rest) / (load.max - load.rest);
      const zone = share >= 0.9 ? 4 : share >= 0.8 ? 3 : share >= 0.7 ? 2 : share >= 0.6 ? 1 : share >= 0.5 ? 0 : -1;
      if (zone >= 0) zones[zone] += row[`hrBand${x}`] ?? 0;
    }
    zones.forEach((minutes, z) => expect(load.zoneMinutes[z]).toBeCloseTo(minutes, 6));
    expect(load.cardio).toBeCloseTo(zones.reduce((sum, minutes, z) => sum + minutes * (z + 1), 0), 6);
    expect(load.rest).toBe(62);
    expect(t.parts.map((p) => p.key)).toEqual(strength.has(today) ? ["cardio", "strength", "steps"] : ["cardio", "steps"]);
    expect(t.built).toBe(strength.has(today) ? "Apple Watch heart rate, steps and 1 NavFit session" : "Apple Watch heart rate and steps");
  });
  it("takes the second highest day's top band for the maximum heart rate, so one odd day cannot set it", () => {
    // 30 Oct: 4 minutes at 190 or more (one odd day); 12 Nov: 2.5 minutes at 190 or more and 3 at 180 to 189.
    expect(scores.strainLoad(today)!.max).toBe(195);
    expect(scores.strainLoad("2026-11-11")!.max).toBe(175);
  });
  it("maps the user's median day to 50 and their 95th-percentile day to 90", () => {
    const { usual, hard, days } = scores.strainAnchors(today);
    expect(days).toBeGreaterThanOrEqual(strainRules.spreadNeeded);
    const map = (points: number) => Math.round(points <= usual ? 50 * (points / usual) : Math.min(100, 50 + (40 * Math.log(points / usual)) / Math.log(hard / usual)));
    expect(map(usual)).toBe(50);
    expect(map(hard)).toBe(90);
    expect(scores.strain(today)!.value).toBe(map(scores.strainLoad(today)!.total));
  });
  it("falls back to v1 on a day without heart-rate bands", () => {
    const t = scores.strain("2026-11-18")!;
    expect(t.version).toBe("v1");
    expect(t.built).toBe("Steps and workout minutes (no Watch heart rate)");
    expect(t.value).toBe(Math.round(50 * Math.min(1, steps("2026-11-18")! / 10_000) + 50 * Math.min(1, 30 / 60)));
  });
});

describe("the feeds", () => {
  it("/health/now adds scores, built, ouraSleep and versions, and keeps the old fields' meanings", () => {
    const now = healthNow(oura, apple, today, Date.parse("2026-12-01T09:00:00Z"), new Map(), strength);
    const scores = make();
    expect(now.scores).toEqual(scores.dayScores(today).scores);
    expect(now.built).toEqual({ sleep: "Oura ring and Apple Watch", recovery: "Oura ring and Apple Watch", strain: expect.stringMatching(/^Apple Watch heart rate/) });
    expect(now.ouraSleep).toBe(oura.days.at(-1).sleep);
    expect(now.versions).toEqual({ sleep: "s1", recovery: "v3", strain: "t2" });
    // Old meanings: rings.sleep is Oura's, rings.recovery is NavFit Recovery (the shown version, v3), rings.strain is v1.
    expect(now.rings.sleep).toBe(oura.days.at(-1).sleep);
    expect(now.rings.recovery).toBe(now.scores.recovery);
    expect(now.rings.strain).toBe(Math.round(50 * Math.min(1, Math.max(steps(today)!, 0) / 10_000)));
  });
  it("/health/now still picks its day by Oura's scores: a part night Oura has not scored never becomes Today", () => {
    const part = { ...oura.days.at(-1), sleep: null, readiness: null, sleepSeconds: 12_720 };
    const now = healthNow({ ...oura, days: [...oura.days.slice(0, -1), part] }, apple, today, Date.parse("2026-12-01T00:00:11Z"), new Map(), strength);
    expect(now.day).toBe(shiftDay(today, -1));
    expect(now.scores.sleep).toBe(make().sleep(shiftDay(today, -1))!.value);
  });
  it("/health/days rows carry ns, nb, ts on every day and nx, tx on the last seven only", () => {
    const answer = healthDays(oura, apple, today, 30, Date.parse("2026-12-01T09:00:00Z"), recoveryResults(oura, apple), {}, new Map(), strength);
    const scores = make();
    const row = answer.days.at(-1)!;
    expect(row.ns).toBe(scores.sleep(today)!.value);
    expect(row.nb).toBe(scores.sleep(today)!.band);
    expect(row.ts).toBe(scores.strain(today)!.value);
    expect(row.nx).toEqual({ cv: "Oura ring and Apple Watch", p: scores.sleep(today)!.parts.map(partOut) });
    for (const part of [...row.nx!.p, ...row.tx!.p]) expect(Object.keys(part)).toEqual(["k", "t", "r", "u", "s", "w", "ph"]);
    const old = answer.days.find((r) => r.d === shiftDay(today, -10))!;
    expect(old.ns).toEqual(expect.any(Number));
    expect(old.nx).toBeUndefined();
    expect(old.tx).toBeUndefined();
    // The Sleep duration tile reads the Watch's whole night on a day without a ring night, never watchSleepSeconds.
    const ringless = answer.days.find((r) => r.d === "2026-11-20")!;
    expect(ringless.m.sleepLength).toMatchObject({ v: watch.get("2026-11-20")!.watchAsleepSeconds, s: "W" });
    expect(answer.recovery.sources).toEqual({ r: "ring", w: "watch-only", b: "ring and Watch" });
  });
});

describe("after the advisor's review (1 Dec 2026)", () => {
  it("leaves out a Watch part night that a later, longer night of the same hours superseded", () => {
    // The phone first sent 30 Nov 19:14 to 22:46 under 30 Nov; once the night ran on to 03:49 it was sent under 1 Dec,
    // and 30 Nov's keys stayed in the store. The ring has no night on 30 Nov.
    const today_ = apple.days.at(-1);
    const stale = { ...apple.days.at(-2), watchNightStart: today_.watchNightStart, watchNightEnd: "2026-11-30T22:46:00+01:00", watchAsleepSeconds: 11_500 };
    const ringless = oura.days.map((row: { day: string }) => (row.day === "2026-11-30" ? { ...row, sleepSeconds: null, hrv: null, night: undefined } : row));
    const pairs = pairNights(ringless, [...apple.days.slice(0, -2), stale, today_]);
    expect(pairs.get("2026-11-30")).toBeUndefined();
    expect(nightBuilt(pairs.get(today))).toBe("Oura ring and Apple Watch");
  });
  it("keeps a barely worn day on Strain v1, and never takes a maximum heart rate under 170", () => {
    const thin = apple.days.map((row: AppleHealthDay) => (row.day === today ? { ...row, hrCoveredMinutes: bandsCoveredMinutes - 1 } : row));
    expect(make({ apple: thin }).strain(today)!.version).toBe("v1");
    const gentle = apple.days.map((row: AppleHealthDay) => ({ ...row, hrBand150: 0, hrBand160: 0, hrBand170: 0, hrBand180: 0, hrBand190: 0 }));
    expect(make({ apple: gentle }).strainLoad(today)!.max).toBe(strainRules.maxFloor);
  });
  it("says Recovery v3 is from the ring alone until the Watch has 14 nights of its own", () => {
    const fresh = apple.days.map((row: AppleHealthDay) => (row.day < shiftDay(today, -5) ? { ...row, watchNightStart: null, watchNightEnd: null, watchAsleepSeconds: null } : row));
    const v3 = make({ apple: fresh }).recoveryV3(today)!;
    expect(v3.source).toBe("r");
    expect(v3.built).toBe("Oura ring (Watch history still building)");
  });
  it("names a low night's main reasons in plain words: 1 Dec, the 19:14 bedtime and 66 minutes awake", () => {
    // The real night of 1 December from the ring (19:14 to 03:49, 7h 11m asleep, 84 min awake with 18.5 to fall asleep), made-up nights before it.
    const night = { ...oura.days.at(-1), sleepSeconds: 25_860, night: { ...oura.days.at(-1).night, bedStart: "2026-11-30T19:14:31.000+01:00", bedEnd: "2026-12-01T03:49:31.000+01:00",
      inBedSeconds: 30_900, latencySeconds: 1_110, deepSeconds: 2_280, remSeconds: 4_140, lightSeconds: 19_440, awakeSeconds: 5_040 } };
    const result = make({ oura: [...oura.days.slice(0, -1), night], apple: apple.days.slice(0, -1) }).sleep(today)!;
    expect(result.built).toBe("Oura ring");
    expect(["Fair", "Low", "Very low"]).toContain(result.band);
    const reasons = sleepReasons(result);
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toMatch(/^bedtime 19:14, usual \d{2}:\d{2}$|^66 minutes awake after falling asleep$/);
    expect(reasons).toContain("66 minutes awake after falling asleep");
    expect(reasons.some((r) => r.startsWith("bedtime 19:14, usual "))).toBe(true);
    expect(sleepReasons(null)).toEqual([]);
  });
});

describe("one time asleep, never a blend on screen (main, 1 Dec 2026)", () => {
  it("1 Dec: the ring's 7h 11m and the Watch's 8h 12m are both named, and 7h 11m is the one figure", () => {
    // The real night of 1 December from both devices (ring 19:14 to 03:49, 7h 11m asleep; Watch 19:15 to 03:47, 8h 12m), made-up nights before it.
    const ringNight = { ...oura.days.at(-1), sleepSeconds: 25_860, night: { ...oura.days.at(-1).night, bedStart: "2026-11-30T19:14:31.000+01:00", bedEnd: "2026-12-01T03:49:31.000+01:00",
      inBedSeconds: 30_900, latencySeconds: 1_110, deepSeconds: 2_280, remSeconds: 4_140, lightSeconds: 19_440, awakeSeconds: 5_040 } };
    const watchNight = { ...apple.days.at(-1), watchNightStart: "2026-11-30T19:15:44+01:00", watchNightEnd: "2026-12-01T03:47:24+01:00", watchAsleepSeconds: 29_558 };
    const scores = make({ oura: [...oura.days.slice(0, -1), ringNight], apple: [...apple.days.slice(0, -1), watchNight] });
    const s = scores.sleep(today)!;
    expect(s.built).toBe("Oura ring and Apple Watch");
    expect(s.asleep).toBe(25_860);
    expect(s.blendedAsleep).toBe(Math.round((25_860 + 29_558) / 2));
    const part = s.parts.find((p) => p.key === "asleep")!;
    expect(part.reading).toBe("7h 11m ring, 8h 13m Watch".replace("8h 13m", `${Math.floor(29_558 / 3600)}h ${Math.round(29_558 / 60) % 60}m`));
    expect(part.reading).not.toContain("7h 42m");
    expect(part.single).toBe("7h 11m");
    // Every reading names its devices; none is a blend.
    for (const p of s.parts) expect(p.reading, p.key).toMatch(/ ring, .* Watch$/);
    // The words take the ring's figures.
    for (const reason of sleepReasons(s, 6)) expect(reason).not.toMatch(/ ring|Watch/);
    // The Watch alone: its own figure, no device names.
    const alone = make({ oura: oura.days.slice(0, -1), apple: [...apple.days.slice(0, -1), watchNight] }).sleep(today)!;
    expect(alone.built).toBe("Apple Watch only");
    expect(alone.asleep).toBe(29_558);
    expect(alone.parts.find((p) => p.key === "asleep")!.reading).toBe(`${Math.floor(29_558 / 3600)}h ${Math.round(29_558 / 60) % 60}m`);
  });
});

