// The whole BB Health card, day by day, for the NavFit app on the phone: the three scores, every
// measure with its text, where it came from and where it stands against its own last 30 days. The
// phone draws from this answer alone, so it needs to know none of the rules behind the figures.
// From outside: GET <bb address>/api/v1/plugins/navaigate-skin/http/health/days?days=90
import type { z } from "zod";
import { healthHistoryDays, localDateKey, type AppleHealthDay, type AppleHealthSnapshot, type HealthDayNote } from "./health-data";
import { hasPhoneToken } from "./server-health-ingest";
import type { OuraDetail, ouraSnapshotSchema } from "./server-oura";
import { dayKeys, position, shiftDay, standing, strain, withNavfitMinutes, workoutMinutesByDay, type Standing } from "./src/health-view";
import { summariesForFeed, type SummaryOut, type SummaryVersion } from "./server-summary";
import { bandWords, createRecovery, recoveryNights, recoveryVersion, recoveryWeights, weekCount, type Band, type LastNightResult, type TrendResult } from "./server-recovery";
import { createScores, partOut, shownRecovery, type StrengthSession } from "./navfit-scores";

export const healthDaysPath = "/health/days";
export const defaultHealthDays = 90;
type Oura = z.infer<typeof ouraSnapshotSchema>;
type OuraDay = Oura["days"][number];
type OuraField = keyof Omit<OuraDay, "day" | OuraDetail>;
type AppleField = keyof Omit<AppleHealthDay, "day" | HealthDayNote>;

export type Colour = "blue" | "violet" | "green" | "gold";
export type Format = "duration" | "whole" | "tenth";

/** How each measure is described once, at the top of the answer. */
export type MeasureInfo = {
  key: string;
  title: string;
  /** The short name for a chip or a small tile. */
  short: string;
  group: "recovery" | "activity" | "body";
  unit: string | null;
  /** "daily", or "sometimes" for a reading taken now and then (weight, VO2 max): the newest one is carried forward. */
  taken: "daily" | "sometimes";
  colour: Colour;
  /** How the phone writes a figure it works out itself (the 30-day median line). */
  format: Format;
  /** The trend joins its readings across empty days instead of leaving a gap. */
  joins: boolean;
  /** A 0 to 100 score: the trend is drawn on a fixed scale. */
  score: boolean;
  /** What the tile says on a day without a reading, when that is not "No reading". */
  none: string | null;
};

/**
 * One measure on one day, with short keys to keep a year of days small:
 * v the number, t the text, s where it came from (a letter, spelt out once in `sources`),
 * p where it stands against its last 30 days (left out when there is too little to say), g where it
 * sits from the 30-day low (0) to the 30-day high (1), and so true when it is a total of today that
 * is still growing (it gets no standing).
 */
export type Reading = { v: number; t: string; s: SourceCode; p?: Standing; g?: number; so?: true };
export type SourceCode = "O" | "W" | "H";
export const healthSources: Record<SourceCode, string> = { O: "Oura", W: "Apple Watch", H: "Apple Health" };
/**
 * One calendar day: d the day, st strain, re recovery, sl sleep, m the measures that have a reading.
 * Optional, and left out when there is nothing to say: rp and sp Oura's readiness and sleep part
 * scores, as lists in the order of that kind's parts in `parts` (null for a part Oura did not give, and
 * no trailing nulls), n the night's detail from Oura (keys spelt out once in `nightKeys`), and from the
 * morning tap in NavFit: f how the user felt against a usual morning (1 much worse, 3 usual, 5 much better),
 * tg the tags they switched on about the night before, dr the drinks if they counted them, fa when they rated
 * and fs true when the recovery score was already on screen as they rated. The rating goes out on the last
 * 90 days only, to keep a year small; the Mac keeps every day of it.
 */
