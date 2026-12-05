// Pure day and figure logic for the Health card: no React, no browser, so it can be tested as plain values.
import { healthDayMs } from "../health-data";

export const dayTime = (day: string) => Date.parse(day + "T00:00:00Z");
export const shiftDay = (day: string, by: number) => new Date(dayTime(day) + by * healthDayMs).toISOString().slice(0, 10);
/** `count` calendar days that end on `last`, oldest first. */
export const dayKeys = (last: string, count: number) => Array.from({ length: count }, (_, i) => shiftDay(last, i - count + 1));
export const clampDay = (day: string, first: string, last: string) => (day < first ? first : day > last ? last : day);

export const stepsForFullStrain = 10_000;
export const workoutMinutesForFullStrain = 60;
/**
 * BB's own Strain figure, 0 to 100: half from steps (10,000 fills that half) and half from workout minutes
 * (60 fills that half). Oura's activity score is not used because it stays near 100 on rest days.
 */
export function strain(steps: number | null, workoutMinutes: number | null): number | null {
  if (steps === null && workoutMinutes === null) return null;
  const share = (value: number | null, full: number) => Math.min(1, Math.max(0, value ?? 0) / full);
  return Math.round(50 * share(steps, stepsForFullStrain) + 50 * share(workoutMinutes, workoutMinutesForFullStrain));
}

/**
 * Workout minutes from Apple Health plus NavFit's own: a finished NavFit session that has no Apple
 * Health match adds its length (see server-workouts.ts). "No reading" stays null when neither has any.
 */
export const withNavfitMinutes = (apple: number | null | undefined, navfit: number | undefined): number | null =>
  navfit ? (apple ?? 0) + navfit : apple ?? null;
/** Each day's workout minutes for recovery's week lines: Apple Health's plus NavFit's own, 0 when neither. */
export function workoutMinutesByDay(days: ReadonlyArray<{ day: string; workoutMinutes?: number | null }>, navfit: ReadonlyMap<string, number> = new Map()) {
  const out = new Map(days.map((row) => [row.day, row.workoutMinutes ?? 0]));
  for (const [day, minutes] of navfit) out.set(day, (out.get(day) ?? 0) + minutes);
  return out;
}

export const stripLength = 7;
/** The last day of the seven-day strip that keeps the chosen day in view, inside the days BB holds. */
export function stripEnd(selected: string, end: string, first: string, last: string): string {
  let next = end;
  if (selected > next) next = selected;
  if (selected < shiftDay(next, 1 - stripLength)) next = shiftDay(selected, stripLength - 1);
  const earliest = shiftDay(first, stripLength - 1);
  if (next < earliest) next = earliest;
  return next > last ? last : next;
}

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Low, high and mean of the readings, or null when there are none. */
export function spread(values: number[]) {
  if (!values.length) return null;
  return { min: Math.min(...values), max: Math.max(...values), mean: values.reduce((sum, value) => sum + value, 0) / values.length };
}

/** Where a value sits between a low and a high, 0 to 1. Null when the range is flat, so no marker is drawn. */
export const position = (value: number, min: number, max: number) =>
  max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : null;

/** The newest reading on or before `day`, for measures that are not taken daily (weight, VO2 max). */
export function latestOnOrBefore(days: readonly string[], day: string, read: (day: string) => number | null) {
  for (let i = days.length - 1; i >= 0; i--) {
    const key = days[i]!;
    if (key > day) continue;
    const value = read(key);
    if (value !== null) return { day: key, value };
  }
  return null;
}

/**
 * A smooth SVG path through the points that never rises above or dips below the readings it joins
 * (monotone cubic, Fritsch and Carlson). A plain smooth curve would invent a peak between two days.
 */
export function smoothPath(points: ReadonlyArray<readonly [number, number]>): string {
  const n = points.length;
  const f = (value: number) => value.toFixed(1);
  if (!n) return "";
  if (n === 1) return `M${f(points[0]![0])},${f(points[0]![1])}`;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1]![0] - points[i]![0]);
    slope.push((points[i + 1]![1] - points[i]![1]) / (dx[i] || 1));
  }
  const m: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) m.push(slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2);
  m.push(slope[n - 2]!);
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / slope[i]!;
    const b = m[i + 1]! / slope[i]!;
    const size = a * a + b * b;
    if (size > 9) {
      const t = 3 / Math.sqrt(size);
      m[i] = t * a * slope[i]!;
      m[i + 1] = t * b * slope[i]!;
    }
  }
  let d = `M${f(points[0]![0])},${f(points[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${f(x0 + h)},${f(y0 + m[i]! * h)} ${f(x1 - h)},${f(y1 - m[i + 1]! * h)} ${f(x1)},${f(y1)}`;
  }
  return d;
}

/** The value at a share (0 to 1) of readings sorted low to high, by straight-line interpolation. */
export function quantile(sorted: readonly number[], share: number): number {
  if (!sorted.length) return Number.NaN;
  const at = Math.min(1, Math.max(0, share)) * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(sorted.length - 1, below + 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
}

/** Fewer readings than this say too little about what is usual. */
export const readingsForUsual = 5;

/** The middle half of the recent readings, as shares of their low-to-high range: the "usual" band on a gauge. */
export function usualBand(recent: readonly number[]): { from: number; to: number } | null {
  if (recent.length < readingsForUsual) return null;
  const sorted = [...recent].sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted.at(-1)!;
  if (max <= min) return null;
  return { from: (quantile(sorted, 0.25) - min) / (max - min), to: (quantile(sorted, 0.75) - min) / (max - min) };
}

export type Standing = "low" | "high" | "below" | "above" | "usual";
/**
 * Where a day's reading stands against its own last 30 days: at the low or high end, below or above the
 * middle half, or inside it. `partDay` is a running total of a day still in progress (steps at 10:43):
 * it says nothing yet, so it gets no standing. It is a description of this person's range, not a health verdict.
 */
export function standing(value: number, recent: readonly number[], partDay: boolean): Standing | null {
  if (partDay || recent.length < readingsForUsual) return null;
  const sorted = [...recent].sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted.at(-1)!;
  if (max <= min) return null;
  const at = (value - min) / (max - min);
  if (at <= 0.06) return "low";
  if (at >= 0.94) return "high";
  return value < quantile(sorted, 0.25) ? "below" : value > quantile(sorted, 0.75) ? "above" : "usual";
}
