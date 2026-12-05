// The Health card on Home: a day you can flick through, three rings (Strain, Recovery, Sleep), a trend over
// a week, 30 days, 90 days or a year, and a tile for every measure. Oura supplies its scores directly.
// Apple Health supplies Watch and body readings through the import (and later through the iPhone app).
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type TouchEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../server";
import type { OuraDetail, ouraSnapshotSchema } from "../server-oura";
import type { FoodDay } from "../server-food";
import { foodRing, macroTones } from "./food-goals";
import type { SummaryOut } from "../server-summary";
import type { CardSession } from "../server-workouts";
import type { NavfitSource } from "../server-navfit";
import { bandWords, createRecovery, recoveryNights, weekCount, type Band } from "../server-recovery";
import { createScores, shownRecovery, type StrengthSession } from "../navfit-scores";
import { useSavedState } from "./snapshot";
import { healthDayMs, healthHistoryDays, localDateKey, type AppleHealthDay, type AppleHealthSnapshot, type HealthDayNote } from "../health-data";
import { Card, Segmented } from "./home-kit";
import { Chip, MiniRing, Ring, RingSummary, Tile, TrendChart, ensureHealthStyle, type TrendPoint } from "./health-parts";
import { clampDay, dayKeys, dayTime, latestOnOrBefore, median, position, shiftDay, spread, standing, stripEnd, stripLength, usualBand, workoutMinutesByDay, type Standing } from "./health-view";
import { display } from "./shared";
import { FoodPlace } from "./health-food-place";
import { PlaceRow, RecoveryPlace, SleepPlace, StrainPlace, WorkoutsPlace, useWorkoutsDetail } from "./health-places";
import { readPlace, writePlace, type Place } from "./navfit-food-view";

type Snapshot = z.infer<typeof ouraSnapshotSchema>;
type Day = Snapshot["days"][number];
type OuraMeasure = keyof Omit<Day, "day" | OuraDetail>;
type AppleMeasure = keyof Omit<AppleHealthDay, "day" | HealthDayNote>;

const colours = {
  violet: "var(--pr-merged, #9275d5)", blue: "var(--attention, #4876ed)",
  green: "var(--success, #36a47c)", gold: "var(--warning, #b56d38)",
};
// The rings carry their plain names only; where each number comes from is said in the lines under them.
const rings = [
  { key: "strain", label: "Strain", colour: colours.green },
  { key: "readiness", label: "Recovery", colour: colours.violet },
  { key: "sleep", label: "Sleep", colour: colours.blue },
] as const;
type RingKey = typeof rings[number]["key"];
const ranges = [{ value: "7", label: "Week" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "1 year" }] as const;
type Range = typeof ranges[number]["value"];
const rangeStep: Record<Range, string> = { "7": "a week", "30": "30 days", "90": "90 days", "365": "a year" };

type Group = "recovery" | "activity" | "body";
type MeasureSpec = {
  title: string; colour: string; group: Group; ring?: OuraMeasure; apple?: AppleMeasure;
  /** Apple Watch wins on a day both devices measured. */
  appleFirst?: boolean; watch?: boolean;
  /** Not measured daily: the tile carries the newest reading forward and the trend joins the readings. */
  sparse?: boolean;
  /** Absent on ordinary days (no workout): the trend joins the days that have one. */
  join?: boolean;
  /** A 0 to 100 score, drawn on a fixed scale. */
  score?: boolean;
  /** A total that keeps growing until the day ends. Today's figure is a part day, so it gets no low or high. */
  running?: boolean;
  /** The short name on a chip. */
  chip?: string; none?: string; unit?: string; format?: (value: number) => string;
};

const button = "nav-hl-btn min-h-8 rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const arrow = "nav-hl-btn grid w-9 shrink-0 place-items-center rounded-[10px] text-base leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";
const views = [{ value: "full", label: "Full" }, { value: "short", label: "Short" }] as const;
/** The line under a tile's figure for each standing. The words describe this person's own range, not a verdict. */
const standingText: Record<Standing, { mark: string; text: string }> = {
  low: { mark: "↓", text: "30-day low" }, high: { mark: "↑", text: "30-day high" },
  below: { mark: "↓", text: "Below usual" }, above: { mark: "↑", text: "Above usual" }, usual: { mark: "●", text: "Usual range" },
};
const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const dayFormatter = utc({ day: "numeric", month: "short" });
const longFormatter = utc({ weekday: "long", day: "numeric", month: "long" });
const weekdayFormatter = utc({ weekday: "short" });
const syncFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const number = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const dayLabel = (day: string) => dayFormatter.format(dayTime(day));
const longDate = (day: string) => longFormatter.format(dayTime(day));
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const measures = {
  // The Watch's time asleep from its whole night (contract CONTRACT_v1), never the split watchSleepSeconds.
  sleepLength: { title: "Sleep duration", chip: "Sleep", group: "recovery", colour: colours.blue, ring: "sleepSeconds", apple: "watchAsleepSeconds", watch: true, format: duration },
  overnightHrv: { title: "Overnight HRV (RMSSD)", chip: "Overnight HRV", group: "recovery", colour: colours.violet, ring: "hrv", unit: "ms" },
  lowestHeartRate: { title: "Lowest overnight heart rate", chip: "Lowest heart rate", group: "recovery", colour: colours.violet, ring: "restingHeartRate", unit: "bpm" },
  stress: { title: "Time stressed", group: "recovery", colour: colours.gold, ring: "stressSeconds", running: true, format: duration },
  watchHrv: { title: "Watch HRV (SDNN)", chip: "Watch HRV", group: "recovery", colour: colours.violet, apple: "watchHrv", watch: true, unit: "ms" },
  watchRestingHeartRate: { title: "Watch resting heart rate", chip: "Watch resting HR", group: "recovery", colour: colours.violet, apple: "watchRestingHeartRate", watch: true, unit: "bpm" },
  steps: { title: "Steps", group: "activity", colour: colours.green, ring: "steps", apple: "watchSteps", watch: true, appleFirst: true, running: true, format: number.format },
  workoutMinutes: { title: "Workout duration", chip: "Workout", group: "activity", colour: colours.green, apple: "workoutMinutes", join: true, running: true, none: "No workout", unit: "min" },
  ouraActivity: { title: "Oura activity score", chip: "Oura activity", group: "activity", colour: colours.green, ring: "activity", score: true, running: true },
  vo2Max: { title: "VO₂ max", group: "body", colour: colours.green, apple: "vo2Max", sparse: true, unit: "ml/kg/min" },
  heartRateRecovery: { title: "Heart rate recovery", group: "body", colour: colours.green, apple: "heartRateRecovery", sparse: true, unit: "bpm" },
  weight: { title: "Weight", group: "body", colour: colours.blue, apple: "weightKg", sparse: true, unit: "kg" },
  bodyFat: { title: "Body fat", group: "body", colour: colours.blue, apple: "bodyFatPercent", sparse: true, unit: "%" },
  leanMass: { title: "Lean body mass", chip: "Lean mass", group: "body", colour: colours.blue, apple: "leanMassKg", sparse: true, unit: "kg" },
} as const satisfies Record<string, MeasureSpec>;
type MeasureKey = keyof typeof measures;
type Trend = RingKey | MeasureKey;
const measureEntries = Object.entries(measures) as Array<[MeasureKey, MeasureSpec]>;
const groups: Array<{ key: Group; title: string }> = [
  { key: "recovery", title: "Sleep and recovery" }, { key: "activity", title: "Activity" }, { key: "body", title: "Body and fitness" },
];
const isRing = (key: Trend): key is RingKey => rings.some((ring) => ring.key === key);
/** The place each ring opens. */
const ringPlace: Record<RingKey, Place> = { strain: "strain", readiness: "recovery", sleep: "sleep" };
const placeRing: Partial<Record<Place, RingKey>> = { strain: "strain", recovery: "readiness", sleep: "sleep" };
const formatted = (spec: MeasureSpec, value: number) =>
  (spec.format ?? decimal.format)(value) + (spec.unit ? " " + spec.unit : "");

