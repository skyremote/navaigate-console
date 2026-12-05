// What the NavFit home screen widget shows: the three scores of the day and a few readings, as
// BB Health works them out. The phone asks with its token and gets ready-made text, so a new
// reading here needs no new version of the app.
// From outside: GET <bb address>/api/v1/plugins/navaigate-skin/http/health/now
import type { z } from "zod";
import { localDateKey, type AppleHealthSnapshot } from "./health-data";
import { hasPhoneToken } from "./server-health-ingest";
import type { ouraSnapshotSchema } from "./server-oura";
import { latestOnOrBefore, shiftDay, strain, withNavfitMinutes } from "./src/health-view";
import type { foodNow } from "./server-food";
import { bandWords, createRecovery, recoveryNights } from "./server-recovery";
import { createScores, scoreVersions, watchAsleep, type StrengthSession } from "./navfit-scores";
import { summaryOut, type SummaryOut, type SummaryVersion } from "./server-summary";

export const healthNowPath = "/health/now";
type Oura = z.infer<typeof ouraSnapshotSchema>;
export type HealthNow = {
  ok: true;
  updatedAt: string;
  /** The day the scores are for, and how to say it: "Today" or "Sat 28 Nov". */
  day: string;
  dayLabel: string;
  /**
   * recovery is NavFit's v2 "last night" value as the user sees it (their middle night reads 75), or null when
   * NavFit has none in the last week (never Oura's number). readiness is always Oura's own.
   */
  rings: { strain: number | null; recovery: number | null; sleep: number | null; readiness?: number | null };
  recoveryFrom?: "navfit" | "oura";
  /** When last night had too little for a number, the latest v2 of the last week stands in, named here ("From Sat 28 Nov"). */
  recoveryNote?: string;
  /** The v2 band in plain words ("Good"), when v2 has a number. */
  recoveryBand?: string;
  stats: Array<{ key: string; title: string; text: string }>;
  /** Today's food against today's goals (kcal, protein, carbs, fat), with what is left and the ring; burned only as information. Null parts when unknown. */
  food?: ReturnType<typeof foodNow>;
  /** Today's written summaries, oldest first; the last is the one to show (see server-summary.ts). */
  summary?: SummaryOut[];
  /**
   * NavFit's own three for the day (contract CONTRACT_v1, navfit-scores.ts), each null when there is none:
   * Sleep s1 from the ring and the Watch, the Recovery the rings show (the version in `versions`), Strain t2
   * (v1 on a day without Watch heart rate). The rings above keep their old meanings for older phones.
   */
  scores: { sleep: number | null; recovery: number | null; strain: number | null };
  /** One plain line each: what the number is built from ("Oura ring and Apple Watch"), or null. */
  built: { sleep: string | null; recovery: string | null; strain: string | null };
  /** Oura's own sleep score for the day, or null. */
  ouraSleep: number | null;
  versions: ReturnType<typeof scoreVersions>;
};

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const shortDay = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(Date.parse(day + "T00:00:00Z"));

/**
 * The same choices the BB Health card makes. Sleep and overnight readings come from Oura first,
 * steps from the Watch first (on the day of the last upload the higher count wins, because that
 * day is a part day on the Watch). Strain is half steps, half workout minutes. If Oura has no
 * score for today yet, the newest of the last three days is shown and named.
 */
