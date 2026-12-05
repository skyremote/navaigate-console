// NavFit's own three scores, built from the Oura ring AND the Apple Watch every night ("both",
// 1 Dec 2026; contract CONTRACT_v1): Sleep s1, Recovery v3 (worked out beside v2, shown only once main
// switches `shownRecovery`) and Strain t2, each with a plain "Built from" line. Pure functions only: the
// BB Health card in the browser and the NAS server use this same file (core/src/scores.ts is a copy; only
// the imports differ). No process time zone is read: clock times come from each timestamp's own offset,
// and every day is a parameter. Ring and Watch nights are matched by time overlap, never by date key
// alone, because Oura files some evening sleeps under the next date. The legacy `watchSleepSeconds`
// (split at midnight) is never scored. It describes the user's own range; it is not medical advice.
import type { z } from "zod";
import { hrBandFloors, hrBandKeys, type AppleHealthSnapshot } from "./health-data";
import type { ouraSnapshotSchema } from "./server-oura";
import { bandOf, displayValue, median, normalShare, recoveryFloors, recoveryWeights, signals, signalTitles, type Band, type Device, type LastNightResult, type Signal } from "./server-recovery";
import { shiftDay, strain as strainV1, withNavfitMinutes } from "./src/health-view";

type OuraDay = z.infer<typeof ouraSnapshotSchema>["days"][number];
type AppleDay = NonNullable<AppleHealthSnapshot>["days"][number];

/** The versions of NavFit's own scores. */
export const sleepVersion = "s1";
export const strainVersion = "t2";
export const recoveryV3Version = "v3";
/** The Recovery version on the rings, the phone and the card. v2 until the switch to v3: the user's morning ratings were given against v2. */
export const shownRecovery: "v2" | "v3" = "v3";
export const scoreVersions = () => ({ sleep: sleepVersion, recovery: shownRecovery, strain: strainVersion }) as const;

// MARK: - Shared sums

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mad = (values: number[]) => { const m = median(values); return median(values.map((v) => Math.abs(v - m))); };
const between = (value: number, zero: number, full: number) => Math.round(100 * clamp((value - zero) / (full - zero), 0, 1));
const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const hm = (seconds: number) => { const minutes = Math.round(seconds / 60); return `${Math.floor(minutes / 60)}h ${minutes % 60}m`; };
const percent = (share: number) => `${whole.format(share * 100)}%`;
/** A clock time written from minutes after `from` (minutes after midnight). */
const clockText = (minutes: number, from: number) => {
  const at = ((Math.round(minutes) + from) % 1440 + 1440) % 1440;
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
};
/** The quantile of sorted values (straight-line interpolation). */
function quantileOf(sorted: readonly number[], share: number) {
  const at = clamp(share, 0, 1) * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(sorted.length - 1, below + 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
}

// MARK: - One device's night

/** Bedtime is kept as minutes after 12:00 and wake time as minutes after 18:00 (the string's own wall clock), so neither wraps at midnight. */
export const bedFrom = 720;
export const wakeFrom = 1080;
export type NightWindow = { start: number; end: number; bed: number; wake: number };
function wallMinutes(text: string) {
  const hit = /T(\d{2}):(\d{2})/.exec(text);
  return hit ? Number(hit[1]) * 60 + Number(hit[2]) : NaN;
}
/** The night's window from two ISO times with their offsets; null when either is missing or odd. */
export function nightWindow(start: string | null | undefined, end: string | null | undefined): NightWindow | null {
  if (!start || !end) return null;
  const from = Date.parse(start);
  const to = Date.parse(end);
  const bed = wallMinutes(start);
  const wake = wallMinutes(end);
  if (![from, to, bed, wake].every(Number.isFinite) || to <= from || to - from > 20 * 3_600_000) return null;
  return { start: from, end: to, bed: (bed - bedFrom + 1440) % 1440, wake: (wake - wakeFrom + 1440) % 1440 };
}

/**
 * One device's night, named by the day it is filed under (Oura's day for the ring, the day the last piece
 * ended for the Watch). Seconds for the lengths; `awake` is awake after falling asleep. `rec` holds the
 * Recovery inputs: hrv in ms (the ring's RMSSD, the Watch's SDNN), heart in bpm (the ring's full-night
 * average, the Watch's mean while asleep), sleep in hours, breathing a minute, temperature in °C (the
 * ring's deviation, the Watch's absolute wrist temperature: each is scored against its own usual).
 */
export type DeviceNight = {
  device: Device; day: string; window: NightWindow | null;
  asleep: number | null; inBed: number | null; restorative: number | null; awake: number | null;
  rec: Partial<Record<Signal, number>>;
};
const positive = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
const finite = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? value : null);
function putRec(rec: Partial<Record<Signal, number>>, signal: Signal, value: number | null) { if (value !== null) rec[signal] = value; }

/** The ring's night of an Oura day, or null when the ring gave nothing for it. */
export function ringNightOf(row: OuraDay): DeviceNight | null {
  const night = row.night;
  const asleep = positive(row.sleepSeconds);
  const rec: Partial<Record<Signal, number>> = {};
  putRec(rec, "hrv", positive(row.hrv));
  putRec(rec, "heart", finite(night?.averageHeartRate));
  putRec(rec, "sleep", asleep === null ? null : asleep / 3600);
  putRec(rec, "breathing", finite(night?.breathing));
  putRec(rec, "temperature", finite(night?.temperatureDeviation));
  if (asleep === null && !Object.keys(rec).length) return null;
  const stages = finite(night?.deepSeconds) !== null && finite(night?.remSeconds) !== null ? night!.deepSeconds! + night!.remSeconds! : null;
  const awake = finite(night?.awakeSeconds);
  return {
    device: "ring", day: row.day, window: nightWindow(night?.bedStart, night?.bedEnd), asleep,
    inBed: positive(night?.inBedSeconds), restorative: stages,
    // Oura's awake time holds the time it took to fall asleep: that part is not "awake after falling asleep".
    awake: awake === null ? null : Math.max(0, awake - (finite(night?.latencySeconds) ?? 0)), rec,
  };
}