export type DayRow = {
  d: string; st: number | null; re: number | null; sl: number | null; m: Record<string, Reading>;
  rp?: Array<number | null>; sp?: Array<number | null>; n?: NightDetail; f?: number; tg?: string[]; dr?: number; fa?: string; fs?: boolean;
  /**
   * NavFit Recovery (the shown version, `recovery.version`) for the night that ended on this day: lv the
   * value the user sees, lb its band, and ls "w" when the night was scored from the Watch alone, "b" when both
   * devices counted (v3 only); left out for the ring alone, the usual case. See `recovery`.
   */
  lv?: number; lb?: Band; ls?: "r" | "w" | "b";
  /** The detail of the shown Recovery, on the last seven days only (see `RecoveryDetail`); cv is its "Built from" line. */
  lx?: RecoveryDetail;
  /**
   * NavFit's own Sleep s1 and Strain t2 (contract CONTRACT_v1), left out when unknown: ns the Sleep for the
   * night that ended on this day and nb its band word, ts the day's Strain (v1 on a day without Watch heart
   * rate); nx and tx their "Built from" line and parts, on the last seven days only.
   */
  ns?: number; nb?: string; nx?: ScoreDetail; ts?: number; tx?: ScoreDetail;
  /** The day's written summary on the last seven days only: the latest version, and every version today (see server-summary.ts). */
  sm?: SummaryOut[];
};
/**
 * v2's detail for one day: c the centred value (50 the user's middle night), cv the coverage line, ne true
 * when there is not enough to give a number, sv true when several overnight signals are outside the user's
 * usual range, p the parts, t the 7-day Trend.
 */
export type RecoveryDetail = {
  c?: number; cv: string; ne?: true; sv?: true;
  p: Array<{ k: string; t: string; r: string; u: string; z: number; d: number; w: number; ph: string }>;
  /** The week: w the count of the last 7 nights' bands, l the factual lines. No weekly score is sent (29 Nov). */
  t?: { w?: string; l: string[] };
};
/** s1's or t2's detail for one day: cv the "Built from" line, p the parts (k, t, r, u, s 0 to 100, w 0 to 1, ph). */
export type ScoreDetail = { cv: string; p: Array<ReturnType<typeof partOut>> };
/** NavFit Recovery, described once: the shown version, the weights, the band and source words. */
export const recoveryInfo = {
  version: shownRecovery === "v3" ? "v3" : recoveryVersion,
  weights: recoveryWeights,
  bands: bandWords,
  sources: { r: "ring", w: "watch-only", b: "ring and Watch" },
  note: "The weights are NavFit's own. No vendor publishes its formula.",
};
/**
 * The night's detail. bs and be: went to bed and got up, in minutes from midnight at the start of the
 * day the night ended (so 23:30 the evening before is -30). The lengths are whole minutes.
 */
export type NightDetail = { bs?: number; be?: number; ib?: number; la?: number; dp?: number; rm?: number; li?: number; aw?: number; br?: number; ph?: string };

