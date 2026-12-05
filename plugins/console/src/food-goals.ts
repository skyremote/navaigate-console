// NavFit's food goals, the rules the Mac card and the server share: the kcal goal (the user's own, or worked
// out from their macros), and the Food ring against it. The phone keeps the same rules in Shared/HealthNow.swift,
// pinned by the same table of cases. Pure: no Node, so the card can use it too.

/** The goals as the user typed them. kcal is their own kcal goal, not one worked out from the macros. */
export type FoodGoals = { kcal: number | null; protein: number | null; carbs: number | null; fat: number | null };
/** 4 kcal a gram of protein and carbs, 9 of fat. Only when all three are set, otherwise null. */
export function kcalFromMacros(goals: Pick<FoodGoals, "protein" | "carbs" | "fat">): number | null {
  if (goals.protein === null || goals.carbs === null || goals.fat === null) return null;
  return Math.round(goals.protein * 4 + goals.carbs * 4 + goals.fat * 9);
}

/** The kcal goal the ring fills towards: the user's own, or the macros' sum when they left kcal empty and set all three. */
export function kcalGoalOf(goals: FoodGoals): number | null {
  return goals.kcal ?? kcalFromMacros(goals);
}

export type RingState = "none" | "under" | "at" | "over";
/** The share at or above which the ring counts as at goal, and above which it is over: within 5 per cent either side. */
export const atGoalLow = 0.95;
export const atGoalHigh = 1.05;

/**
 * The Food ring: kcal eaten against the day's kcal goal. Under 95 per cent it fills to the share; from 95
 * to 105 per cent it is full; above that it stays full and says how far over. No goal gives "none" and no
 * share; nothing eaten yet counts as 0.
 */
export function foodRing(eaten: number | null, kcalGoal: number | null): { state: RingState; share: number | null; over: number | null } {
  if (kcalGoal === null || kcalGoal <= 0) return { state: "none", share: null, over: null };
  const ate = Math.round(eaten ?? 0);
  const goalKcal = Math.round(kcalGoal);
  const part = ate / goalKcal;
  if (part < atGoalLow) return { state: "under", share: Math.round(part * 100), over: null };
  if (part <= atGoalHigh) return { state: "at", share: 100, over: null };
  return { state: "over", share: 100, over: ate - goalKcal };
}

/** The three macro tones, the same on the Mac card and on the phone: protein, carbs, fat. And the over-goal tone. */
export const macroTones = { protein: "#e0735a", carbs: "#e8b33c", fat: "#5b9bd5", over: "#c8414b" } as const;