/** The Watch's whole night of an Apple day (contract fields), or null when the phone sent none. */
export function watchNightOf(row: AppleDay): DeviceNight | null {
  const asleep = positive(row.watchAsleepSeconds);
  if (asleep === null) return null;
  const window = nightWindow(row.watchNightStart, row.watchNightEnd);
  const rec: Partial<Record<Signal, number>> = {};
  putRec(rec, "hrv", positive(row.watchNightHrv));
  putRec(rec, "heart", positive(row.watchSleepingHeartRate));
  putRec(rec, "sleep", asleep / 3600);
  putRec(rec, "breathing", positive(row.watchBreathing));
  putRec(rec, "temperature", positive(row.watchWristTemperature));
  const deep = finite(row.watchDeepSeconds);
  const rem = finite(row.watchRemSeconds);
  return {
    device: "watch", day: row.day, window, asleep,
    inBed: window ? (window.end - window.start) / 1000 : null,
    restorative: deep !== null && rem !== null ? deep + rem : null, awake: finite(row.watchAwakeSeconds), rec,
  };
}

// MARK: - Ring and Watch nights matched

/** The Watch counts only when worn all night: at least 70% of the ring's time asleep, and the two windows sharing at least 70% of the longer one. */
export const wornAsleepShare = 0.7;
export const wornOverlapShare = 0.7;
export type NightPair = {
  day: string; ring: DeviceNight | null; watch: DeviceNight | null;
  /** The Watch night is used: it passed the guard, or there is no ring night. */
  watchCounts: boolean;
  /** Hours the two windows share, when both have one. */
  overlap: number | null;
};
const overlapMs = (a: NightWindow, b: NightWindow) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** The "worn throughout" guard for a ring night and a Watch night. */
export function wornThroughout(ring: DeviceNight, watch: DeviceNight): boolean {
  if (!ring.window || !watch.window || ring.asleep === null || watch.asleep === null) return false;
  const longer = Math.max(ring.window.end - ring.window.start, watch.window.end - watch.window.start);
  return watch.asleep >= wornAsleepShare * ring.asleep && overlapMs(ring.window, watch.window) >= wornOverlapShare * longer;
}

/**
 * Every night, by the day it is filed under. A ring night is matched with the Watch night (filed a day
 * either side or the same day) whose window overlaps it most, each used once, largest overlaps first. A
 * Watch night no ring night took stands alone on its own day when the ring has no night that day.
 */