/** Oura's part scores ("contributors"), in the order the rows' rp and sp lists use. The same parts in the same order as Oura shows them. */
export const ouraPartList: Array<{ key: string; of: "readiness" | "sleep"; oura: string; title: string }> = [
  { key: "pn", of: "readiness", oura: "previous_night", title: "Previous night" },
  { key: "sb", of: "readiness", oura: "sleep_balance", title: "Sleep balance" },
  { key: "hb", of: "readiness", oura: "hrv_balance", title: "HRV balance" },
  { key: "rh", of: "readiness", oura: "resting_heart_rate", title: "Resting heart rate" },
  { key: "bt", of: "readiness", oura: "body_temperature", title: "Body temperature" },
  { key: "ri", of: "readiness", oura: "recovery_index", title: "Recovery index" },
  { key: "ab", of: "readiness", oura: "activity_balance", title: "Activity balance" },
  { key: "pa", of: "readiness", oura: "previous_day_activity", title: "Previous day activity" },
  { key: "sr", of: "readiness", oura: "sleep_regularity", title: "Sleep regularity" },
  { key: "ts", of: "sleep", oura: "total_sleep", title: "Total sleep" },
  { key: "ef", of: "sleep", oura: "efficiency", title: "Efficiency" },
  { key: "rs", of: "sleep", oura: "restfulness", title: "Restfulness" },
  { key: "rm", of: "sleep", oura: "rem_sleep", title: "REM sleep" },
  { key: "dp", of: "sleep", oura: "deep_sleep", title: "Deep sleep" },
  { key: "la", of: "sleep", oura: "latency", title: "Latency" },
  { key: "ti", of: "sleep", oura: "timing", title: "Timing" },
];
export const nightKeys: Record<keyof NightDetail, string> = {
  bs: "Went to bed (minutes from midnight)", be: "Got up (minutes from midnight)", ib: "Time in bed (minutes)",
  la: "Time to fall asleep (minutes)", dp: "Deep sleep (minutes)", rm: "REM sleep (minutes)", li: "Light sleep (minutes)",
  aw: "Awake in bed (minutes)", br: "Breathing rate (breaths a minute)",
  ph: "The stages every five minutes from going to bed: 1 deep, 2 light, 3 REM, 4 awake (the last 14 nights only)",
};
/** The tags the user can switch on with a rating. */
export const feelTags = { alcohol: "Alcohol", lateMeal: "Late meal", ill: "Ill", travel: "Travel" } as const;

/** One kind of Oura part scores as a list in the order of `ouraPartList`, leaving out parts this list does not know. */
export function partScores(parts: Record<string, number> | undefined, of: "readiness" | "sleep") {
  if (!parts) return undefined;
  const out = ouraPartList.filter((part) => part.of === of).map((part) => parts[part.oura] === undefined ? null : Math.round(parts[part.oura]!));
  while (out.length && out.at(-1) === null) out.pop();
  return out.length ? out : undefined;
}

/** Minutes from midnight at the start of `day` for an Oura local time ("2026-11-27T23:30:00+01:00" on 2026-11-28 is -30). */
export function clockMinutes(local: string | undefined, day: string): number | undefined {
  const hit = local ? /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(local) : null;
  if (!hit) return undefined;
  const dayShift = Math.round((Date.parse(hit[1] + "T00:00:00Z") - Date.parse(day + "T00:00:00Z")) / 86_400_000);
  if (!Number.isFinite(dayShift) || Math.abs(dayShift) > 1) return undefined;
  return dayShift * 1440 + Number(hit[2]) * 60 + Number(hit[3]);
}

/** The night's detail with short keys, in whole minutes, and breathing to a tenth. */
export function nightDetail(night: OuraDay["night"], day: string, phases = false): NightDetail | undefined {
  if (!night) return undefined;
  const out: NightDetail = {};
  const put = (key: Exclude<keyof NightDetail, "ph">, value: number | undefined) => { if (value !== undefined && Number.isFinite(value)) out[key] = value; };
  put("bs", clockMinutes(night.bedStart, day));
  put("be", clockMinutes(night.bedEnd, day));
  const minutes = (seconds: number | undefined) => seconds === undefined ? undefined : Math.round(seconds / 60);
  put("ib", minutes(night.inBedSeconds));
  put("la", minutes(night.latencySeconds));
  put("dp", minutes(night.deepSeconds));
  put("rm", minutes(night.remSeconds));
  put("li", minutes(night.lightSeconds));
  put("aw", minutes(night.awakeSeconds));
  put("br", night.breathing === undefined ? undefined : Math.round(night.breathing * 10) / 10);
  if (phases && night.phases) out.ph = night.phases;
  return Object.keys(out).length ? out : undefined;
}

