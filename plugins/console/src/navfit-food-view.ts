// NavFit in bb: the rules behind the places of the BB Health tab and the Food page, kept apart from the
// drawing so they can be tested. The wording follows the iPhone app (bb-health-companion, Summary/Food.swift
// and BBHealth/FoodGoalsView.swift). Pure: no Node, no React.
import { kcalFromMacros, type FoodGoals } from "./food-goals";

// MARK: - Places

export const places = [
  { id: "overview", label: "Overview" },
  { id: "food", label: "Food" },
  { id: "recovery", label: "Recovery" },
  { id: "sleep", label: "Sleep" },
  { id: "strain", label: "Strain" },
  { id: "workouts", label: "Workouts" },
] as const;
export type Place = (typeof places)[number]["id"];
const placeIds = places.map((place) => place.id) as readonly string[];

/** Where the user was in the BB Health tab, kept in the same local storage the Home tabs use. */
export const PLACE_KEY = "nav-skin:health-place";
/** The place and the chosen day; a day of null follows today, so the next morning opens on the new day. */
export type SavedPlace = { place: Place; day: string | null };

export function readPlace(storage: Pick<Storage, "getItem"> | null = safeStorage()): SavedPlace {
  try {
    const got: unknown = JSON.parse(storage?.getItem(PLACE_KEY) ?? "null");
    if (!got || typeof got !== "object") return { place: "overview", day: null };
    const { place, day } = got as { place?: unknown; day?: unknown };
    return {
      place: typeof place === "string" && placeIds.includes(place) ? (place as Place) : "overview",
      day: typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null,
    };
  } catch {
    return { place: "overview", day: null };
  }
}