export function pairNights(oura: readonly OuraDay[], apple: readonly AppleDay[]): Map<string, NightPair> {
  const rings = oura.flatMap((row) => { const night = ringNightOf(row); return night ? [night] : []; });
  const sent = apple.flatMap((row) => { const night = watchNightOf(row); return night ? [night] : []; });
  // A part night the phone sent earlier stays stored when the whole night later ends on the next day (the
  // merge never clears a field, and a day without a night sends no keys): a Watch night that overlaps a
  // longer one is that same night, superseded, and is left out.
  const watches = sent.filter((night) => !sent.some((other) => other !== night && night.window && other.window
    && overlapMs(night.window, other.window) > 0 && (other.asleep! > night.asleep! || (other.asleep === night.asleep && other.day > night.day))));
  const watchByDay = new Map(watches.map((night) => [night.day, night]));
  const candidates: Array<{ ring: DeviceNight; watch: DeviceNight; shared: number }> = [];
  for (const ring of rings) {
    if (!ring.window) continue;
    for (const shift of [-1, 0, 1]) {
      const watch = watchByDay.get(shiftDay(ring.day, shift));
      if (!watch?.window) continue;
      const shared = overlapMs(ring.window, watch.window);
      if (shared > 0) candidates.push({ ring, watch, shared });
    }
  }
  candidates.sort((a, b) => b.shared - a.shared || a.ring.day.localeCompare(b.ring.day));
  const ringTaken = new Map<DeviceNight, { watch: DeviceNight; shared: number }>();
  const watchTaken = new Set<DeviceNight>();
  for (const c of candidates) {
    if (ringTaken.has(c.ring) || watchTaken.has(c.watch)) continue;
    ringTaken.set(c.ring, { watch: c.watch, shared: c.shared });
    watchTaken.add(c.watch);
  }
  const out = new Map<string, NightPair>();
  for (const ring of rings) {
    const hit = ringTaken.get(ring);
    out.set(ring.day, { day: ring.day, ring, watch: hit?.watch ?? null, watchCounts: hit ? wornThroughout(ring, hit.watch) : false, overlap: hit ? hit.shared / 3_600_000 : null });
  }
  for (const watch of watches) {
    if (watchTaken.has(watch) || out.has(watch.day)) continue;
    out.set(watch.day, { day: watch.day, ring: null, watch, watchCounts: true, overlap: null });
  }
  return new Map([...out.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** The devices a night is built from. */
export function nightBuilt(pair: NightPair | null | undefined): string | null {
  if (!pair) return null;
  if (pair.ring && pair.watch && pair.watchCounts) return "Oura ring and Apple Watch";
  if (pair.ring && pair.watch) return "Oura ring (Watch not worn all night)";
  if (pair.ring) return "Oura ring";
  return pair.watch ? "Apple Watch only" : null;
}
/** The devices that count that night, each with its own share of a part. */
const counted = (pair: NightPair) => [pair.ring, pair.watch && pair.watchCounts ? pair.watch : null].filter((n): n is DeviceNight => n !== null);

// MARK: - Sleep s1

/** The fixed need the time asleep is scored against. A usual can sit near 6 h, so it is never scored against the user's usual alone. */
export const sleepNeedHours = 8;
type SleepKey = "asleep" | "restorative" | "efficiency" | "awake" | "bedtime" | "wake";
/**
 * Sleep s1's parts: weight in the score, and each device's share of the part when both count (the ring
 * leads where it measures better, stages and wake; time asleep and timing are shared evenly).
 */
export const sleepParts: Record<SleepKey, { title: string; weight: number; ring: number; watch: number }> = {
  asleep: { title: "Time asleep", weight: 0.40, ring: 0.5, watch: 0.5 },
  restorative: { title: "Deep and REM sleep", weight: 0.15, ring: 0.6, watch: 0.4 },
  efficiency: { title: "Efficiency", weight: 0.10, ring: 0.6, watch: 0.4 },
  awake: { title: "Awake after falling asleep", weight: 0.15, ring: 0.6, watch: 0.4 },
  bedtime: { title: "Bedtime", weight: 0.10, ring: 0.5, watch: 0.5 },
  wake: { title: "Wake time", weight: 0.10, ring: 0.5, watch: 0.5 },
};
/** The targets, straight lines between "zero" and "full" (written down on the formula card). */
export const sleepTargets = {
  /** Hours asleep: 3 h scores 0, the need (8 h) scores 100. */
  asleep: { zero: 3, full: sleepNeedHours },
  /** Deep plus REM as a share of time asleep: 15% scores 0, 40% scores 100. */
  restorative: { zero: 0.15, full: 0.40 },
  /** Asleep over in bed: 65% scores 0, 90% scores 100. */
  efficiency: { zero: 0.65, full: 0.90 },
  /** Minutes awake after falling asleep: 90 scores 0, 15 or fewer score 100. */
  awake: { zero: 90, full: 15 },
  /** Minutes from the user's usual bedtime or wake time (the median of their last 14 nights, at least 5): 240 scores 0, 30 or fewer score 100. */
  timing: { zero: 240, full: 30 },
} as const;
export const regularityNights = 14;
const regularityNeeded = 5;

/**
 * One part of a score. `reading` names each device when both counted ("7h 11m ring, 8h 12m Watch"), never a
 * blend neither device measured; `single` is the one figure to name in words: the ring's when it recorded
 * the night, else the Watch's (main, 1 Dec 2026). The score itself still uses the blend.
 */
export type ScorePart = { key: string; title: string; reading: string; usual: string; score: number; weight: number; phrase: string; single?: string };
export type SleepResult = {
  day: string; version: typeof sleepVersion; value: number; band: string; built: string; parts: ScorePart[];
  /** Time asleep as one figure (seconds): the ring's when it recorded the night, else the Watch's. Never the blend. */
  asleep: number;
  /** Time asleep the score used (seconds): the devices that counted, 50/50. Internal: never shown. */
  blendedAsleep: number;
};
/** Sleep bands in plain words: 85 and over Excellent, 70 to 84 Good, 55 to 69 Fair, 40 to 54 Low, under 40 Very low. */
export function sleepBand(value: number) {
  return value >= 85 ? "Excellent" : value >= 70 ? "Good" : value >= 55 ? "Fair" : value >= 40 ? "Low" : "Very low";
}
/**
 * The main reasons a night's Sleep is low, in a few plain words: the parts under 60 that cost the most
 * (weight × points short of 100), at most `count`. For the day summary when Sleep is Fair or lower.
 */
export function sleepReasons(result: SleepResult | null | undefined, count = 2): string[] {
  if (!result) return [];
  const words = (part: ScorePart) => {
    const usual = part.usual.replace(/^Usual /, "");
    // One figure, from one device (the ring's when it recorded the night), never the two side by side.
    const one = part.single ?? part.reading;
    switch (part.key) {
      case "asleep": return `${one} asleep, against a need of ${hm(sleepNeedHours * 3600)}`;
      case "restorative": return `deep and REM sleep only ${one}`;
      case "efficiency": return `asleep only ${one} of the time in bed`;
      case "awake": return `${one.replace(/ min$/, "")} minutes awake after falling asleep`;
      case "bedtime": return `bedtime ${one}, usual ${usual}`;
      case "wake": return `woke at ${one}, usual ${usual}`;
      default: return `${part.title.toLowerCase()} ${one}`;
    }
  };
  return result.parts.filter((part) => part.score < 60)
    .sort((a, b) => b.weight * (100 - b.score) - a.weight * (100 - a.score))
    .slice(0, count).map(words);
}
const targetPhrase = (score: number) => (score >= 90 ? "On target" : score >= 60 ? "Close to target" : score >= 30 ? "Below target" : "Far below target");
const timingPhrase = (score: number) => (score >= 90 ? "Near your usual" : score >= 50 ? "Off your usual" : "Far off your usual");

/** Each device's own reading of a part, the ring first; only the devices that have one. */
function each(nights: DeviceNight[], read: (night: DeviceNight) => number | null) {
  return nights.flatMap((night) => { const value = read(night); return value === null || !Number.isFinite(value) ? [] : [[night.device, value] as const]; })
    .sort((a, b) => (a[0] === b[0] ? 0 : a[0] === "ring" ? -1 : 1));
}
/** A part's reading as text: each device's own figure when both counted ("7h 11m ring, 8h 12m Watch"), one figure otherwise. */
function readingOf(values: ReadonlyArray<readonly [Device, number]>, write: (value: number) => string) {
  return values.length === 1 ? write(values[0]![1]) : values.map(([device, value]) => `${write(value)} ${device === "ring" ? "ring" : "Watch"}`).join(", ");
}

/** One part's reading pooled over the devices that count, by the part's device shares; null when none has it. */
function pooled(nights: DeviceNight[], key: SleepKey, read: (night: DeviceNight) => number | null) {
  let sum = 0;
  let weight = 0;
  for (const night of nights) {
    const value = read(night);
    if (value === null || !Number.isFinite(value)) continue;
    const share = sleepParts[key][night.device];
    sum += share * value;
    weight += share;
  }
  return weight > 0 ? sum / weight : null;
}

function createSleep(pairs: Map<string, NightPair>) {
  const memo = new Map<string, SleepResult | null>();
  const clockOf = (pair: NightPair, key: "bedtime" | "wake") => pooled(counted(pair), key, (n) => (n.window ? (key === "bedtime" ? n.window.bed : n.window.wake) : null));
  /** The user's usual bedtime or wake time: the median of the last 14 nights before `day` (at least 5). */
  function usualClock(day: string, key: "bedtime" | "wake") {
    const values: number[] = [];
    for (let back = 1; back <= regularityNights; back++) {
      const pair = pairs.get(shiftDay(day, -back));
      const value = pair ? clockOf(pair, key) : null;
      if (value !== null) values.push(value);
    }
    return values.length >= regularityNeeded ? median(values) : null;
  }

  function sleepOn(day: string): SleepResult | null {
    if (memo.has(day)) return memo.get(day)!;
    const pair = pairs.get(day);
    let result: SleepResult | null = null;
    const nights = pair ? counted(pair) : [];
    const asleep = pooled(nights, "asleep", (n) => n.asleep);
    if (pair && asleep !== null) {
      const parts: ScorePart[] = [];
      /** Adds a part scored from the blend, its reading each device's own figure, and its single figure the first (the ring's when there). */
      const add = (key: SleepKey, score: number, values: ReadonlyArray<readonly [Device, number]>, write: (value: number) => string, usual: string, phrase: string) =>
        parts.push({ key, title: sleepParts[key].title, reading: readingOf(values, write), usual, score, weight: sleepParts[key].weight, phrase, single: write(values[0]![1]) });
      const t = sleepTargets;
      const hours = asleep / 3600;
      const asleepScore = between(hours, t.asleep.zero, t.asleep.full);
      const asleepEach = each(nights, (n) => n.asleep);
      add("asleep", asleepScore, asleepEach, hm, `Need ${hm(sleepNeedHours * 3600)}`, targetPhrase(asleepScore));
      const shareOf = (n: DeviceNight) => (n.restorative === null || !n.asleep ? null : n.restorative / n.asleep);
      const share = pooled(nights, "restorative", shareOf);
      if (share !== null) { const s = between(share, t.restorative.zero, t.restorative.full); add("restorative", s, each(nights, shareOf), (v) => `${percent(v)} of sleep`, `Target ${percent(t.restorative.full)}`, targetPhrase(s)); }
      const efficiencyOf = (n: DeviceNight) => (n.inBed && n.asleep ? Math.min(1, n.asleep / n.inBed) : null);
      const efficiency = pooled(nights, "efficiency", efficiencyOf);
      if (efficiency !== null) { const s = between(efficiency, t.efficiency.zero, t.efficiency.full); add("efficiency", s, each(nights, efficiencyOf), percent, `Target ${percent(t.efficiency.full)}`, targetPhrase(s)); }
      const awakeOf = (n: DeviceNight) => (n.awake === null ? null : n.awake / 60);
      const awake = pooled(nights, "awake", awakeOf);
      if (awake !== null) { const s = between(awake, t.awake.zero, t.awake.full); add("awake", s, each(nights, awakeOf), (v) => `${whole.format(v)} min`, `Target ${t.awake.full} min or less`, targetPhrase(s)); }
      for (const key of ["bedtime", "wake"] as const) {
        const at = clockOf(pair, key);
        const usual = usualClock(day, key);
        if (at === null || usual === null) continue;
        const s = between(Math.abs(at - usual), t.timing.zero, t.timing.full);
        const from = key === "bedtime" ? bedFrom : wakeFrom;
        add(key, s, each(nights, (n) => (n.window ? (key === "bedtime" ? n.window.bed : n.window.wake) : null)), (v) => clockText(v, from), `Usual ${clockText(usual, from)}`, timingPhrase(s));
      }
      const weight = parts.reduce((sum, part) => sum + part.weight, 0);
      const value = Math.round(parts.reduce((sum, part) => sum + part.weight * part.score, 0) / weight);
      result = { day, version: sleepVersion, value, band: sleepBand(value), built: nightBuilt(pair)!, parts, asleep: Math.round(asleepEach[0]![1]), blendedAsleep: Math.round(asleep) };
    }
    memo.set(day, result);
    return result;
  }
  return sleepOn;
}

// MARK: - Recovery v3

/** Each device's share of a signal when both count that night (the ring's HRV against ECG is within 6 to 7%, the Watch's against a chest strap about 29%). */
export const recoveryDeviceWeights: Record<Signal, Record<Device, number>> = {
  hrv: { ring: 0.8, watch: 0.2 }, heart: { ring: 0.6, watch: 0.4 }, sleep: { ring: 0.5, watch: 0.5 },
  breathing: { ring: 0.5, watch: 0.5 }, temperature: { ring: 0.6, watch: 0.4 },
};
const baselineNights = 60;
const lookBackDays = 90;
const nightsNeeded = 14;
const weightNeeded = 0.6;
const combinedFloor = 0.05;
const transform = (signal: Signal, value: number) => (signal === "hrv" ? Math.log(value) : value);
function strainOf(signal: Signal, z: number) {
  switch (signal) {
    case "hrv": return clamp(-z, -1, 3);
    case "heart": return clamp(z, -1, 3);
    case "sleep": return clamp(-z, -1, 3);
    default: return clamp(Math.max(0, z - 1), 0, 3);
  }
}
function phraseOf(signal: Signal, d: number) {
  if ((signal === "breathing" || signal === "temperature") && d === 0) return "Within your usual";
  if (d >= 1) return "Lowered the score a lot";
  if (d >= 0.25) return "Lowered the score";
  if (d <= -0.25) return "Lifted the score";
  return "Near your usual";
}
function writeSignal(signal: Signal, value: number) {
  switch (signal) {
    case "hrv": return `${whole.format(value)} ms`;
    case "heart": return `${whole.format(value)} bpm`;
    case "sleep": return hm(value * 3600);
    case "breathing": return `${tenth.format(value)} a minute`;
    case "temperature": return `${value > 0 ? "+" : value < 0 ? "−" : ""}${tenth.format(Math.abs(value))} °C`;
  }
}
/** "28 ms ring, 41 ms Watch" when both count; one device's text alone otherwise. */
const byDevice = (texts: Array<[Device, string]>) => (texts.length === 1 ? texts[0]![1] : texts.map(([device, text]) => `${text} ${device === "ring" ? "ring" : "Watch"}`).join(", "));

/** The v2 part shape, so the phone draws v3's parts with the same code. */
export type RecoveryV3Part = LastNightResult["parts"][number];
export type RecoveryV3Result = Omit<LastNightResult, "version" | "device"> & {
  version: typeof recoveryV3Version; source: "r" | "w" | "b"; built: string;
};

function createRecoveryV3(pairs: Map<string, NightPair>, ill: ReadonlySet<string>) {
  const sorted = [...pairs.values()];
  const index = new Map(sorted.map((pair, i) => [pair.day, i]));
  const deviceNight = (pair: NightPair, device: Device) => (device === "ring" ? pair.ring : pair.watch && pair.watchCounts ? pair.watch : null);
  const baselines = new Map<string, { m: number; s: number; n: number } | null>();
  /** The previous 60 valid nights from the same device that counted, before `day`, within 90 days, without ill nights (as v2). */
  function baseline(signal: Signal, device: Device, day: string) {
    const key = `${signal}|${device}|${day}`;
    if (baselines.has(key)) return baselines.get(key)!;
    const from = shiftDay(day, -lookBackDays);
    const values: number[] = [];
    const start = index.has(day) ? index.get(day)! - 1 : sorted.length - 1;
    for (let i = start; i >= 0 && values.length < baselineNights; i--) {
      const pair = sorted[i]!;
      if (pair.day >= day) continue;
      if (pair.day < from) break;
      const raw = deviceNight(pair, device)?.rec[signal];
      if (ill.has(pair.day) || raw === undefined) continue;
      values.push(transform(signal, raw));
    }
    const result = values.length >= nightsNeeded ? { m: median(values), s: Math.max(1.4826 * mad(values), recoveryFloors[signal]), n: values.length } : null;
    baselines.set(key, result);
    return result;
  }

  /** Whether a Watch reading entered one of the night's parts (it needs 14 Watch nights of its own first). */
  const watchUsed = new Map<string, boolean>();
  function partsOf(day: string): RecoveryV3Part[] {
    const pair = pairs.get(day);
    if (!pair) return [];
    const parts: RecoveryV3Part[] = [];
    watchUsed.set(day, false);
    for (const signal of signals) {
      let zSum = 0; let dSum = 0; let share = 0; let n = Infinity;
      const raw: Array<[Device, string]> = [];
      const usual: Array<[Device, string]> = [];
      let rawValue = 0; let usualValue = 0;
      for (const device of ["ring", "watch"] as const) {
        const value = deviceNight(pair, device)?.rec[signal];
        if (value === undefined) continue;
        const base = baseline(signal, device, day);
        if (!base) continue;
        const z = (transform(signal, value) - base.m) / base.s;
        const w = recoveryDeviceWeights[signal][device];
        zSum += w * z; dSum += w * strainOf(signal, z); share += w; n = Math.min(n, base.n);
        if (device === "watch") watchUsed.set(day, true);
        const usualHere = signal === "hrv" ? Math.exp(base.m) : base.m;
        // The Watch's wrist temperature is absolute: it is shown as its distance from the user's own usual.
        const shown = signal === "temperature" && device === "watch" ? value - base.m : value;
        const shownUsual = signal === "temperature" && device === "watch" ? 0 : usualHere;
        raw.push([device, writeSignal(signal, shown)]);
        usual.push([device, writeSignal(signal, shownUsual)]);
        rawValue += w * shown; usualValue += w * shownUsual;
      }
      if (!share) continue;
      const d = dSum / share;
      parts.push({
        signal, title: signalTitles[signal], raw: rawValue / share, rawText: byDevice(raw), usual: usualValue / share, usualText: byDevice(usual),
        z: Math.round((zSum / share) * 100) / 100, d: Math.round(d * 100) / 100, weight: recoveryWeights[signal], phrase: phraseOf(signal, d), baselineNights: n,
      });
    }
    return parts;
  }

  const combined = new Map<string, number | null>();
  function combinedOf(day: string) {
    if (combined.has(day)) return combined.get(day)!;
    const parts = partsOf(day);
    const weight = parts.reduce((sum, part) => sum + part.weight, 0);
    const core = parts.some((part) => part.signal === "hrv" || part.signal === "heart");
    // The unrounded d of each part, so the history is not rounded twice.
    const value = weight >= weightNeeded - 1e-9 && core ? parts.reduce((sum, part) => sum + part.weight * part.d, 0) / weight : null;
    combined.set(day, value);
    return value;
  }
  function history(day: string) {
    const values: number[] = [];
    const start = index.has(day) ? index.get(day)! - 1 : sorted.length - 1;
    for (let i = start; i >= 0 && values.length < baselineNights; i--) {
      const pair = sorted[i]!;
      if (pair.day >= day) continue;
      const value = combinedOf(pair.day);
      if (value !== null) values.push(value);
    }
    return values;
  }
  const memo = new Map<string, RecoveryV3Result | null>();
  function lastNight(day: string): RecoveryV3Result | null {
    if (memo.has(day)) return memo.get(day)!;
    const pair = pairs.get(day);
    let result: RecoveryV3Result | null = null;
    if (pair) {
      const parts = partsOf(day);
      // "b" only when a Watch reading entered a part: until the Watch has 14 nights of its own, a night it
      // counted for is still scored from the ring alone, and says so.
      const used = watchUsed.get(day) === true;
      const source = pair.ring ? (used ? "b" : "r") : "w";
      const built = pair.ring && !used ? (pair.watch && pair.watchCounts ? "Oura ring (Watch history still building)" : nightBuilt(pair)!) : nightBuilt(pair)!;
      const D = combinedOf(day);
      const past = history(day);
      const strong = parts.filter((part) => ((part.signal === "heart" || part.signal === "breathing" || part.signal === "temperature") && part.z >= 2) || (part.signal === "hrv" && part.z <= -2)).length;
      let centred: number | null = null;
      if (D !== null && past.length >= nightsNeeded) {
        const scale = Math.max(1.4826 * mad(past), combinedFloor);
        centred = clamp(Math.round(100 * normalShare(-(D - median(past)) / scale)), 1, 99);
      }
      const display = centred === null ? null : displayValue(centred);
      result = {
        day, version: recoveryV3Version, source, built, D: D === null ? null : Math.round(D * 1000) / 1000, centred, display,
        band: display === null ? null : bandOf(display), coverage: `Based on ${parts.length} of 5 signals, ${built}`,
        signalsPresent: parts.length, weightPresent: Math.round(parts.reduce((sum, part) => sum + part.weight, 0) * 100) / 100,
        parts, several: strong >= 2, historyNights: past.length,
      };
    }
    memo.set(day, result);
    return result;
  }
  return lastNight;
}

// MARK: - Strain t2

/** One finished NavFit session on the day it started: minutes, and the user's effort 1 to 10 when given. */
export type StrengthSession = { m: number; e: number | null };
/** Heart-rate reserve zones (Karvonen): the share of the way from resting to maximum heart rate where each zone starts. */
export const zoneStarts = [0.5, 0.6, 0.7, 0.8, 0.9] as const;
/** The strain load's parts, written down on the formula card. */
export const strainRules = {
  /** Resting heart rate: the median of watchRestingHeartRate over the 90 days before the day (at least 7), else 60. */
  restDays: 90, restNeeded: 7, restDefault: 60,
  /**
   * Maximum heart rate: over the 180 days up to the day, each day's top is the highest 10 bpm band they spent
   * at least 2 minutes in, taken at its middle (185 for 180 to 189, 195 for 190 or more). The second highest
   * day's top is used, so one odd day cannot set it, and never less than resting plus 60 or 170 (a low
   * maximum would put ordinary walking in high zones). Fewer than 2 such days: 185.
   */
  maxDays: 180, maxBandMinutes: 2, maxDefault: 185, maxFloor: 170,
  /** Points: each minute in zone 1 to 5 counts 1 to 5 (Edwards); a NavFit session adds minutes × effort ÷ 5 (effort 5 when not given); 200 steps add 1 point. */
  strengthEffortDefault: 5, strengthDivisor: 5, stepsPerPoint: 200,
  /**
   * 0 to 100 against the user's own last 90 days with heart-rate bands (at least 14, else a usual day of 120 points
   * and a hard day of 400): their median day reads 50 and straight up from 0; above it,
   * 50 + 40 × ln(load ÷ median) ÷ ln(hard ÷ median), so their 95th-percentile day reads 90, limited to 100.
   */
  spreadDays: 90, spreadNeeded: 14, usualDefault: 120, hardDefault: 400, hardShare: 0.95,
} as const;

export type StrainResult = {
  day: string; version: typeof strainVersion | "v1"; value: number; built: string; parts: ScorePart[];
  /** t2 only: the day's points, and the heart rates the zones used. */
  load?: number; restHr?: number; maxHr?: number; zoneMinutes?: number[];
};
const bandMiddle = (floor: number) => floor + 5;
/** A day counts for t2 when the Watch's heart rate covers at least 6 hours of it (a barely worn day stays on v1). */
export const bandsCoveredMinutes = 360;
function hasBands(row: AppleDay | undefined) {
  if (!row) return false;
  if (typeof row.hrCoveredMinutes === "number") return row.hrCoveredMinutes >= bandsCoveredMinutes;
  return hrBandKeys.some((key) => (row[key] ?? 0) > 0);
}

function createStrain(input: {
  apple: readonly AppleDay[]; steps: (day: string) => number | null;
  navfitMinutes: ReadonlyMap<string, number>; strength: ReadonlyMap<string, ReadonlyArray<StrengthSession>>;
}) {
  const rows = new Map(input.apple.map((row) => [row.day, row]));
  const r = strainRules;
  function restOn(day: string) {
    const values: number[] = [];
    for (let back = 1; back <= r.restDays; back++) { const v = positive(rows.get(shiftDay(day, -back))?.watchRestingHeartRate); if (v !== null) values.push(v); }
    return values.length >= r.restNeeded ? median(values) : r.restDefault;
  }
  const topOf = (row: AppleDay | undefined) => {
    if (!row) return null;
    for (let i = hrBandFloors.length - 1; i >= 0; i--) if ((row[hrBandKeys[i]!] ?? 0) >= r.maxBandMinutes) return bandMiddle(hrBandFloors[i]!);
    return null;
  };
  function maxOn(day: string, rest: number) {
    const tops: number[] = [];
    for (let back = 0; back < r.maxDays; back++) { const top = topOf(rows.get(shiftDay(day, -back))); if (top !== null) tops.push(top); }
    tops.sort((a, b) => b - a);
    return Math.max(tops.length >= 2 ? tops[1]! : r.maxDefault, rest + 60, r.maxFloor);
  }
  const sessionsOn = (day: string) => input.strength.get(day) ?? [];
  const loads = new Map<string, ReturnType<typeof loadOf>>();
  function loadOf(day: string) {
    const row = rows.get(day);
    if (!hasBands(row)) return null;
    const rest = restOn(day);
    const max = maxOn(day, rest);
    const zoneMinutes = [0, 0, 0, 0, 0];
    for (let i = 0; i < hrBandFloors.length; i++) {
      const minutes = row![hrBandKeys[i]!] ?? 0;
      if (!(minutes > 0)) continue;
      const reserve = (bandMiddle(hrBandFloors[i]!) - rest) / (max - rest);
      let zone = -1;
      for (let z = zoneStarts.length - 1; z >= 0; z--) if (reserve >= zoneStarts[z]!) { zone = z; break; }
      if (zone >= 0) zoneMinutes[zone] += minutes;
    }
    const cardio = zoneMinutes.reduce((sum, minutes, z) => sum + minutes * (z + 1), 0);
    const sessions = sessionsOn(day);
    const strength = sessions.reduce((sum, s) => sum + (s.m * (s.e ?? r.strengthEffortDefault)) / r.strengthDivisor, 0);
    const steps = input.steps(day) ?? 0;
    const stepPoints = steps / r.stepsPerPoint;
    return { rest, max, zoneMinutes, cardio, strength, sessions, steps, stepPoints, total: cardio + strength + stepPoints };
  }
  const load = (day: string) => { if (!loads.has(day)) loads.set(day, loadOf(day)); return loads.get(day)!; };
  function anchors(day: string) {
    const values: number[] = [];
    for (let back = 1; back <= r.spreadDays; back++) { const got = load(shiftDay(day, -back)); if (got) values.push(got.total); }
    if (values.length < r.spreadNeeded) return { usual: r.usualDefault, hard: r.hardDefault, days: values.length };
    values.sort((a, b) => a - b);
    const usual = Math.max(1, quantileOf(values, 0.5));
    const hard = Math.max(usual * 1.5, quantileOf(values, r.hardShare));
    return { usual, hard, days: values.length };
  }
  const mapped = (points: number, usual: number, hard: number) =>
    Math.round(points <= usual ? 50 * (points / usual) : Math.min(100, 50 + (40 * Math.log(points / usual)) / Math.log(hard / usual)));

  const memo = new Map<string, StrainResult | null>();
  function strainOn(day: string): StrainResult | null {
    if (memo.has(day)) return memo.get(day)!;
    const got = load(day);
    let result: StrainResult | null = null;
    if (got) {
      const { usual, hard } = anchors(day);
      const value = mapped(got.total, usual, hard);
      const count = got.sessions.length;
      const built = count ? `Apple Watch heart rate, steps and ${count} NavFit session${count === 1 ? "" : "s"}` : "Apple Watch heart rate and steps";
      const share = (points: number) => (got.total > 0 ? Math.round((points / got.total) * 100) / 100 : 0);
      const phrase = (points: number) => { const s = share(points); return s >= 0.5 ? "Most of today's strain" : s >= 0.2 ? "Part of today's strain" : s > 0 ? "A little of today's strain" : "None today"; };
      const inZones = got.zoneMinutes.reduce((a, b) => a + b, 0);
      const parts: ScorePart[] = [
        { key: "cardio", title: "Heart rate", reading: `${whole.format(inZones)} min in zones, ${whole.format(got.cardio)} points`, usual: `Zones from ${whole.format(got.rest)} to ${whole.format(got.max)} bpm`, score: mapped(got.cardio, usual, hard), weight: share(got.cardio), phrase: phrase(got.cardio) },
      ];
      if (count) {
        const minutes = got.sessions.reduce((sum, s) => sum + s.m, 0);
        const efforts = got.sessions.flatMap((s) => (s.e === null ? [] : [s.e]));
        parts.push({ key: "strength", title: "NavFit sessions", reading: `${count} session${count === 1 ? "" : "s"}, ${whole.format(minutes)} min${efforts.length ? `, effort ${efforts.join(" and ")}` : ""}`, usual: "Minutes × effort ÷ 5", score: mapped(got.strength, usual, hard), weight: share(got.strength), phrase: phrase(got.strength) });
      }
      parts.push({ key: "steps", title: "Steps", reading: `${whole.format(got.steps)} steps`, usual: "200 steps a point", score: mapped(got.stepPoints, usual, hard), weight: share(got.stepPoints), phrase: phrase(got.stepPoints) });
      result = {
        day, version: strainVersion, value, built, parts, load: Math.round(got.total * 10) / 10,
        restHr: Math.round(got.rest * 10) / 10, maxHr: got.max, zoneMinutes: got.zoneMinutes.map((m) => Math.round(m * 10) / 10),
      };
    } else {
      // No heart-rate bands that day: Strain v1, half steps and half workout minutes.
      const steps = input.steps(day);
      const minutes = withNavfitMinutes(rows.get(day)?.workoutMinutes, input.navfitMinutes.get(day));
      const value = strainV1(steps, minutes);
      if (value !== null) {
        result = {
          day, version: "v1", value, built: "Steps and workout minutes (no Watch heart rate)", parts: [
            { key: "steps", title: "Steps", reading: steps === null ? "No reading" : `${whole.format(steps)} steps`, usual: "10,000 fill half", score: steps === null ? 0 : Math.round(100 * Math.min(1, steps / 10_000)), weight: 0.5, phrase: "Half of the figure" },
            { key: "workouts", title: "Workout minutes", reading: minutes === null ? "No workout" : `${whole.format(minutes)} min`, usual: "60 fill half", score: minutes === null ? 0 : Math.round(100 * Math.min(1, minutes / 60)), weight: 0.5, phrase: "Half of the figure" },
          ],
        };
      }
    }
    memo.set(day, result);
    return result;
  }
  return { strainOn, load, anchors };
}

// MARK: - All three, for a person's days

export type ScoresInput = {
  oura: readonly OuraDay[]; apple: readonly AppleDay[];
  /** Steps of a day as the rings take them (the Watch first; on the day of the last upload the higher count). */
  steps: (day: string) => number | null;
  /** NavFit's own minutes by day for Strain v1 (sessions Apple Health does not have). */
  navfitMinutes?: ReadonlyMap<string, number>;
  /** Every finished NavFit session by the day it started, for Strain t2. */
  strength?: ReadonlyMap<string, ReadonlyArray<StrengthSession>>;
  /** Recovery v2 for a night (from createRecovery), for the shown Recovery while v2 is shown. */
  v2?: (day: string) => LastNightResult | null;
};
export type ShownRecovery = {
  value: number; band: Band; version: "v2" | "v3"; built: string;
  /** The night the number is from: the day itself, or within the week before when that night had too little. */
  day: string; source: "r" | "w" | "b";
};

export function createScores(input: ScoresInput) {
  const pairs = pairNights(input.oura, input.apple);
  const ill = new Set(input.apple.filter((row) => (row.tags ?? []).includes("ill")).map((row) => row.day));
  const sleep = createSleep(pairs);
  const recoveryV3 = createRecoveryV3(pairs, ill);
  const strain = createStrain({ apple: input.apple, steps: input.steps, navfitMinutes: input.navfitMinutes ?? new Map(), strength: input.strength ?? new Map() });

  /** The Recovery number shown for a day: the shown version's own night, or the latest of the week before it, named by its day. */
  function shownRecoveryOn(day: string, version: "v2" | "v3" = shownRecovery): ShownRecovery | null {
    for (let back = 0; back < 7; back++) {
      const key = shiftDay(day, -back);
      if (version === "v3") {
        const r = recoveryV3(key);
        if (r?.display != null && r.band) return { value: r.display, band: r.band, version, built: r.built, day: key, source: r.source };
      } else {
        const r = input.v2?.(key);
        if (r?.display != null && r.band) return { value: r.display, band: r.band, version, built: r.device === "ring" ? "Oura ring" : "Apple Watch only", day: key, source: r.device === "ring" ? "r" : "w" };
      }
    }
    return null;
  }
  /** The three numbers and their lines for one day, as the rings, the phone and the card show them. */
  function dayScores(day: string) {
    const s = sleep(day);
    const recovery = shownRecoveryOn(day);
    const t = strain.strainOn(day);
    return {
      scores: { sleep: s?.value ?? null, recovery: recovery?.value ?? null, strain: t?.value ?? null },
      built: { sleep: s?.built ?? null, recovery: recovery ? (recovery.day === day ? recovery.built : `${recovery.built}, from ${shortDay(recovery.day)}`) : null, strain: t?.built ?? null },
    };
  }
  return { pairs, sleep, recoveryV3, strain: strain.strainOn, strainLoad: strain.load, strainAnchors: strain.anchors, shownRecoveryOn, dayScores };
}
export type Scores = ReturnType<typeof createScores>;

const shortDayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shortDay = (day: string) => shortDayFormat.format(Date.parse(day + "T00:00:00Z"));

/** A part as the feeds send it (contract: nx.p and tx.p): k, t, r, u, s, w, ph. */
export const partOut = (part: ScorePart) => ({ k: part.key, t: part.title, r: part.reading, u: part.usual, s: part.score, w: part.weight, ph: part.phrase });

/** The day's Watch time asleep from its whole night (never the split `watchSleepSeconds`). */
export const watchAsleep = (row: AppleDay | undefined) => positive(row?.watchAsleepSeconds);