export type HealthDays = {
  ok: true;
  updatedAt: string;
  /** Today as the Mac sees it. The phone uses this, not its own calendar. */
  today: string;
  ouraCheckedAt: string | null;
  appleAt: string | null;
  sources: Record<SourceCode, string>;
  scores: Array<{ key: "strain" | "recovery" | "sleep"; title: string; note: string; colour: Colour }>;
  groups: Array<{ key: MeasureInfo["group"]; title: string }>;
  measures: MeasureInfo[];
  /** Oura's part scores, described once: the rows carry them under rp (readiness) and sp (sleep). */
  parts: typeof ouraPartList;
  /** The keys of a row's n, described once. */
  nightKeys: typeof nightKeys;
  /** The tags a row's tg may hold, with their words. */
  tags: typeof feelTags;
  /** NavFit recovery v2, described once; the rows carry lv, lb, ls and, for the last week, lx. */
  recovery: typeof recoveryInfo;
  /** Oldest first, one row for every calendar day asked for. */
  days: DayRow[];
};

type Spec = {
  title: string; short?: string; group: MeasureInfo["group"]; colour: Colour; ring?: OuraField; apple?: AppleField;
  appleFirst?: boolean; watch?: boolean; sparse?: boolean; join?: boolean; score?: boolean; running?: boolean;
  none?: string; unit?: string; format?: Format;
};

// The same list, words and choices as `measures` in src/oura-card.tsx.
const specs: Record<string, Spec> = {
  // The Watch's time asleep from its whole night (contract CONTRACT_v1), never the split watchSleepSeconds.
  sleepLength: { title: "Sleep duration", short: "Sleep", group: "recovery", colour: "blue", ring: "sleepSeconds", apple: "watchAsleepSeconds", watch: true, format: "duration" },
  overnightHrv: { title: "Overnight HRV (RMSSD)", short: "Overnight HRV", group: "recovery", colour: "violet", ring: "hrv", unit: "ms" },
  lowestHeartRate: { title: "Lowest overnight heart rate", short: "Lowest heart rate", group: "recovery", colour: "violet", ring: "restingHeartRate", unit: "bpm" },
  stress: { title: "Time stressed", group: "recovery", colour: "gold", ring: "stressSeconds", running: true, format: "duration" },
  watchHrv: { title: "Watch HRV (SDNN)", short: "Watch HRV", group: "recovery", colour: "violet", apple: "watchHrv", watch: true, unit: "ms" },
  watchRestingHeartRate: { title: "Watch resting heart rate", short: "Watch resting HR", group: "recovery", colour: "violet", apple: "watchRestingHeartRate", watch: true, unit: "bpm" },
  steps: { title: "Steps", group: "activity", colour: "green", ring: "steps", apple: "watchSteps", watch: true, appleFirst: true, running: true, format: "whole" },
  workoutMinutes: { title: "Workout duration", short: "Workout", group: "activity", colour: "green", apple: "workoutMinutes", join: true, running: true, none: "No workout", unit: "min" },
  ouraActivity: { title: "Oura activity score", short: "Oura activity", group: "activity", colour: "green", ring: "activity", score: true, running: true },
  vo2Max: { title: "VO₂ max", group: "body", colour: "green", apple: "vo2Max", sparse: true, unit: "ml/kg/min" },
  heartRateRecovery: { title: "Heart rate recovery", group: "body", colour: "green", apple: "heartRateRecovery", sparse: true, unit: "bpm" },
  weight: { title: "Weight", group: "body", colour: "blue", apple: "weightKg", sparse: true, unit: "kg" },
  bodyFat: { title: "Body fat", group: "body", colour: "blue", apple: "bodyFatPercent", sparse: true, unit: "%" },
  leanMass: { title: "Lean body mass", short: "Lean mass", group: "body", colour: "blue", apple: "leanMassKg", sparse: true, unit: "kg" },
};

export const healthMeasures: MeasureInfo[] = Object.entries(specs).map(([key, spec]) => ({
  key, title: spec.title, short: spec.short ?? spec.title, group: spec.group, unit: spec.unit ?? null,
  taken: spec.sparse ? "sometimes" : "daily", colour: spec.colour, format: spec.format ?? "tenth",
  joins: spec.sparse === true || spec.join === true, score: spec.score === true, none: spec.none ?? null,
}));

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const text = (spec: Spec, value: number) => {
  const format = spec.format ?? "tenth";
  const figure = format === "duration" ? duration(value) : format === "whole" ? whole.format(value) : tenth.format(value);
  return spec.unit ? `${figure} ${spec.unit}` : figure;
};
const share = (value: number) => Math.round(value * 100) / 100;