export function healthNow(oura: Oura | null, apple: AppleHealthSnapshot, today: string, now = Date.now(),
  /** NavFit's own workout minutes by day (server-workouts.ts), added to Strain. */
  navfitMinutes: ReadonlyMap<string, number> = new Map(),
  /** Every finished NavFit session by day, for Strain t2 (navfitStrengthByDay). */
  strength: ReadonlyMap<string, ReadonlyArray<StrengthSession>> = new Map()): HealthNow {
  const ring = new Map((oura?.days ?? []).map((row) => [row.day, row]));
  const watch = new Map((apple?.days ?? []).map((row) => [row.day, row]));
  const partDay = apple ? localDateKey(Date.parse(apple.importedAt)) : null;
  const stepsOn = (day: string) => {
    const a = watch.get(day)?.watchSteps ?? null;
    const o = ring.get(day)?.steps ?? null;
    if (day === partDay && a !== null && o !== null) return Math.max(a, o);
    return a ?? o;
  };
  const calc = createRecovery(recoveryNights(oura?.days ?? [], apple?.days ?? []));
  const navfitScores = createScores({ oura: oura?.days ?? [], apple: apple?.days ?? [], steps: stepsOn, navfitMinutes, strength, v2: (key) => calc.lastNight(key) });
  // The day is chosen as before (Oura scored it), so `day` and the rings keep their meaning for older phones: a
  // part night the ring synced at midnight, which Oura has not scored, never becomes "Today" (1 Dec 2026).
  const scored = (day: string) => (ring.get(day)?.readiness ?? null) !== null || (ring.get(day)?.sleep ?? null) !== null;
  const day = [today, shiftDay(today, -1), shiftDay(today, -2)].find(scored) ?? today;
  const o = ring.get(day);
  const a = watch.get(day);
  const steps = stepsOn(day);
  // The Watch's time asleep comes from its whole night, never from the split watchSleepSeconds.
  const sleepSeconds = o?.sleepSeconds ?? watchAsleep(a) ?? null;
  const hrv = o?.hrv ?? a?.watchHrv ?? null;
  const resting = o?.restingHeartRate ?? a?.watchRestingHeartRate ?? null;
  const days = [...watch.keys()].sort();
  const latest = (read: (row: NonNullable<AppleHealthSnapshot>["days"][number]) => number | null) => latestOnOrBefore(days, today, (key) => read(watch.get(key)!));
  const vo2 = latest((row) => row.vo2Max);
  const weight = latest((row) => row.weightKg);
  const fat = latest((row) => row.bodyFatPercent);

  const stats: HealthNow["stats"] = [];
  const add = (key: string, title: string, text: string | null) => { if (text !== null) stats.push({ key, title, text }); };
  add("steps", "Steps", steps === null ? null : whole.format(steps));
  add("sleep", "Sleep", sleepSeconds === null ? null : duration(sleepSeconds));
  add("hrv", "HRV", hrv === null ? null : `${whole.format(hrv)} ms`);
  add("restingHeartRate", "Resting HR", resting === null ? null : `${whole.format(resting)} bpm`);
  add("vo2Max", "VO2 max", vo2 ? tenth.format(vo2.value) : null);
  add("weight", "Weight", weight ? `${tenth.format(weight.value)} kg` : null);
  add("bodyFat", "Body fat", fat ? `${tenth.format(fat.value)} %` : null);

  // NavFit's shown Recovery for the day (v2 until main switches to v3); when last night is too thin, the
  // latest of the last week, with its date.
  const shown = navfitScores.shownRecoveryOn(day);
  const navfit = shown?.value ?? null;
  const own = navfitScores.dayScores(day);
  const answer: HealthNow = {
    ok: true,
    updatedAt: new Date(now).toISOString(),
    day,
    dayLabel: day === today ? "Today" : shortDay(day),
    // One Recovery number: NavFit's own or nothing. Oura's readiness goes out under its own name only.
    rings: { strain: strain(steps, withNavfitMinutes(a?.workoutMinutes, navfitMinutes.get(day))), recovery: navfit, sleep: o?.sleep ?? null, readiness: o?.readiness ?? null },
    stats,
    scores: own.scores, built: own.built, ouraSleep: o?.sleep ?? null, versions: scoreVersions(),
  };
  if (navfit !== null) answer.recoveryFrom = "navfit";
  if (navfit !== null && shown) answer.recoveryBand = bandWords[shown.band];
  if (navfit !== null && shown && shown.day !== day) answer.recoveryNote = `From ${shortDay(shown.day)}`;
  return answer;
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export function createHealthNow(read: {
  oura(timeZone: string, fresh?: boolean): Promise<Oura>; apple(): AppleHealthSnapshot; food?: () => ReturnType<typeof foodNow>; tokenFile?: string;
  /** Every version of a day's written summary. */
  summary?: (day: string) => SummaryVersion[];
  /** NavFit's own workout minutes by day, for Strain (server-workouts.ts). */
  navfitMinutes?: () => ReadonlyMap<string, number>;
  /** Every finished NavFit session by day, for Strain t2 (navfitStrengthByDay). */
  strength?: () => ReadonlyMap<string, ReadonlyArray<StrengthSession>>;
}) {
  async function handle(request: Request): Promise<Response> {
    if (!hasPhoneToken(request, read.tokenFile)) return reply(401, { ok: false, error: "Missing or wrong token." }, { "www-authenticate": "Bearer" });
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    // BB Health still has the Watch readings when Oura cannot be reached.
    // `?fresh=1` (a pull down on the phone) asks Oura again, at most once a minute.
    const fresh = new URL(request.url).searchParams.get("fresh") === "1";
    const oura = await read.oura(timeZone, fresh).catch(() => null);
    let navfit: ReadonlyMap<string, number> = new Map();
    try { navfit = read.navfitMinutes?.() ?? navfit; } catch { /* Strain goes out from Apple Health alone */ }
    let strength: ReadonlyMap<string, ReadonlyArray<StrengthSession>> = new Map();
    try { strength = read.strength?.() ?? strength; } catch { /* Strain t2 goes out without the NavFit sessions */ }
    const now = healthNow(oura, read.apple(), localDateKey(Date.now()), Date.now(), navfit, strength);
    if (read.food) {
      try { now.food = read.food(); } catch { /* the scores still go out without food */ }
    }
    if (read.summary) {
      try {
        const versions = read.summary(localDateKey(Date.now()));
        if (versions.length) now.summary = versions.map(summaryOut);
      } catch { /* the scores still go out without the words */ }
    }
    return reply(200, now);
  }
  return { handle };
}
