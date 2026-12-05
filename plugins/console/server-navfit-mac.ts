// NavFit from inside bb on the Mac: the BB Health tab's Food page logs a meal, deletes one and sets the food
// goals, and its Workouts place reads the sessions and plans. These are private RPCs for the bb page only
// (no HTTP route): each refuses any caller that is not the bb client. Every change goes through the same
// food log, the same checks (foodRequest) and the same hidden estimate chat as the phone's /health/food, so
// the phones see the same meals and goals after their next refresh. A meal typed or dictated here carries
// source "chat", the value the phone already reads for meals that did not come from a phone.
import { z } from "zod";
import { foodRequest, offsetOf, type Food, type FoodEntry } from "./server-food";
import { sessionLines, shortDay, type StoredRecord, type WorkoutsState } from "./server-workouts";

const meal = z.enum(["breakfast", "lunch", "dinner", "snack"]);
const goal = (max: number) => z.number().finite().min(0).max(max).nullable();
const anything = <T>() => z.custom<T>((value) => typeof value === "object" && value !== null);

type Entry = Omit<FoodEntry, "threadId">;
export type MacSession = ReturnType<typeof sessionLines>[number] & { label: string };
export type MacPlan = { id: string; name: string; exercises: number; sets: number; names: string[]; by: string | null; changed: string };
export type MacWorkouts = { sessions: MacSession[]; plans: MacPlan[] };

export const navfitMacContract = {
  /** Logs what the user ate. text as typed or dictated (they checked it first); meal left out is worked out from the time. */
  food_add: {
    input: z.object({ text: z.string().max(1000), meal: meal.optional(), at: z.string().max(40).optional() }).strict(),
    output: anything<{ entry: Entry }>(),
  },
  food_delete: { input: z.object({ id: z.string().min(1).max(64) }).strict(), output: z.object({ ok: z.literal(true) }) },
  /** All four goals, null for none: a field left empty clears that goal. */
  food_goals: {
    input: z.object({ kcalGoal: goal(10_000), proteinGoal: goal(1000), carbsGoal: goal(2000), fatGoal: goal(1000) }).strict(),
    output: anything<{ settings: Record<string, unknown> }>(),
  },
  navfit_workouts_detail: { input: z.null(), output: anything<MacWorkouts>() },
} as const;

const strip = (entry: FoodEntry): Entry => {
  const { threadId: _thread, ...rest } = entry;
  return rest;
};

/** The sessions of the last 30 days (newest first, at most 30) and every plan, for the read-only Workouts place. */
export function macWorkouts(state: WorkoutsState, today: string, zone?: string): MacWorkouts {
  const first = new Date(Date.parse(today + "T00:00:00Z") - 29 * 86_400_000).toISOString().slice(0, 10);
  const sessions = sessionLines(state, zone).filter((line) => line.day >= first && line.day <= today).slice(0, 30)
    .map((line) => ({ ...line, label: shortDay(line.day) }));
  const plans = (Object.values(state.plans) as Array<StoredRecord & { name?: unknown; by?: unknown; items?: Array<{ exerciseName?: unknown; sets?: unknown[] }> }>)
    .filter((plan) => plan.deleted !== true)
    .map((plan) => {
      const items = Array.isArray(plan.items) ? plan.items : [];
      return {
        id: plan.id, name: typeof plan.name === "string" ? plan.name : "Plan", exercises: items.length,
        sets: items.reduce((sum, item) => sum + (Array.isArray(item.sets) ? item.sets.length : 0), 0),
        names: items.map((item) => (typeof item.exerciseName === "string" ? item.exerciseName : "")).filter(Boolean),
        by: typeof plan.by === "string" ? plan.by : null, changed: String(plan.updatedAt).slice(0, 10),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { sessions, plans };
}

type Caller = { experimental_caller: { kind: string } };
const onlyBb = (context: Caller, what: string) => {
  if (context.experimental_caller.kind !== "client") throw new Error(`${what} is private to BB.`);
};
/** The first problem in a request, in the same words the phone's route uses. */
const problem = (error: z.ZodError) => "The request does not match: " + (error.issues[0]?.path.join(".") || "op") + " " + (error.issues[0]?.message ?? "");

export function navfitMacHandlers(food: Food, workouts: () => WorkoutsState, today: () => string) {
  return {
    food_add: async (input: z.infer<typeof navfitMacContract.food_add.input>, context: Caller) => {
      onlyBb(context, "The food log");
      const parsed = foodRequest.safeParse({ op: "add", text: input.text, ...(input.meal ? { meal: input.meal } : {}), ...(input.at ? { at: input.at } : {}) });
      if (!parsed.success) throw new Error(problem(parsed.error));
      if (parsed.data.op !== "add") throw new Error("Not an add.");
      const body = parsed.data;
      if (!body.text) throw new Error("Say what you ate.");
      const entry = await food.add({ text: body.text, meal: body.meal, at: body.at ? new Date(body.at) : undefined, offsetMinutes: body.at ? offsetOf(body.at) : undefined, source: "chat" });
      return { entry: strip(entry) };
    },
    food_delete: async (input: { id: string }, context: Caller) => {
      onlyBb(context, "The food log");
      await food.remove(input.id);
      return { ok: true as const };
    },
    food_goals: async (input: z.infer<typeof navfitMacContract.food_goals.input>, context: Caller) => {
      onlyBb(context, "The food goals");
      const parsed = foodRequest.safeParse({ op: "settings", ...input });
      if (!parsed.success) throw new Error(problem(parsed.error));
      const { op: _op, ...change } = parsed.data as Extract<z.infer<typeof foodRequest>, { op: "settings" }>;
      return { settings: await food.settings(change) };
    },
    navfit_workouts_detail: (_input: null, context: Caller) => {
      onlyBb(context, "The workout log");
      return macWorkouts(workouts(), today());
    },
  };
}