/** v2 for every night the Mac holds: last night by day, and the 7-day calculation (kept for study, never shown). */
export function recoveryResults(oura: Oura | null, apple: AppleHealthSnapshot, navfit: ReadonlyMap<string, number> = new Map()) {
  const nights = recoveryNights(oura?.days ?? [], apple?.days ?? []);
  const minutes = workoutMinutesByDay(apple?.days ?? [], navfit);
  const calc = createRecovery(nights, minutes);
  const lastNight = new Map<string, LastNightResult>();
  for (const night of nights) { const result = calc.lastNight(night.day); if (result) lastNight.set(night.day, result); }
  const week = (day: string) => weekCount(Array.from({ length: 7 }, (_, i) => lastNight.get(shiftDay(day, -i))?.display));
  return { lastNight, trend: (day: string): TrendResult => calc.trend(day), week };
}

/** The detail the phone draws for one day's Recovery (v2, or v3 with the same shape). */
export function recoveryDetail(result: Pick<LastNightResult, "coverage" | "parts" | "centred" | "display" | "several">, trend: TrendResult, week: string | null = null): RecoveryDetail {
  const detail: RecoveryDetail = {
    cv: result.coverage,
    p: result.parts.map((part) => ({ k: part.signal, t: part.title, r: part.rawText, u: part.usualText, z: part.z, d: part.d, w: part.weight, ph: part.phrase })),
  };
  if (result.centred !== null) detail.c = result.centred;
  if (result.display === null) detail.ne = true;
  if (result.several) detail.sv = true;
  // The week's lines only: the weekly score and its band stay on the Mac for study and are never sent.
  detail.t = week ? { w: week, l: trend.lines } : { l: trend.lines };
  return detail;
}

/**
 * Every day from `today` back `count` days, worked out the way the BB Health card works them out:
 * Oura first for sleep and overnight readings, the Watch first for steps (on the day of the last
 * upload the higher count wins, because that day is a part day on the Watch), Strain from steps and
 * workout minutes. Each reading is placed against its own last 30 days, which may reach back before
 * the first day asked for.
 */
