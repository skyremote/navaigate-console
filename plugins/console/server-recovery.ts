// NavFit recovery v2: how last night compares with the user's own usual, worked out on the Mac from
// Oura's nightly values (Oura does not write HRV or temperature to Apple Health), with the Apple
// Watch summaries as a separate "watch-only" fallback that is never pooled with ring nights.
// The rules follow the spec in navfit-recovery-v2_research_v1.md, section B. Pure functions only:
// the BB Health card in the browser uses this file too. It describes the user's own range; it is not
// medical advice.
import type { z } from "zod";
import type { AppleHealthSnapshot } from "./health-data";
import type { ouraSnapshotSchema } from "./server-oura";

type OuraDay = z.infer<typeof ouraSnapshotSchema>["days"][number];
type AppleDay = NonNullable<AppleHealthSnapshot>["days"][number];

export const recoveryVersion = "v2";
export type Signal = "hrv" | "heart" | "sleep" | "breathing" | "temperature";
export const signals: Signal[] = ["hrv", "heart", "sleep", "breathing", "temperature"];
/** The weights are NavFit's own; no vendor publishes its formula. Blood oxygen is not in the score. */
export const recoveryWeights: Record<Signal, number> = { hrv: 0.25, heart: 0.25, sleep: 0.2, breathing: 0.15, temperature: 0.15 };
/** The smallest spread each signal is given, so a very steady signal cannot swing the score. */
export const recoveryFloors: Record<Signal, number> = { hrv: 0.05, heart: 1.0, sleep: 0.25, breathing: 0.2, temperature: 0.1 };
export const signalTitles: Record<Signal, string> = {
  hrv: "Heart rate variability", heart: "Sleeping heart rate", sleep: "Time asleep", breathing: "Breathing rate", temperature: "Temperature",
};
const baselineNights = 60;
const lookBackDays = 90;
const nightsNeeded = 14;
const weightNeeded = 0.6;
/** The smallest spread for the combined value, so a run of identical nights cannot make the scale explode. */
const combinedFloor = 0.05;

export type Device = "ring" | "watch";
type Values = Partial<Record<Signal, number>>;
/**
 * One night's raw values from each device: hrv in ms (Oura's RMSSD, or the Watch's SDNN), heart in
 * bpm (Oura's full-night average, or the Watch's resting heart rate), sleep in hours, breathing in
 * breaths a minute, temperature as Oura's deviation in °C. `device` is the one the night is scored
 * from: the ring when it recorded the night, otherwise the Watch ("watch-only"). Each device keeps
 * its own baseline from its own values on every night, so ring and Watch are never pooled.
 * `ill` when the user tagged the night as ill.
 */
export type NightInputs = { day: string; device: Device; ill: boolean; values: Values; ring: Values; watch: Values };

/** Each night, named by the day it ended, with the ring's and the Watch's values side by side. */
export function recoveryNights(oura: OuraDay[], apple: AppleDay[]): NightInputs[] {
  const ring = new Map(oura.map((row) => [row.day, row]));
  const watch = new Map(apple.map((row) => [row.day, row]));
  const out: NightInputs[] = [];
  for (const day of [...new Set([...ring.keys(), ...watch.keys()])].sort()) {
    const o = ring.get(day);
    const a = watch.get(day);
    const ill = (a?.tags ?? []).includes("ill");
    const put = (values: Partial<Record<Signal, number>>, key: Signal, value: number | null | undefined) => {
      if (typeof value === "number" && Number.isFinite(value)) values[key] = value;
    };
    const fromRing: Partial<Record<Signal, number>> = {};
    if (o) {
      put(fromRing, "hrv", o.hrv && o.hrv > 0 ? o.hrv : null);
      put(fromRing, "heart", o.night?.averageHeartRate);
      put(fromRing, "sleep", o.sleepSeconds === null ? null : o.sleepSeconds / 3600);
      put(fromRing, "breathing", o.night?.breathing);
      put(fromRing, "temperature", o.night?.temperatureDeviation);
    }
    const fromWatch: Partial<Record<Signal, number>> = {};
    if (a) {
      put(fromWatch, "hrv", a.watchHrv && a.watchHrv > 0 ? a.watchHrv : null);
      put(fromWatch, "heart", a.watchRestingHeartRate);
      put(fromWatch, "sleep", a.watchSleepSeconds === null ? null : a.watchSleepSeconds / 3600);
    }
    const ringNight = Object.keys(fromRing).length > 0;
    if (!ringNight && !Object.keys(fromWatch).length) continue;
    out.push({ day, device: ringNight ? "ring" : "watch", ill, values: ringNight ? fromRing : fromWatch, ring: fromRing, watch: fromWatch });
  }
  return out;
}

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
const mad = (values: number[]) => { const m = median(values); return median(values.map((v) => Math.abs(v - m))); };