/** Saves the place and the day. Today is saved as null, so it never pins a reload to an old day. */
export function writePlace(saved: SavedPlace, today: string, storage: Pick<Storage, "setItem"> | null = safeStorage()) {
  try {
    storage?.setItem(PLACE_KEY, JSON.stringify({ place: saved.place, day: saved.day === today ? null : saved.day }));
  } catch {
    /* no storage here: the choice lasts for this visit only */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// MARK: - Numbers in words

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
export const kcalText = (value: number) => whole.format(Math.round(value));

/** "1,840 of 2,600 kcal", or "1,840 kcal" with no goal. */
export function eatenWords(eaten: number, goal: number | null): string {
  return goal === null ? `${kcalText(eaten)} kcal` : `${kcalText(eaten)} of ${kcalText(goal)} kcal`;
}

/** "760 kcal left", "At goal", "Over by 500 kcal", or "No goal set". From the rounded figures, like the server. */
export function leftWords(left: number | null, unit: "kcal" | "g", atGoal = false): string {
  if (left === null) return "No goal set";
  if (atGoal) return "At goal";
  return left >= 0 ? `${kcalText(left)} ${unit} left` : `Over by ${kcalText(-left)} ${unit}`;
}

// MARK: - Meals

export const mealOrder = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealName = (typeof mealOrder)[number];
export const mealTitles: Record<MealName, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };

type MealLike = { meal: string; time: string; state: string; totals: { kcal: number; protein: number; carbs: number; fat: number } };

/** The meals of a day, breakfast first, each with its entries in time order and the worked-out totals. Empty meals are left out. */
export function groupMeals<T extends MealLike>(entries: readonly T[]) {
  return mealOrder.flatMap((meal) => {
    const these = entries.filter((entry) => entry.meal === meal || (meal === "snack" && !(mealOrder as readonly string[]).includes(entry.meal)))
      .sort((a, b) => a.time.localeCompare(b.time));
    if (!these.length) return [];
    const ready = these.filter((entry) => entry.state === "ready");
    const sum = (pick: (entry: T) => number) => Math.round(ready.reduce((total, entry) => total + pick(entry), 0) * 10) / 10;
    return [{ meal, title: mealTitles[meal], entries: these, ready: ready.length,
      totals: { kcal: sum((e) => e.totals.kcal), protein: sum((e) => e.totals.protein), carbs: sum((e) => e.totals.carbs), fat: sum((e) => e.totals.fat) } }];
  });
}

/** Keep asking while a meal is being worked out, for at most five minutes and a little after it was added. */
export function shouldPoll(entries: ReadonlyArray<{ state: string; createdAt?: string }>, now: number): boolean {
  return entries.some((entry) => {
    if (entry.state !== "working") return false;
    const created = entry.createdAt ? Date.parse(entry.createdAt) : Number.NaN;
    return !Number.isFinite(created) || now - created < 5 * 60_000 + 15_000;
  });
}

/**
 * The moment of a meal: the chosen day at the typed "HH:MM", written with this browser's offset for that
 * day ("2026-11-29T12:30:00+01:00"), so the Mac files it on the day and at the time the user sees.
 */
export function mealMoment(day: string, time: string): string {
  const [h, m] = time.split(":").map(Number);
  const [y, mo, d] = day.split("-").map(Number);
  const local = new Date(y!, mo! - 1, d!, h ?? 0, m ?? 0, 0, 0);
  const offset = -local.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day}T${two(h ?? 0)}:${two(m ?? 0)}:00${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** "HH:MM" now, for the time field. */
export const timeNow = (at = new Date()) => `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;

// MARK: - The goals form

/** The four typed fields, before they are saved: each empty or a number as the user typed it. */
export type GoalDraft = { kcal: string; protein: string; carbs: string; fat: string };
export const emptyDraft: GoalDraft = { kcal: "", protein: "", carbs: "", fat: "" };
export const goalFields = [
  { key: "kcal", title: "Energy", unit: "kcal", step: 50, max: 10_000 },
  { key: "protein", title: "Protein", unit: "g", step: 5, max: 1000 },
  { key: "carbs", title: "Carbs", unit: "g", step: 5, max: 2000 },
  { key: "fat", title: "Fat", unit: "g", step: 5, max: 1000 },
] as const;
/** "Use these as a start": 200 g protein, 300 g carbs and 70 g fat. kcal is left as it is. */
export const startGoals = { protein: "200", carbs: "300", fat: "70" } as const;

/** Stored goals into the fields, exactly as saved: never rounded, never reformatted. */
export function draftFrom(goals: FoodGoals | null | undefined): GoalDraft {
  const text = (value: number | null | undefined) => (typeof value === "number" && value > 0 ? String(value) : "");
  return { kcal: text(goals?.kcal), protein: text(goals?.protein), carbs: text(goals?.carbs), fat: text(goals?.fat) };
}

/** A typed figure as a number: empty is none, and 0 is none too. Commas and spaces are ignored. */
export function goalNumber(text: string): number | null {
  const clean = text.replace(/[,\s]/g, "");
  if (!clean || !/^\d*\.?\d+$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** A field that is not empty and not a number above 0 (or above its limit) is a mistake to show. */
export function goalIsBad(text: string, max: number): boolean {
  if (!text.trim()) return false;
  const value = goalNumber(text);
  return value === null || value > max;
}

export const draftGoals = (draft: GoalDraft): FoodGoals => ({
  kcal: goalNumber(draft.kcal), protein: goalNumber(draft.protein), carbs: goalNumber(draft.carbs), fat: goalNumber(draft.fat),
});
export const draftHasMistake = (draft: GoalDraft) => goalFields.some((field) => goalIsBad(draft[field.key], field.max));
export const sameGoals = (a: FoodGoals, b: FoodGoals) => a.kcal === b.kcal && a.protein === b.protein && a.carbs === b.carbs && a.fat === b.fat;

/**
 * One quiet line under the fields, the phone's words. With macros and no kcal: the kcal they add up to.
 * With both and a gap: the difference, leaving both numbers as typed. Otherwise null.
 */
export function draftNote(draft: GoalDraft): string | null {
  const goals = draftGoals(draft);
  const sum = kcalFromMacros(goals);
  if (goals.kcal === null && sum !== null) return `Your macros add up to ${kcalText(sum)} kcal. That is your kcal goal.`;
  if (goals.kcal === null && (goals.protein !== null || goals.carbs !== null || goals.fat !== null)) return "Set all three macros, or a kcal goal, for the Food ring.";
  if (goals.kcal !== null && sum !== null && Math.abs(goals.kcal - sum) >= 1) {
    // Rounded half away from zero, as the phone does, so both say the same gap.
    const raw = goals.kcal - sum;
    const gap = Math.sign(raw) * Math.round(Math.abs(raw));
    return `Your macros add up to ${kcalText(sum)} kcal, ${kcalText(Math.abs(gap))} ${gap > 0 ? "less" : "more"} than your kcal goal.`;
  }
  return null;
}

/** A step up or down to the next round figure (50 kcal, 5 g); stepping below the first step empties the field. */
export function nudge(text: string, step: number): string {
  const now = goalNumber(text) ?? 0;
  const next = step > 0 ? Math.floor(now / step) * step + step : Math.ceil(now / -step) * -step + step;
  return next <= 0 ? "" : String(next);
}

/** What the settings operation is sent: every goal, null where empty, so clearing a field clears the goal. */
export const goalsChange = (draft: GoalDraft) => {
  const goals = draftGoals(draft);
  return { kcalGoal: goals.kcal, proteinGoal: goals.protein, carbsGoal: goals.carbs, fatGoal: goals.fat };
};