export function healthDays(oura: Oura | null, apple: AppleHealthSnapshot, today: string, count = defaultHealthDays, now = Date.now(),
  recovery = recoveryResults(oura, apple), summaries: Record<string, SummaryVersion[]> = {},
  /** NavFit's own workout minutes by day (server-workouts.ts): they add to Strain only, never to the feed. */
  navfit: ReadonlyMap<string, number> = new Map(),
  /** Every finished NavFit session by day, for Strain t2 (navfitStrengthByDay). */
  strength: ReadonlyMap<string, ReadonlyArray<StrengthSession>> = new Map()): HealthDays {
  const written = summariesForFeed(summaries, today);
  const ring = new Map((oura?.days ?? []).map((row) => [row.day, row]));
  const watch = new Map((apple?.days ?? []).map((row) => [row.day, row]));
  const partDay = apple ? localDateKey(Date.parse(apple.importedAt)) : null;
  const measureOn = (spec: Spec, day: string): { value: number; source: SourceCode } | null => {
    const a = spec.apple ? watch.get(day)?.[spec.apple] ?? null : null;
    const o = spec.ring ? ring.get(day)?.[spec.ring] ?? null : null;
    const fromApple = a === null ? null : { value: a, source: spec.watch ? "W" as const : "H" as const };
    const fromOura = o === null ? null : { value: o, source: "O" as const };
    if (spec.appleFirst && day === partDay && fromApple && fromOura) return fromOura.value > fromApple.value ? fromOura : fromApple;
    return spec.appleFirst ? fromApple ?? fromOura : fromOura ?? fromApple;
  };

  const shown = dayKeys(today, count);
  // 29 more days before the first one shown, so the first day's standing has its own 30 days.
  const reach = dayKeys(today, count + 29);
  const values = new Map(Object.entries(specs).map(([key, spec]) => [key, new Map(reach.flatMap((day) => {
    const got = measureOn(spec, day);
    return got ? [[day, got] as const] : [];
  }))]));
  const offset = reach.length - shown.length;
  const own = createScores({
    oura: oura?.days ?? [], apple: apple?.days ?? [], steps: (day) => measureOn(specs.steps!, day)?.value ?? null,
    navfitMinutes: navfit, strength, v2: (day) => recovery.lastNight.get(day) ?? null,
  });

  const days = shown.map((day, i): DayRow => {
    const month = reach.slice(i + offset - 29, i + offset + 1);
    const m: Record<string, Reading> = {};
    for (const [key, spec] of Object.entries(specs)) {
      const own = values.get(key)!;
      const got = own.get(day);
      if (!got) continue;
      const recent = month.flatMap((on) => { const hit = own.get(on); return hit ? [hit.value] : []; });
      const growing = spec.running === true && day === today;
      const reading: Reading = { v: Math.round(got.value * 100) / 100, t: text(spec, got.value), s: got.source };
      const stand = standing(got.value, recent, growing);
      if (stand) reading.p = stand;
      if (recent.length > 1) {
        const low = Math.min(...recent);
        const high = Math.max(...recent);
        const at = position(got.value, low, high);
        if (at !== null) reading.g = share(at);
      }
      if (growing) reading.so = true;
      m[key] = reading;
    }
    const steps = measureOn(specs.steps!, day)?.value ?? null;
    const row: DayRow = {
      d: day,
      st: strain(steps, withNavfitMinutes(watch.get(day)?.workoutMinutes, navfit.get(day))),
      re: ring.get(day)?.readiness ?? null,
      sl: ring.get(day)?.sleep ?? null,
      m,
    };
    const rp = partScores(ring.get(day)?.readinessParts, "readiness");
    const sp = partScores(ring.get(day)?.sleepParts, "sleep");
    const n = nightDetail(ring.get(day)?.night, day, day > shiftDay(today, -14));
    const felt = day > shiftDay(today, -90) ? watch.get(day) : undefined;
    if (rp) row.rp = rp;
    if (sp) row.sp = sp;
    if (n) row.n = n;
    if (felt?.feel) row.f = felt.feel;
    if (felt?.tags?.length) row.tg = felt.tags;
    // Drinks count only while Alcohol is on: switching the tag off leaves an old count on the Mac, unused.
    if (typeof felt?.drinks === "number" && felt.tags?.includes("alcohol")) row.dr = felt.drinks;
    if (felt?.feelAt) row.fa = felt.feelAt;
    if (typeof felt?.feelAfterScore === "boolean") row.fs = felt.feelAfterScore;
    const recent = day > shiftDay(today, -7);
    if (shownRecovery === "v3") {
      const v3 = own.recoveryV3(day);
      if (v3?.display != null && v3.band) {
        row.lv = v3.display;
        row.lb = v3.band;
        if (v3.source !== "r") row.ls = v3.source;
      }
      const week = weekCount(Array.from({ length: 7 }, (_, back) => own.recoveryV3(shiftDay(day, -back))?.display));
      if (v3 && recent) row.lx = recoveryDetail(v3, recovery.trend(day), week);
    } else {
      const v2 = recovery.lastNight.get(day);
      if (v2?.display != null && v2.band) {
        row.lv = v2.display;
        row.lb = v2.band;
        if (v2.device === "watch") row.ls = "w";
      }
      if (v2 && recent) row.lx = recoveryDetail(v2, recovery.trend(day), recovery.week(day));
    }
    const sleep = own.sleep(day);
    if (sleep) {
      row.ns = sleep.value;
      row.nb = sleep.band;
      if (recent) row.nx = { cv: sleep.built, p: sleep.parts.map(partOut) };
    }
    const strainToday = own.strain(day);
    if (strainToday) {
      row.ts = strainToday.value;
      if (recent) row.tx = { cv: strainToday.built, p: strainToday.parts.map(partOut) };
    }
    if (written[day]) row.sm = written[day];
    return row;
  });

  return {
    ok: true,
    updatedAt: new Date(now).toISOString(),
    today,
    ouraCheckedAt: oura?.checkedAt ?? null,
    appleAt: apple?.importedAt ?? null,
    sources: healthSources,
    scores: [
      { key: "strain", title: "Strain", note: "Our own figure from steps and workout minutes", colour: "green" },
      { key: "recovery", title: "Recovery", note: "Oura readiness score", colour: "violet" },
      { key: "sleep", title: "Sleep", note: "Oura sleep score", colour: "blue" },
    ],
    groups: [{ key: "recovery", title: "Sleep and recovery" }, { key: "activity", title: "Activity" }, { key: "body", title: "Body and fitness" }],
    measures: healthMeasures,
    parts: ouraPartList,
    nightKeys,
    tags: feelTags,
    recovery: recoveryInfo,
    days,
  };
}