/** The normal curve's share below z (Abramowitz and Stegun 7.1.26, accurate to about 1e-7). */
export function normalShare(z: number) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const shift = (day: string, count: number) => new Date(Date.parse(day + "T00:00:00Z") + count * 86_400_000).toISOString().slice(0, 10);
const transform = (signal: Signal, value: number) => (signal === "hrv" ? Math.log(value) : value);

/** What the user sees: their middle night (centred 50) reads 75. 1 reads 5 and 99 reads 99, with straight lines between. */
export function displayValue(centred: number) {
  const c = clamp(centred, 1, 99);
  return Math.round(c <= 50 ? 5 + (c - 1) * (70 / 49) : 75 + (c - 50) * (24 / 49));
}

export type Band = "e" | "g" | "f" | "l" | "v";
/** Plain words on the display scale (29 Nov: "Far above your usual" was not clear). "Usual" stays only in the parts list. */
export const bandWords: Record<Band, string> = { e: "Excellent", g: "Good", f: "Fair", l: "Low", v: "Very low" };
/** The band follows the display value the user sees: 90 and over Excellent, 75 to 89 Good, 50 to 74 Fair, 25 to 49 Low, under 25 Very low. */
export function bandOf(display: number): Band {
  if (display >= 90) return "e";
  if (display >= 75) return "g";
  if (display >= 50) return "f";
  if (display >= 25) return "l";
  return "v";
}

/** A score from 1 to 99 for `value` against earlier values of the same kind: the user's middle one is 50, more strain is lower. */
function centre(value: number, history: number[]) {
  const scale = Math.max(1.4826 * mad(history), combinedFloor);
  return clamp(Math.round(100 * normalShare(-(value - median(history)) / scale)), 1, 99);
}

/** The smallest spread for the week's value, so a run of steady weeks cannot make the Trend swing. */
const trendFloor = 0.25;
/** The Trend against the user's usual (T = 0): 100 × Φ(−T / s), s = max(1.4826 × MAD of past T, 0.25), limited to 1..99. */
export function trendCentred(T: number, past: number[]) {
  const scale = Math.max(1.4826 * mad(past), trendFloor);
  return clamp(Math.round(100 * normalShare(-T / scale)), 1, 99);
}

export type RecoveryPart = {
  signal: Signal; title: string; raw: number; rawText: string; usual: number; usualText: string;
  z: number; d: number; weight: number; phrase: string; baselineNights: number;
};
export type LastNightResult = {
  day: string; version: string; device: Device;
  /** Null when there is not enough from last night to give a number. */
  display: number | null; centred: number | null; band: Band | null; D: number | null;
  coverage: string; signalsPresent: number; weightPresent: number; parts: RecoveryPart[];
  /** "Several overnight signals are outside your usual range": at least two of the four strong moves. */
  several: boolean; historyNights: number;
};
export type TrendResult = {
  day: string; display: number | null; centred: number | null; band: Band | null; T: number | null;
  lines: string[]; ringNights: number;
};

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const hours = (h: number) => { const minutes = Math.round(h * 60); return `${Math.floor(minutes / 60)}h ${minutes % 60}m`; };
function writeSignal(signal: Signal, value: number, device: Device) {
  switch (signal) {
    case "hrv": return `${whole.format(value)} ms${device === "watch" ? " (Watch)" : ""}`;
    case "heart": return `${whole.format(value)} bpm`;
    case "sleep": return hours(value);
    case "breathing": return `${tenth.format(value)} a minute`;
    case "temperature": return `${value > 0 ? "+" : value < 0 ? "−" : ""}${tenth.format(Math.abs(value))} °C`;
  }
}
/** How a part moved the score, in a few plain words. Positive d means more strain. */
function phraseOf(signal: Signal, d: number) {
  if ((signal === "breathing" || signal === "temperature") && d === 0) return "Within your usual";
  if (d >= 1) return "Lowered the score a lot";
  if (d >= 0.25) return "Lowered the score";
  if (d <= -0.25) return "Lifted the score";
  return "Near your usual";
}