/** Which measure groups the user has opened or closed by hand, kept across visits. */
const GROUPS_KEY = "nav-skin:health-groups";
const readGroups = (): Record<string, boolean> => {
  try {
    const got: unknown = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "{}");
    return got && typeof got === "object" ? (got as Record<string, boolean>) : {};
  } catch {
    return {};
  }
};
/**
 * `collapsible` (the Home page sets it): each group of measures folds to a line of chips. A group
 * starts open only when it holds a reading at a 30-day low or high, so the card is short on an
 * ordinary day and opens itself where something moved. Sleep and recovery always starts open.
 * What the user opens or closes by hand is remembered. The short view keeps its own open groups
 * (stored as "short:<group>"), so a group opened in the full view does not lengthen the short one.
 */
export function OuraCard({ collapsible = false }: { collapsible?: boolean } = {}) {
  ensureHealthStyle();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(readGroups);
  // Short view: the three rings small, every group as a line of chips, no day strip and no chart.
  const [short, setShort] = useState<boolean>(() => collapsible && readGroups().__short === true);
  const chooseView = (view: "full" | "short") => {
    setShort(view === "short");
    toggleGroup("__short", view === "short");
  };
  const toggleGroup = (key: string, open: boolean) =>
    setOpenGroups((cur) => {
      const next = { ...cur, [key]: open };
      try {
        localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
      } catch {
        /* no storage here: the choice lasts for this visit only */
      }
      return next;
    });
  const rpc = useRpc<typeof rpcContract>();
  const client = useRef(rpc);
  client.current = rpc;
  const picker = useRef<HTMLInputElement>(null);
  const trend = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  // Each reading starts from the one saved on the last visit (src/snapshot.ts), then its fresh answer replaces it.
  const [snapshot, setSnapshot] = useSavedState<Snapshot>("oura_home");
  const [apple, setApple] = useSavedState<NonNullable<AppleHealthSnapshot>>("apple_health_home");
  const [food, setFood] = useSavedState<FoodDay>("food_day");
  const [savedSummaries, setSummaries] = useSavedState<Record<string, SummaryOut[]>>("navfit_summaries");
  const summaries = useMemo(() => savedSummaries ?? {}, [savedSummaries]);
  const [workouts, setWorkouts] = useSavedState<{ sessions: CardSession[]; minutes: Record<string, number>; strength?: Record<string, StrengthSession[]> }>("navfit_workouts");
  // Where NavFit lives (this Mac, or the NAS in "nas" mode) and the one quiet line about it: "as of 14:05", not signed in.
  const [source, setSource] = useSavedState<NavfitSource>("navfit_source");
  const [importPercent, setImportPercent] = useState<number | null>(null);
  const [importMessage, setImportMessage] = useState("");
  const [importFailed, setImportFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [connectFailed, setConnectFailed] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectUrl, setConnectUrl] = useState<string | null>(null);
  // Where the user was in the tab (Overview, Food, Recovery, Sleep, Strain, Workouts) and the day, kept across a reload.
  const [saved] = useState(() => readPlace());
  const [place, setPlace] = useState<Place>(saved.place);
  const [metric, setMetric] = useState<Trend>(() => placeRing[saved.place] ?? "readiness");
  const [range, setRange] = useState<Range>("30");
  const [chosen, setChosen] = useState<string | null>(saved.day); // null follows today
  const [stripLast, setStripLast] = useState<string | null>(null);
  const [showRows, setShowRows] = useState(false);
  const importing = importPercent !== null;
  const refreshFood = useRef<() => void>(() => {});
  const workoutDetail = useWorkoutsDetail(place === "strain" || place === "workouts");

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const value = await client.current.call("oura_home", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      if (!signal.aborted) {
        setSnapshot(value);
        setFailed(false);
      }
    } catch {
      if (!signal.aborted) setFailed(true);
    }
  }, []);

  useEffect(() => {
    const life = new AbortController();
    // Apple Health is read on every refresh too: the iPhone app uploads on its own, so the card must not wait for a reload.
    const readApple = () => void client.current.call("apple_health_home").then((value) => { if (!life.signal.aborted) setApple(value); }, () => {});
    // Today's food from NavFit's log, read through its own RPC.
    const readFood = () => void client.current.call("food_day", null).then((value) => { if (!life.signal.aborted) setFood(value ?? null); }, () => {});
    refreshFood.current = readFood;
    // The day's written summaries (the last week), from NavFit's own store on this Mac.
    const readSummaries = () => void client.current.call("navfit_summaries", null).then((value) => { if (!life.signal.aborted) setSummaries(value ?? {}); }, () => {});
    // NavFit's workout sessions from the user's phones: the last three for the card, and the minutes Apple Health does not have, for Strain.
    const readWorkouts = () => void client.current.call("navfit_workouts", null).then((value) => { if (!life.signal.aborted) setWorkouts(value ?? null); }, () => {});
    const readSource = () => void client.current.call("navfit_source", null).then((value) => { if (!life.signal.aborted) setSource(value ?? null); }, () => {});
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void load(life.signal);
      readApple();
      readFood();
      readSummaries();
      readWorkouts();
      readSource();
    };
    refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      life.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  async function connect() {
    setConnecting(true);
    setConnectFailed(false);
    try {
      const result = await client.current.call("oura_start");
      setConnectUrl(result.url);
    } catch {
      setConnectFailed(true);
    } finally {
      setConnecting(false);
    }
  }

  async function importHealth(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || importing) return;
    setImportPercent(0);
    setImportMessage("");
    setImportFailed(false);
    try {
      const { readAppleHealth } = await import("./apple-health-import");
      const days = await readAppleHealth(file, Date.now(), { onProgress: (fraction) => setImportPercent(Math.floor(fraction * 100)) });
      const value = await client.current.call("apple_health_import", { days });
      setApple(value);
      setImportMessage(`Imported ${days.length} day${days.length === 1 ? "" : "s"} with Apple Health readings.`);
    } catch (error) {
      setImportFailed(true);
      setImportMessage(error instanceof Error && !/rpc|transport/i.test(error.message)
        ? error.message : "BB could not save the Apple Health summary. Try again.");
    } finally {
      setImportPercent(null);
    }
  }

  const ouraDays = snapshot?.days;
  const appleDays = apple?.days;
  const ringByDay = useMemo(() => new Map((ouraDays ?? []).map((row) => [row.day, row])), [ouraDays]);
  const appleByDay = useMemo(() => new Map((appleDays ?? []).map((row) => [row.day, row])), [appleDays]);
  const status = snapshot?.status;
  const today = localDateKey(Date.now());
  const allDays = useMemo(() => dayKeys(today, healthHistoryDays), [today]);
  const firstDay = allDays[0]!;
  const day = clampDay(chosen ?? today, firstDay, today);
  useEffect(() => writePlace({ place, day }, today), [place, day, today]);
  /** Opens a place. A ring's place shows that ring's trend; the short view opens out to the full one. */
  const openPlace = (next: Place) => {
    setPlace(next);
    const ring = placeRing[next];
    if (ring) setMetric(ring);
    if (next !== "overview" && short) chooseView("full");
  };
  const end = stripEnd(day, clampDay(stripLast ?? today, firstDay, today), firstDay, today);
  const strip = dayKeys(end, stripLength);
  const choose = (next: string) => {
    const target = clampDay(next, firstDay, today);
    setChosen(target === today ? null : target);
    setStripLast(stripEnd(target, end, firstDay, today));
  };

  // An Apple Health export stops at the moment it was made, so its last day is a part day.
  // On that day a running total (steps) takes the higher of the two devices, or it would freeze at the export.
  const applePartDay = apple ? localDateKey(Date.parse(apple.importedAt)) : null;
  const measureOn = (spec: MeasureSpec, key: string) => {
    const a = spec.apple ? appleByDay.get(key)?.[spec.apple] ?? null : null;
    const o = spec.ring ? ringByDay.get(key)?.[spec.ring] ?? null : null;
    const fromApple = a === null ? null : { value: a, source: spec.watch ? "Apple Watch" : "Apple Health" };
    const fromOura = o === null ? null : { value: o, source: "Oura" };
    if (spec.appleFirst && key === applePartDay && fromApple && fromOura) return fromOura.value > fromApple.value ? fromOura : fromApple;
    return spec.appleFirst ? fromApple ?? fromOura : fromOura ?? fromApple;
  };
  // A finished NavFit session that Apple Health does not have adds its minutes to Strain (server-workouts.ts).
  const navfitMinutes = useMemo(() => new Map(Object.entries(workouts?.minutes ?? {})), [workouts]);
  // Every finished NavFit session by day, for Strain t2 (an older server or a cached card has none).
  const strength = useMemo(() => new Map(Object.entries(workouts?.strength ?? {})), [workouts]);
  // NavFit recovery v2 leads the Recovery ring for each day; Oura's readiness stands in only when v2 has no number.
  const recovery = useMemo(() => {
    const minutes = workoutMinutesByDay(appleDays ?? [], navfitMinutes);
    return createRecovery(recoveryNights(ouraDays ?? [], appleDays ?? []), minutes);
  }, [ouraDays, appleDays, navfitMinutes]);
  // NavFit's own three from the ring and the Watch (navfit-scores.ts, the same code as /health/now on the
  // NAS): Sleep s1, Recovery v3 beside v2 (the shown one is `shownRecovery`), Strain t2. Steps follow the
  // Steps tile's rule, so Strain and the tile agree.
  const scores = useMemo(() => {
    const watchSteps = new Map((appleDays ?? []).map((row) => [row.day, row.watchSteps ?? null]));
    const ringSteps = new Map((ouraDays ?? []).map((row) => [row.day, row.steps ?? null]));
    const steps = (key: string) => {
      const a = watchSteps.get(key) ?? null;
      const o = ringSteps.get(key) ?? null;
      if (key === applePartDay && a !== null && o !== null) return Math.max(a, o);
      return a ?? o;
    };
    return createScores({ oura: ouraDays ?? [], apple: appleDays ?? [], steps, navfitMinutes, strength, v2: (key) => recovery.lastNight(key) });
  }, [ouraDays, appleDays, navfitMinutes, strength, recovery, applePartDay]);
  const strainOn = (key: string) => scores.strain(key)?.value ?? null;
  // One Recovery number: NavFit's own. A day without a NavFit score is a gap in every chart and strip;
  // Oura's readiness is never drawn on NavFit's scale. Only the ring for the chosen day falls back to
  // the latest NavFit score of the week before, named with its date in the lines under the rings.
  /** The shown Recovery version's own night (v2 until main switches to v3). */
  const shownNight = (key: string) => (shownRecovery === "v3" ? scores.recoveryV3(key) : recovery.lastNight(key));
  const navfitOn = (key: string) => shownNight(key)?.display ?? null;
  // Sleep is NavFit's own s1, Strain NavFit's own t2; Oura's sleep score stays in the lines under the rings.
  const ringOn = (ring: RingKey, key: string) => (ring === "strain" ? strainOn(key)
    : ring === "readiness" ? navfitOn(key) : scores.sleep(key)?.value ?? null);
  /** The "Built from" line under each ring for a day. */
  const builtOn = (ring: RingKey, key: string) => {
    const lines = scores.dayScores(key).built;
    const line = ring === "strain" ? lines.strain : ring === "readiness" ? lines.recovery : lines.sleep;
    return line ? `Built from ${line}` : undefined;
  };
  const standIn = (key: string): { day: string; value: number } | null => {
    if (navfitOn(key) !== null) return null;
    for (let back = 1; back <= 7; back++) {
      const earlier = shiftDay(key, -back);
      const value = navfitOn(earlier);
      if (value !== null) return { day: earlier, value };
    }
    return null;
  };
  const ringFace = (ring: RingKey, key: string) => (ring === "readiness" ? navfitOn(key) ?? standIn(key)?.value ?? null : ringOn(ring, key));
  // The fourth ring: kcal eaten against that day's kcal goal, from NavFit's food log. No goal: no ring.
  const foodOn = (key: string) => {
    const row = food?.history.find((entry) => entry.d === key);
    return foodRing(row && row.eaten !== null ? row.eaten : key === today ? 0 : null, row?.goal ?? null);
  };
  const foodFace = (key: string) => {
    const ring = foodOn(key);
    const row = food?.history.find((entry) => entry.d === key);
    // The card holds the last 14 days of food only: an older day is an empty ring with nothing said.
    if (!row) return { value: null, note: undefined, colour: colours.gold };
    if (ring.state === "none") return { value: null, note: "No goal set", colour: colours.gold };
    if (ring.state === "over") return { value: 100, note: `Over by ${kcal.format(ring.over!)} kcal`, colour: macroTones.over };
    if (row?.eaten == null && key !== today) return { value: null, note: "Nothing logged", colour: colours.gold };
    return { value: ring.share, note: ring.state === "at" ? "At goal" : `${kcal.format(Math.max(0, Math.round(row!.goal!) - Math.round(row?.eaten ?? 0)))} kcal left`, colour: colours.gold };
  };
  const valueOn = (key: Trend, on: string) => (isRing(key) ? ringOn(key, on) : measureOn(measures[key], on)?.value ?? null);
  const recent = (read: (key: string) => number | null) =>
    dayKeys(day, 30).flatMap((key) => { const value = read(key); return value === null ? [] : [value]; });

  const spec: MeasureSpec | null = isRing(metric) ? null : measures[metric];
  const ringSpec = rings.find((ring) => ring.key === metric);
  const trendName = ringSpec?.label ?? spec!.title;
  const trendColour = ringSpec?.colour ?? spec!.colour;
  const show = (value: number) => (spec ? formatted(spec, value) : number.format(value));
  const windowDays = dayKeys(day, Number(range)).filter((key) => key >= firstDay);
  const windowFirst = windowDays[0]!;
  const points: TrendPoint[] = windowDays.flatMap((key) => {
    const value = valueOn(metric, key);
    return value === null ? [] : [{ t: dayTime(key), value, text: `${dayLabel(key)} · ${show(value)}` }];
  });
  const recentValues = recent((key) => valueOn(metric, key));
  const baseline = recentValues.length >= 7 ? median(recentValues) : null;
  const fixedScale = !spec || spec.score === true;
  const measured = points.map((point) => point.value);
  const scale = measured.concat(baseline ?? []);
  const low = scale.length ? Math.min(...scale) : 0;
  const high = scale.length ? Math.max(...scale) : 100;
  const pad = Math.max(1, (high - low) / 8);
  const idle = fixedScale ? "Score out of 100" : measured.length > 1 ? `${show(Math.min(...measured))} to ${show(Math.max(...measured))}` : "";

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!move) return;
    event.preventDefault();
    choose(shiftDay(day, move));
  };
  const swipeStart = (event: TouchEvent<HTMLDivElement>) => {
    const at = event.touches[0];
    touch.current = at ? { x: at.clientX, y: at.clientY } : null;
  };
  const swipeEnd = (event: TouchEvent<HTMLDivElement>) => {
    const from = touch.current;
    const at = event.changedTouches[0];
    touch.current = null;
    if (!from || !at) return;
    const dx = at.clientX - from.x;
    const dy = at.clientY - from.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < 2 * Math.abs(dy)) return;
    choose(shiftDay(day, dx < 0 ? 1 : -1));
  };
  const showTrend = (key: Trend) => {
    setMetric(key);
    trend.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  };
  const sync = snapshot?.checkedAt ? "Oura checked " + syncFormatter.format(new Date(snapshot.checkedAt)) : null;
  // In "nas" mode the phones send Apple Health to the NAS: there is nothing to import on this Mac.
  const onNas = source?.mode === "nas";
  const visible = measureEntries.filter(([, entry]) => entry.ring || apple);
  const ready = status === "ready" || Boolean(apple);

  // Every measure for the chosen day, worked once: both views and the folded chips read from this.
  const sections = groups.flatMap((group) => {
    const entries = visible.filter(([, entry]) => entry.group === group.key);
    if (!entries.length) return [];
    const tiles = entries.map(([key, entry]) => {
      const read = (on: string) => measureOn(entry, on);
      const carried = entry.sparse ? latestOnOrBefore(allDays, day, (on) => read(on)?.value ?? null) : null;
      const reading = entry.sparse ? (carried ? { ...read(carried.day)!, day: carried.day } : null) : (() => { const now = read(day); return now ? { ...now, day } : null; })();
      const month = recent((on) => read(on)?.value ?? null);
      const range30 = spread(month);
      const several = range30 !== null && range30.max > range30.min;
      // A running total of today is a part day: it says nothing yet about a low or a high.
      const partDay = entry.running === true && day === today && reading !== null;
      // Only a reading of this very day is placed against the last 30 days.
      const stand = reading && reading.day === day ? standing(reading.value, month, partDay) : null;
      return {
        key, entry, reading, partDay, stand,
        flag: stand === "low" || stand === "high" ? stand : null,
        value: reading ? formatted(entry, reading.value) : entry.none ?? null,
        marker: reading && range30 ? position(reading.value, range30.min, range30.max) : null,
        band: entry.sparse ? null : usualBand(month),
        detail: reading && !entry.sparse && several ? `30-day average ${formatted(entry, range30.mean)}` : null,
      };
    });
    const flagged = tiles.filter((tile) => tile.flag);
    // Folded, the chips name what moved first, then the first readings, so the gist stays in view.
    const chips = [...flagged, ...tiles.filter((tile) => !tile.flag && tile.reading)].slice(0, 4);
    return [{ group, tiles, flagged, chips }];
  });

  const tileGrid = (tiles: typeof sections[number]["tiles"], className?: string | null) => (
    <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5", className)}>
      {tiles.map((tile, i) => {
        const words = tile.stand ? standingText[tile.stand] : null;
        return (
          <Tile key={tile.key} index={i} title={tile.entry.title} name={tile.entry.chip} colour={tile.entry.colour} selected={!short && metric === tile.key}
            onSelect={() => { if (short) chooseView("full"); showTrend(tile.key); }}
            value={tile.value} detail={tile.detail} marker={tile.marker} band={tile.band}
            standing={!tile.reading ? null
              : tile.entry.sparse ? `${tile.reading.source} · ${tile.reading.day === day ? "this day" : dayLabel(tile.reading.day)}`
              : tile.partDay ? "So far today"
              : words ? <><span aria-hidden style={{ color: tile.entry.colour }}>{words.mark}</span> {words.text}</>
              : tile.reading.source} />
        );
      })}
    </div>
  );
  const trendPanel = (
    <div ref={trend} className="nav-hl-surface px-3 pb-2.5 pt-3 sm:px-4" style={{ ["--tint" as string]: trendColour }}>
      {/* On a phone the four ranges take their own line, so the step arrows are never pushed off the panel. */}
      <div className="mb-2 flex flex-wrap items-center gap-x-1.5 gap-y-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-medium leading-tight" style={display}>{trendName} trend</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {points.length} of {windowDays.length} days with readings{baseline === null ? "" : ` · 30-day median ${show(baseline)}`}
          </p>
        </div>
        <button type="button" className={cn(arrow, "h-8")} aria-label={`Back ${rangeStep[range]}`} disabled={day === firstDay} onClick={() => choose(shiftDay(day, -Number(range)))}>‹</button>
        <div className="order-last flex w-full justify-center sm:order-none sm:w-auto">
          <Segmented size="sm" label="Health history range" options={ranges} value={range} onChange={setRange} />
        </div>
        <button type="button" className={cn(arrow, "h-8")} aria-label={`Forward ${rangeStep[range]}`} disabled={day === today} onClick={() => choose(shiftDay(day, Number(range)))}>›</button>
      </div>
      {points.length ? (
        <TrendChart key={`${metric}-${range}`} label={`${trendName} from ${dayLabel(windowFirst)} to ${dayLabel(day)}`} colour={trendColour}
          points={points} domain={[dayTime(windowFirst), dayTime(day)]} min={fixedScale ? 0 : Math.max(0, low - pad)} max={fixedScale ? 100 : high + pad}
          baseline={baseline} idle={idle} first={dayLabel(windowFirst)} last={dayLabel(day)}
          gap={spec?.sparse || spec?.join ? Number.POSITIVE_INFINITY : healthDayMs} />
      ) : <p className="py-5 text-sm text-muted-foreground">No {trendName.toLowerCase()} readings from {dayLabel(windowFirst)} to {dayLabel(day)}.</p>}
    </div>
  );
  // The place chosen in the row above the day strip. Overview is the card as it was.
  const appleDay = appleByDay.get(day);
  const daySessions = workoutDetail && workoutDetail !== "failed" ? workoutDetail.sessions.filter((session) => session.day === day) : null;
  const summaryCard = <SummaryCard versions={summaries[day]} />;
  const recoveryTiles = sections.find((section) => section.group.key === "recovery");
  const placeView = place === "food" ? <FoodPlace day={day} today={today} onChanged={() => refreshFood.current()} />
    : place === "recovery" ? (
      <RecoveryPlace value={ringFace("readiness", day)} night={shownNight(day)} built={scores.dayScores(day).built.recovery} standIn={standIn(day)}
        week={weekCount(dayKeys(day, 7).map(navfitOn))} lines={recovery.trend(day).lines} readiness={ringByDay.get(day)?.readiness ?? null}
        colour={colours.violet} summary={summaryCard} trend={trendPanel} />
    ) : place === "sleep" ? (() => {
      const asleep = measureOn(measures.sleepLength, day);
      return (
        <SleepPlace score={ringOn("sleep", day)} sleep={scores.sleep(day)} ouraScore={ringByDay.get(day)?.sleep ?? null} asleep={asleep?.value ?? null} asleepSource={asleep?.source ?? null} night={ringByDay.get(day)?.night}
          colour={colours.blue} summary={summaryCard} trend={trendPanel}
          tiles={recoveryTiles ? <div><h4 className="mb-2 text-[15px] font-medium leading-tight" style={display}>{recoveryTiles.group.title}</h4>{tileGrid(recoveryTiles.tiles)}</div> : null} />
      );
    })() : place === "strain" ? (() => {
      const steps = measureOn(measures.steps, day);
      return (
        <StrainPlace value={ringOn("strain", day)} strain={scores.strain(day)} steps={steps?.value ?? null} stepsSource={steps?.source ?? null}
          appleMinutes={appleDay?.workoutMinutes ?? null} navfitMinutes={navfitMinutes.get(day) ?? 0} appleCount={appleDay?.workoutCount ?? null}
          sessions={daySessions} failed={workoutDetail === "failed"} colour={colours.green} summary={summaryCard} trend={trendPanel} />
      );
    })() : place === "workouts" ? (
      <WorkoutsPlace day={day} detail={workoutDetail} appleCount={appleDay?.workoutCount ?? null} appleMinutes={appleDay?.workoutMinutes ?? null} colour={colours.green} />
    ) : null;

  return (
    <Card part="oura-ring" i={3} className="relative isolate overflow-hidden !gap-4 !rounded-[24px] !pb-5"
      label={<div><h2 className="text-xl font-semibold leading-tight tracking-tight" style={display}>Health</h2>{sync ? <p className="mt-0.5 text-xs text-muted-foreground">{sync}</p> : null}
        {source?.line ? <p data-nav-part="health-source" className="mt-0.5 text-xs text-muted-foreground" role="status">{source.line}</p> : null}</div>}
      aside={(
        <div className="flex flex-wrap items-center gap-2">
          <input ref={picker} type="file" accept=".zip,.xml,application/zip,text/xml" className="sr-only" tabIndex={-1} aria-label="Select an Apple Health export" onChange={(event) => void importHealth(event)} />
          {collapsible && ready ? <Segmented size="sm" label="Health view" options={views} value={short ? "short" : "full"} onChange={chooseView} /> : null}
          {onNas ? null : (
            <button className={button} type="button" onClick={() => picker.current?.click()} disabled={importing}>
              {importing ? `Reading export… ${importPercent}%` : apple ? "Update Apple Health" : "Import Apple Health"}
            </button>
          )}
        </div>
      )}>
      {/* A soft light at the top of the card, in the colour of the figure on show. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-48"
        style={{ background: `radial-gradient(70% 100% at 50% 0%, color-mix(in oklab, ${trendColour} 11%, transparent), transparent 72%)` }} />
      {importMessage ? (
        <p className={cn("text-[13px]", importFailed ? "font-medium text-destructive-text" : "text-muted-foreground")} role={importFailed ? "alert" : "status"}>
          {importFailed ? "Apple Health import failed. " : ""}{importMessage}
        </p>
      ) : null}
      {failed || !status ? (
        <p className="text-[13px] text-muted-foreground" role="status">{failed ? "BB could not load Oura. It will retry shortly." : "Checking Oura connection…"}</p>
      ) : null}
      {!failed && status === "setup" ? <p className="text-[13px] text-muted-foreground">Oura is not set up yet. Put your own Oura app’s OURA_CLIENT_ID and OURA_CLIENT_SECRET in ~/.config/navaigate/oura.env, and its https redirect address (ending in /api/v1/plugins/navaigate-skin/http/oura/callback) in ~/.config/navaigate/oura.redirect.</p> : null}
      {!failed && status === "connect" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] text-muted-foreground" role={connectFailed ? "alert" : undefined}>
            {connectFailed ? "BB could not start the connection. Try again." : snapshot?.message ?? "Connect Oura to see your sleep, readiness and activity in BB."}
          </p>
          {connectUrl ? <a href={connectUrl} target="_blank" rel="noopener noreferrer" className={`${button} inline-flex items-center`}>Continue to Oura</a>
            : <button className={button} type="button" disabled={connecting} onClick={() => void connect()}>{connecting ? "Preparing…" : "Connect Oura"}</button>}
        </div>
      ) : null}
      {!failed && snapshot?.message && status !== "connect" ? <p className="text-[13px] text-muted-foreground" role="status">{snapshot.message}</p> : null}
      {ready ? <PlaceRow place={short ? "overview" : place} onChoose={openPlace} /> : null}
      {ready && short ? (
        <div data-nav-part="health-short" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={cn(arrow, "h-9")} aria-label="Previous day" disabled={day === firstDay} onClick={() => choose(shiftDay(day, -1))}>‹</button>
            <h3 className="text-[15px] font-medium leading-tight" style={display} aria-live="polite">
              {longDate(day)}{day === today ? <span className="ml-2 text-xs font-normal text-muted-foreground">Today so far</span> : null}
            </h3>
            <button type="button" className={cn(arrow, "h-9")} aria-label="Next day" disabled={day === today} onClick={() => choose(shiftDay(day, 1))}>›</button>
            {day === today ? null : <button className={button} type="button" onClick={() => choose(today)}>Today</button>}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {rings.map((ring) => {
              const month = recent((key) => ringOn(ring.key, key));
              return (
                <RingSummary key={ring.key} label={ring.label} colour={ring.colour} value={ringFace(ring.key, day)}
                  usual={month.length >= 7 ? Math.round(median(month)) : null} week={dayKeys(day, 7).map((key) => ringOn(ring.key, key))} />
              );
            })}
          </div>
          <SummaryCard versions={summaries[day]} />
          <RecoveryLines night={shownNight(day)} week={weekCount(dayKeys(day, 7).map(navfitOn))} readiness={ringByDay.get(day)?.readiness ?? null} ouraSleep={ringByDay.get(day)?.sleep ?? null} standIn={standIn(day)} food={food !== null} />
          <FoodLine food={food} />
          <WorkoutsLine sessions={workouts?.sessions} />
          <FeelLine row={appleByDay.get(today)} />
        </div>
      ) : null}
      {ready && !short ? (
        <>
          <div data-nav-part="health-day" onTouchStart={swipeStart} onTouchEnd={swipeEnd}>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-medium leading-tight" style={display} aria-live="polite">
                {longDate(day)}{day === today ? <span className="ml-2 text-xs font-normal text-muted-foreground">Today so far</span> : null}
              </h3>
              {day === today ? null : <button className={button} type="button" onClick={() => choose(today)}>Today</button>}
            </div>
            <div className="flex items-stretch gap-1.5" role="group" aria-label="Choose a day. Left and right arrow keys move one day." onKeyDown={keys}>
              <button type="button" className={arrow} aria-label="Previous day" disabled={day === firstDay} onClick={() => choose(shiftDay(day, -1))}>‹</button>
              {/* A recessed track. The chosen day is a raised key that slides to the day that is pressed. */}
              <div className="nav-hl-well relative grid min-w-0 flex-1 grid-cols-7 gap-1 rounded-[14px] p-1">
                <span aria-hidden className="nav-hl-surface nav-hl-on nav-hl-slide pointer-events-none absolute bottom-1 left-1 top-1 !rounded-[10px]"
                  style={{ ["--tint" as string]: colours.violet, width: "calc((100% - 32px) / 7)", transform: `translateX(calc(${Math.max(0, strip.indexOf(day))} * (100% + 4px)))` }} />
                {strip.map((key, i) => {
                  const on = key === day;
                  const recovery = ringOn("readiness", key);
                  return (
                    <button type="button" key={i} data-day={key} aria-pressed={on} onClick={() => choose(key)}
                      aria-label={`${longDate(key)}${recovery === null ? "" : `, recovery ${recovery}`}`}
                      className={cn("relative z-10 flex min-w-0 flex-col items-center gap-0.5 rounded-[10px] py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                      <span className="text-[11px] leading-none text-muted-foreground">{weekdayFormatter.format(dayTime(key))}</span>
                      <span className={cn("text-sm font-medium leading-5 tabular-nums", key === today ? "underline decoration-2 underline-offset-4" : null)}>{Number(key.slice(8))}</span>
                      <MiniRing value={recovery} colour={colours.violet} />
                    </button>
                  );
                })}
              </div>
              <button type="button" className={arrow} aria-label="Next day" disabled={day === today} onClick={() => choose(shiftDay(day, 1))}>›</button>
            </div>
            {place === "overview" ? (
              <>
                <div className={cn("mt-2.5 grid grid-cols-2 gap-2", food ? "sm:grid-cols-4" : "sm:grid-cols-3")}>
                  {rings.map((ring) => (
                    <Ring key={ring.key} value={ringFace(ring.key, day)} label={ring.label} note={builtOn(ring.key, day)} colour={ring.colour}
                      selected={metric === ring.key} onSelect={() => openPlace(ringPlace[ring.key])} action={`Open ${ring.label}.`} />
                  ))}
                  {food ? (() => { const face = foodFace(day); return <Ring value={face.value} label="Food" note={face.note} colour={face.colour} onSelect={() => openPlace("food")} action="Open Food." />; })() : null}
                </div>
                <SummaryCard versions={summaries[day]} />
                <RecoveryLines night={shownNight(day)} week={weekCount(dayKeys(day, 7).map(navfitOn))} readiness={ringByDay.get(day)?.readiness ?? null} ouraSleep={ringByDay.get(day)?.sleep ?? null} standIn={standIn(day)} food={food !== null} />
                <div className="mt-2.5"><FoodLine food={food} /></div>
                <WorkoutsLine sessions={workouts?.sessions} className="mt-2" />
                {day === today ? <FeelLine row={appleByDay.get(today)} /> : null}
              </>
            ) : null}
          </div>

          {place === "overview" ? trendPanel : null}
          {placeView}
        </>
      ) : null}
      {ready && (short || place === "overview") ? (
        <div data-nav-part="health-groups" className={cn("flex flex-col", short ? null : "gap-3")}>
          {sections.map(({ group, tiles, flagged, chips }) => {
            // In the short view a group opens only by hand. In the full view it also opens itself where something moved.
            const stored = openGroups[short ? `short:${group.key}` : group.key];
            const open = !collapsible || (stored ?? (!short && (group.key === "recovery" || flagged.length > 0)));
            return (
              <div key={group.key} data-nav-part="health-group" className={short ? "border-t border-border py-1" : undefined}>
                {collapsible ? (
                  <button type="button" aria-expanded={open} onClick={() => toggleGroup(short ? `short:${group.key}` : group.key, !open)}
                    className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[10px] py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span aria-hidden className={cn("nav-hl-turn inline-block w-3 shrink-0 text-center text-sm leading-none text-muted-foreground", open ? "rotate-90" : null)}>›</span>
                    <span className="shrink-0 text-[15px] font-medium leading-tight" style={display}>{group.title}</span>{" "}
                    {flagged.length ? <><span className="shrink-0 rounded-full border border-border px-1.5 text-[11px] leading-4 text-muted-foreground">{flagged.length} moved</span>{" "}</> : null}
                    {open ? null : chips.length ? chips.map((tile) => (
                      <Chip key={tile.key} label={tile.entry.chip ?? tile.entry.title} value={tile.value!} flag={tile.flag} soFar={tile.partDay} colour={tile.entry.colour} />
                    )) : <span className="text-xs text-muted-foreground">No readings this day</span>}
                  </button>
                ) : <h3 className="mb-2 text-[15px] font-medium leading-tight" style={display}>{group.title}</h3>}
                {open ? (
                  tileGrid(tiles, cn(collapsible ? "mt-1.5" : null, short ? "pb-2" : null))
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <div className={cn("flex flex-col gap-2", ready ? "border-t border-border pt-3" : null)}>
        <details className="max-w-[60ch] text-[13px] leading-relaxed text-muted-foreground">
          <summary className="w-fit cursor-pointer py-1">Data sources</summary>
          <p className="mb-1 mt-2">The three rings are NavFit’s own, built from the Oura ring and the Apple Watch each night; the line under each ring says what it was built from. Recovery ({shownRecovery}) is last night against your own usual. Sleep (s1) scores time asleep against an 8-hour need, deep and REM sleep, efficiency, time awake and how regular your bedtime and wake time are. Strain (t2) counts the Watch’s heart-rate minutes by zone, NavFit sessions and steps against your own last 90 days; a day without Watch heart rate uses steps and workout minutes. Oura’s own scores are named as Oura’s.</p>
          <p className="mb-1">The Watch counts for a night only when it was worn all night: at least 70% of the ring’s time asleep, and the two nights mostly the same hours.</p>
          <p className="mb-1">On each tile, the gauge runs from the lowest to the highest reading of the last 30 days. The band is the middle half of those readings, and the marker is the chosen day. A total that is still growing today gets no low or high.</p>
          {apple ? <p>Apple Health imported {syncFormatter.format(new Date(apple.importedAt))}. {apple.days.length} days with readings. Watch and body readings stop at that import until the next one.</p>
            : onNas ? <p>Apple Health reaches your NavFit server from the NavFit app on the iPhone.</p>
            : <p>On iPhone, open Health, tap your profile and choose Export All Health Data. Select that ZIP here. BB reads it in the browser and saves only daily summaries.</p>}
        </details>
        {ready ? (
          <details className="text-[13px] text-muted-foreground" onToggle={(e) => setShowRows(e.currentTarget.open)}>
            <summary className="w-fit cursor-pointer py-1">Daily scores</summary>
            {showRows ? (
              <div className="mt-2 max-h-72 overflow-auto">
                <table className="w-full text-left tabular-nums">
                  <thead><tr><th scope="col">Date</th>{rings.map(({ label }) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
                  <tbody>{[...windowDays].reverse().map((key) => <tr key={key}><th className="py-1 font-normal" scope="row">{dayLabel(key)}</th>{rings.map((ring) => <td key={ring.key}>{ringOn(ring.key, key) ?? "—"}</td>)}</tr>)}</tbody>
                </table>
              </div>
            ) : null}
          </details>
        ) : null}
      </div>
    </Card>
  );
}

const shortDay = utc({ weekday: "short", day: "numeric", month: "short" });

/**
 * Under the rings, the detail lines: where each ring's number comes from, the band of NavFit's
 * Recovery in plain words, the stand-in's date when last night had no score, Oura's readiness under
 * its own name, and the week as a count of the nightly bands. The rings themselves carry only their names.
 */
export function RecoveryLines({ night, week, readiness, ouraSleep = null, standIn = null, food = false }: {
  night: { display: number | null; band: Band | null } | null; week: string | null; readiness: number | null;
  /** Oura's own sleep score for the day, said under its own name. */
  ouraSleep?: number | null;
  standIn?: { day: string; value: number } | null; food?: boolean;
}) {
  const leads = night?.display != null;
  return (
    <div data-nav-part="health-recovery-lines" className="mt-1.5 flex flex-col gap-0.5 px-1 text-[13px] leading-snug text-muted-foreground">
      {leads ? (
        <p data-nav-part="health-recovery-navfit">
          Recovery {night!.band ? <span className="text-foreground">{bandWords[night!.band]}</span> : null} · NavFit, last night
          {readiness === null ? "" : <> · Oura readiness <span className="tabular-nums text-foreground">{readiness}</span> (Oura, two weeks)</>}
        </p>
      ) : standIn ? (
        <p data-nav-part="health-recovery-standin">
          Recovery <span className="tabular-nums text-foreground">{standIn.value}</span> is from {shortDay.format(dayTime(standIn.day))}: last night had too little data for a NavFit score
          {readiness === null ? "" : <> · Oura readiness <span className="tabular-nums text-foreground">{readiness}</span> (Oura, two weeks)</>}
        </p>
      ) : (
        <p data-nav-part="health-recovery-none">
          No NavFit Recovery score this week{readiness === null ? "" : <> · Oura readiness <span className="tabular-nums text-foreground">{readiness}</span> (Oura, two weeks)</>}
        </p>
      )}
      {/* The week as a count of the nightly bands; never a single weekly number. */}
      {week ? <p data-nav-part="health-recovery-week">{week}</p> : null}
      <p data-nav-part="health-ring-sources">Sleep and Strain are NavFit’s own, from the ring and the Watch{ouraSleep === null ? "" : <> · Oura sleep score <span className="tabular-nums text-foreground">{ouraSleep}</span></>}{food ? " · Food is eaten against your goal" : ""}</p>
    </div>
  );
}

const timeOfDay = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * The day in words, under the rings: a bold title and a few lines that name the day's numbers and end
 * with one suggestion, written by NavFit's hidden chat on this Mac. Cut to four lines; "More" opens the
 * whole text and the day's earlier versions. Nothing at all while there is no summary yet.
 */
export function SummaryCard({ versions }: { versions: SummaryOut[] | undefined }) {
  const [open, setOpen] = useState(false);
  const latest = versions?.at(-1);
  if (!latest) return null;
  const earlier = versions!.slice(0, -1).reverse();
  return (
    <div data-nav-part="health-summary" className="nav-hl-surface mt-2 flex flex-col gap-1 px-3.5 py-3" style={{ ["--tint" as string]: colours.violet }}>
      <div className="flex items-start justify-between gap-3">
        <h4 className="text-[15px] font-semibold leading-snug" style={display}>{latest.h}</h4>
        <button type="button" className="shrink-0 rounded-full px-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Less" : "More"}</button>
      </div>
      <p className={cn("text-[13px] leading-relaxed", open ? null : "line-clamp-4")}>{latest.x}</p>
      {open ? (
        <>
          <p className="text-xs text-muted-foreground">Written {timeOfDay.format(new Date(latest.a))}{latest.k === "w" ? ", after a workout" : ""}</p>
          {earlier.map((version) => (
            <div key={version.a} data-nav-part="health-summary-earlier" className="mt-1.5 border-t border-border pt-1.5 text-[13px] text-muted-foreground">
              <p className="font-medium text-foreground">{version.h} <span className="font-normal text-muted-foreground">· {timeOfDay.format(new Date(version.a))}</span></p>
              <p className="leading-relaxed">{version.x}</p>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

const tagWords: Record<string, string> = { alcohol: "Alcohol", lateMeal: "Late meal", ill: "Ill", travel: "Travel" };

/** Today's rating from NavFit (against a usual morning), as one quiet line. Nothing when the user has not rated today. */
export function FeelLine({ row }: { row: AppleHealthDay | undefined }) {
  if (!row?.feel) return null;
  const tags = (row.tags ?? []).map((tag) => tag === "alcohol" && typeof row.drinks === "number" ? `Alcohol (${row.drinks})` : tagWords[tag] ?? tag);
  return (
    <p data-nav-part="health-feel" className="mt-1.5 px-1 text-[13px] leading-snug text-muted-foreground">
      Feel today: <span className="tabular-nums text-foreground">{row.feel} of 5</span> <span>(3 is a usual morning)</span>{tags.length ? ` · Last night: ${tags.join(", ")}` : ""}
    </p>
  );
}

const kcal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const mealNames: Record<string, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };
const timeOf = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Today's food from NavFit's log: kcal eaten against the user's kcal goal with what is left, then protein, carbs
 * and fat against theirs in their own tones, burned as one quiet line, and the day's meals in a group that
 * folds. Goals are set in the Food place or on the phone. Figures only, no advice.
 */
export function FoodLine({ food }: { food: FoodDay | null }) {
  if (!food) return null;
  const eaten = food.entries.some((entry) => entry.state === "ready") ? food.totals.kcal : 0;
  const goal = food.kcalGoal ?? null;
  const left = food.left?.kcal ?? null;
  const kcalText = goal === null ? `${kcal.format(eaten)} kcal` : `${kcal.format(eaten)} of ${kcal.format(goal)} kcal`;
  const leftText = goal === null || left === null ? "no kcal goal set (open Food to set one)" : left >= 0 ? `${kcal.format(left)} left` : `over by ${kcal.format(-left)}`;
  const macro = (name: string, tone: string, got: number, target: number | null | undefined, rest: number | null | undefined) => (
    <span key={name} data-nav-part={`health-food-${name.toLowerCase()}`} className="inline-flex items-center gap-1">
      <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: tone }} />
      <span className="text-foreground">{name}</span>
      <span className="tabular-nums">{target == null ? `${kcal.format(got)} g` : `${kcal.format(got)} of ${kcal.format(target)} g`}{rest == null ? "" : rest >= 0 ? `, ${kcal.format(rest)} left` : `, over by ${kcal.format(-rest)}`}</span>
    </span>
  );
  return (
    <div data-nav-part="health-food" className="nav-hl-surface flex flex-col gap-1 px-3 py-2.5" style={{ ["--tint" as string]: colours.gold }}>
      <p className="text-[13px] leading-snug">
        <span className="font-medium" style={display}>Food</span>{" "}
        <span className="tabular-nums">{kcalText}</span>
        <span className={cn("tabular-nums", left !== null && left < 0 ? null : "text-muted-foreground")} style={left !== null && left < 0 ? { color: macroTones.over } : undefined}>, {leftText}</span>
      </p>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] text-muted-foreground">
        {macro("Protein", macroTones.protein, food.totals.protein, food.goals?.protein, food.left?.protein)}
        {macro("Carbs", macroTones.carbs, food.totals.carbs, food.goals?.carbs, food.left?.carbs)}
        {macro("Fat", macroTones.fat, food.totals.fat, food.goals?.fat, food.left?.fat)}
      </p>
      <p data-nav-part="health-food-burned" className="text-xs text-muted-foreground">
        {food.burned === null ? "Burned today: not known yet" : `Burned today: ${kcal.format(food.burned)} kcal${food.burnedPartial ? " so far" : ""}`}
      </p>
      {food.entries.length ? (
        <details className="text-[13px] text-muted-foreground">
          <summary className="w-fit cursor-pointer py-0.5">Meals today ({food.entries.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {food.entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap gap-x-2">
                <span className="tabular-nums">{timeOf.format(new Date(entry.time))}</span>
                <span className="font-medium text-foreground">{mealNames[entry.meal] ?? entry.meal}</span>
                <span>{entry.state === "ready" ? entry.items.map((item) => item.name).join(", ") : entry.text || "Photo"}</span>
                <span className="tabular-nums">
                  {entry.state === "ready" ? `${kcal.format(entry.totals.kcal)} kcal, P ${kcal.format(entry.totals.protein)} g, C ${kcal.format(entry.totals.carbs)} g, F ${kcal.format(entry.totals.fat)} g`
                    : entry.state === "working" ? "working it out…" : "could not be worked out"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

const weight = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });

/**
 * The last three workouts logged in NavFit on the user's phones: the day, the name, the sets ticked done and
 * the weight lifted (kg times reps). Nothing at all while there are none.
 */
export function WorkoutsLine({ sessions, className }: { sessions: CardSession[] | undefined; className?: string }) {
  if (!sessions?.length) return null;
  return (
    <div data-nav-part="health-workouts" className={cn("nav-hl-surface flex flex-col gap-1 px-3 py-2.5", className)} style={{ ["--tint" as string]: colours.green }}>
      <p className="text-[13px] leading-snug"><span className="font-medium" style={display}>Workouts</span><span className="text-muted-foreground"> · the last {sessions.length === 1 ? "one" : sessions.length === 2 ? "two" : "three"} in NavFit</span></p>
      <ul className="flex flex-col gap-0.5 text-[13px] text-muted-foreground">
        {sessions.map((session) => (
          <li key={session.id} data-nav-part="health-workout" className="flex flex-wrap gap-x-2">
            <span className="tabular-nums">{session.label}</span>
            <span className="font-medium text-foreground">{session.name}</span>
            <span className="tabular-nums">{`${session.sets} set${session.sets === 1 ? "" : "s"}, ${weight.format(session.kg)} kg${session.running ? ", still going" : ""}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