/** The number of days asked for: 1 to 365, 90 when the request does not say. Null when it is not a whole number in range. */
export function askedDays(url: string): number | null {
  const raw = new URL(url).searchParams.get("days");
  if (raw === null || raw === "") return defaultHealthDays;
  if (!/^\d+$/.test(raw)) return null;
  const count = Number(raw);
  return count >= 1 && count <= healthHistoryDays ? count : null;
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export function createHealthDays(read: {
  oura(timeZone: string, fresh?: boolean): Promise<Oura>; apple(): AppleHealthSnapshot; tokenFile?: string;
  /** Keeps each day's v2 audit record. Never stops the answer. */
  audit?: (results: LastNightResult[]) => void;
  /** Every day's written summaries (server-summary.ts). */
  summaries?: () => Record<string, SummaryVersion[]>;
  /** NavFit's own workout minutes by day, for Strain (server-workouts.ts). */
  navfitMinutes?: () => ReadonlyMap<string, number>;
  /** Every finished NavFit session by day, for Strain t2 (navfitStrengthByDay). */
  strength?: () => ReadonlyMap<string, ReadonlyArray<StrengthSession>>;
}) {
  async function handle(request: Request): Promise<Response> {
    if (!hasPhoneToken(request, read.tokenFile)) return reply(401, { ok: false, error: "Missing or wrong token." }, { "www-authenticate": "Bearer" });
    const count = askedDays(request.url);
    if (count === null) return reply(400, { ok: false, error: `days must be a whole number from 1 to ${healthHistoryDays}.` });
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    // The Watch and body readings still come through when Oura cannot be reached.
    // `?fresh=1` (a pull down on the phone) asks Oura again, at most once a minute.
    const fresh = new URL(request.url).searchParams.get("fresh") === "1";
    const oura = await read.oura(timeZone, fresh).catch(() => null);
    const apple = read.apple();
    let navfit: ReadonlyMap<string, number> = new Map();
    try { navfit = read.navfitMinutes?.() ?? navfit; } catch { /* Strain goes out from Apple Health alone */ }
    let strength: ReadonlyMap<string, ReadonlyArray<StrengthSession>> = new Map();
    try { strength = read.strength?.() ?? strength; } catch { /* Strain t2 goes out without the NavFit sessions */ }
    const recovery = recoveryResults(oura, apple, navfit);
    if (read.audit) {
      try { read.audit([...recovery.lastNight.values()]); } catch { /* the answer still goes out */ }
    }
    let summaries: Record<string, SummaryVersion[]> = {};
    try { summaries = read.summaries?.() ?? {}; } catch { /* the scores still go out without the words */ }
    return reply(200, healthDays(oura, apple, localDateKey(Date.now()), count, Date.now(), recovery, summaries, navfit, strength));
  }
  return { handle };
}