/** All the v2 sums for one person's nights, worked out once and kept. */
export function createRecovery(nights: NightInputs[], workoutMinutes: Map<string, number> = new Map()) {
  const byDay = new Map(nights.map((night) => [night.day, night]));
  const sorted = [...nights].sort((a, b) => a.day.localeCompare(b.day));
  const baselines = new Map<string, { m: number; s: number; n: number } | null>();
  const combined = new Map<string, number | null>();

  /** The previous 60 valid nights from the same device, excluding `day`, looking back up to 90 days, without ill nights. */
  function baseline(signal: Signal, device: Device, day: string) {
    const key = `${signal}|${device}|${day}`;
    if (baselines.has(key)) return baselines.get(key)!;
    const from = shift(day, -lookBackDays);
    const values: number[] = [];
    for (let i = sorted.length - 1; i >= 0 && values.length < baselineNights; i--) {
      const night = sorted[i]!;
      if (night.day >= day) continue;
      if (night.day < from) break;
      const raw = night[device][signal];
      if (night.ill || raw === undefined) continue;
      values.push(transform(signal, raw));
    }
    const result = values.length >= nightsNeeded ? { m: median(values), s: Math.max(1.4826 * mad(values), recoveryFloors[signal]), n: values.length } : null;
    baselines.set(key, result);
    return result;
  }

  function strainOf(signal: Signal, z: number) {
    switch (signal) {
      case "hrv": return clamp(-z, -1, 3);
      case "heart": return clamp(z, -1, 3);
      case "sleep": return clamp(-z, -1, 3);
      default: return clamp(Math.max(0, z - 1), 0, 3);
    }
  }

  function partsOf(night: NightInputs, device: Device = night.device): RecoveryPart[] {
    const parts: RecoveryPart[] = [];
    for (const signal of signals) {
      const raw = night[device][signal];
      if (raw === undefined) continue;
      const base = baseline(signal, device, night.day);
      if (!base) continue;
      const z = (transform(signal, raw) - base.m) / base.s;
      const d = strainOf(signal, z);
      const usual = signal === "hrv" ? Math.exp(base.m) : base.m;
      parts.push({
        signal, title: signalTitles[signal], raw, rawText: writeSignal(signal, raw, device), usual, usualText: writeSignal(signal, usual, device),
        z: Math.round(z * 100) / 100, d: Math.round(d * 100) / 100, weight: recoveryWeights[signal], phrase: phraseOf(signal, d), baselineNights: base.n,
      });
    }
    return parts;
  }

  /** The combined strain D of one night from one device, or null when there is not enough (B7). */
  function combinedOf(day: string, device: Device) {
    const key = device + "|" + day;
    if (combined.has(key)) return combined.get(key)!;
    const night = byDay.get(day);
    let value: number | null = null;
    if (night) {
      const parts = partsOf(night, device);
      const weight = parts.reduce((sum, part) => sum + part.weight, 0);
      const core = parts.some((part) => part.signal === "hrv" || part.signal === "heart");
      if (weight >= weightNeeded - 1e-9 && core) value = parts.reduce((sum, part) => sum + part.weight * part.d, 0) / weight;
    }
    combined.set(key, value);
    return value;
  }

  /** The D of the last 60 scored nights from the same device before `day`. */
  function history(day: string, device: Device) {
    const values: number[] = [];
    for (let i = sorted.length - 1; i >= 0 && values.length < baselineNights; i--) {
      const night = sorted[i]!;
      if (night.day >= day) continue;
      const value = combinedOf(night.day, device);
      if (value !== null) values.push(value);
    }
    return values;
  }

  function lastNight(day: string): LastNightResult | null {
    const night = byDay.get(day);
    if (!night) return null;
    const parts = partsOf(night);
    const weightPresent = Math.round(parts.reduce((sum, part) => sum + part.weight, 0) * 100) / 100;
    const label = night.device === "ring" ? "ring" : "watch-only";
    const coverage = `Based on ${parts.length} of 5 signals, ${label}`;
    const D = combinedOf(day, night.device);
    const past = history(day, night.device);
    const strong = parts.filter((part) =>
      ((part.signal === "heart" || part.signal === "breathing" || part.signal === "temperature") && part.z >= 2) || (part.signal === "hrv" && part.z <= -2)).length;
    const centred = D !== null && past.length >= nightsNeeded ? centre(D, past) : null;
    return {
      day, version: recoveryVersion, device: night.device, D: D === null ? null : Math.round(D * 1000) / 1000,
      centred, display: centred === null ? null : displayValue(centred), band: centred === null ? null : bandOf(displayValue(centred)),
      coverage, signalsPresent: parts.length, weightPresent, parts, several: strong >= 2, historyNights: past.length,
    };
  }

  /** The 7-day view (B10): this week's heart rate variability, heart rate and sleep against the user's usual. */
  const trends = new Map<string, number | null>();
  function trendValue(day: string): number | null {
    if (trends.has(day)) return trends.get(day)!;
    const week = Array.from({ length: 7 }, (_, i) => byDay.get(shift(day, -i))).filter((n): n is NightInputs => n?.device === "ring");
    const mean = (signal: Signal) => {
      const values = week.flatMap((n) => (n.ring[signal] === undefined ? [] : [transform(signal, n.ring[signal]!)]));
      return values.length >= 3 ? values.reduce((a, b) => a + b, 0) / values.length : null;
    };
    const hrvBase = baseline("hrv", "ring", day);
    const heartBase = baseline("heart", "ring", day);
    const sleepBase = baseline("sleep", "ring", day);
    const hrv = mean("hrv");
    const heart = mean("heart");
    const sleep = mean("sleep");
    let value: number | null = null;
    if (hrv !== null && heart !== null && hrvBase && heartBase) {
      const tHrv = (hrv - hrvBase.m) / hrvBase.s;
      const tHeart = (heart - heartBase.m) / heartBase.s;
      let total = 0.4 * Math.max(-1, -tHrv) + 0.4 * tHeart;
      let weight = 0.8;
      if (sleep !== null && sleepBase) { total += 0.2 * -((sleep - sleepBase.m) / sleepBase.s); weight += 0.2; }
      value = total / weight;
    }
    trends.set(day, value);
    return value;
  }

  function trend(day: string): TrendResult {
    const T = trendValue(day);
    const past: number[] = [];
    for (let i = 1; i <= baselineNights; i++) { const v = trendValue(shift(day, -i)); if (v !== null) past.push(v); }
    // Scored against the user's usual, which is T = 0, never against the median of recent weeks: when the last
    // weeks were rough, centring on them read a strained week as "above" (29 Nov: T 0.23 read 85).
    // The past weeks only set the spread.
    const centred = T !== null && past.length >= nightsNeeded ? trendCentred(T, past) : null;
    const week = Array.from({ length: 7 }, (_, i) => byDay.get(shift(day, -i))).filter((n): n is NightInputs => n?.device === "ring");
    const lines: string[] = [];
    const hrvBase = baseline("hrv", "ring", day);
    const hrvs = week.flatMap((n) => (n.ring.hrv === undefined ? [] : [Math.log(n.ring.hrv)]));
    if (hrvBase && hrvs.length >= 3) {
      const avg = hrvs.reduce((a, b) => a + b, 0) / hrvs.length;
      const spread = Math.sqrt(hrvs.reduce((a, b) => a + (b - avg) ** 2, 0) / hrvs.length);
      lines.push(`Heart rate variability: ${whole.format(Math.exp(avg))} ms this week, usual ${whole.format(Math.exp(hrvBase.m - 0.5 * hrvBase.s))} to ${whole.format(Math.exp(hrvBase.m + 0.5 * hrvBase.s))} ms`);
      lines.push(`Night-to-night spread of heart rate variability: ${tenth.format(spread * 100)}%`);
    }
    const heartBase = baseline("heart", "ring", day);
    const hearts = week.flatMap((n) => (n.ring.heart === undefined ? [] : [n.ring.heart]));
    if (heartBase && hearts.length >= 3) {
      const avg = hearts.reduce((a, b) => a + b, 0) / hearts.length;
      lines.push(`Sleeping heart rate: ${whole.format(avg)} bpm this week, usual ${whole.format(heartBase.m - 0.5 * heartBase.s)} to ${whole.format(heartBase.m + 0.5 * heartBase.s)} bpm`);
    }
    const sleepBase = baseline("sleep", "ring", day);
    const sleeps = week.flatMap((n) => (n.ring.sleep === undefined ? [] : [n.ring.sleep]));
    if (sleepBase && sleeps.length) {
      const balance = sleeps.reduce((sum, h) => sum + (h - sleepBase.m), 0);
      lines.push(`Sleep: ${balance >= 0 ? "+" : "−"}${hours(Math.abs(balance))} against your usual over ${sleeps.length} nights`);
    }
    const minutes = (from: number, to: number) => { let sum = 0; for (let i = from; i <= to; i++) sum += workoutMinutes.get(shift(day, -i)) ?? 0; return sum; };
    const thisWeek = minutes(0, 6);
    const usualWeek = minutes(7, 34) / 4;
    if (usualWeek > 0 || thisWeek > 0) {
      const word = usualWeek === 0 ? "more" : thisWeek > usualWeek * 1.15 ? "more" : thisWeek < usualWeek * 0.85 ? "less" : "similar";
      lines.push(`Training: ${whole.format(thisWeek)} workout minutes this week, ${word === "similar" ? "similar to" : word + " than"} your recent weeks`);
    }
    return { day, T: T === null ? null : Math.round(T * 1000) / 1000, centred, display: centred === null ? null : displayValue(centred), band: centred === null ? null : bandOf(displayValue(centred)), lines, ringNights: week.length };
  }

  return { lastNight, trend, baseline };
}

/**
 * The last 7 nights as a plain count of the nightly Recovery bands, never a single weekly number
 * (29 Nov: the weekly score read 85 one way and 48 the other; neither was honest). Only nights with
 * a score count. "This week: 3 nights Good or better, 3 Low or worse, 1 Fair." Null with no scored night.
 */
export function weekCount(values: Array<number | null | undefined>): string | null {
  const scored = values.filter((v): v is number => typeof v === "number");
  if (!scored.length) return null;
  const good = scored.filter((v) => v >= 75).length;
  const fair = scored.filter((v) => v >= 50 && v < 75).length;
  const low = scored.filter((v) => v < 50).length;
  const groups = ([[good, "Good or better"], [low, "Low or worse"], [fair, "Fair"]] as const).filter(([n]) => n > 0);
  const said = groups.map(([n, word], i) => (i === 0 ? `${n} ${n === 1 ? "night" : "nights"} ${word}` : `${n} ${word}`));
  const missing = 7 - scored.length;
  return `This week: ${said.join(", ")}.` + (missing > 0 ? ` ${missing} ${missing === 1 ? "night has" : "nights have"} no score.` : "");
}

/** One day's audit record, for the later tuning: everything that went into the number. */
export function auditRecord(result: LastNightResult) {
  return {
    day: result.day, version: result.version, device: result.device, weights: recoveryWeights,
    inputs: Object.fromEntries(result.parts.map((part) => [part.signal, { raw: part.raw, z: part.z, d: part.d, baselineNights: part.baselineNights }])),
    present: result.parts.map((part) => part.signal), weightPresent: result.weightPresent, historyNights: result.historyNights,
    D: result.D, centred: result.centred, display: result.display,
  };
}
