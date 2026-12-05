import { describe, expect, it } from "vitest";
import {
  PLACE_KEY, draftFrom, draftGoals, draftHasMistake, draftNote, eatenWords, goalIsBad, goalNumber, goalsChange, groupMeals, leftWords, mealMoment, nudge,
  readPlace, shouldPoll, writePlace,
} from "../src/navfit-food-view";

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, map };
};

describe("NavFit in bb: the places and their saved choice", () => {
  it("starts on Overview following today, and keeps a place and an earlier day across a reload", () => {
    const store = memory();
    expect(readPlace(store)).toEqual({ place: "overview", day: null });
    writePlace({ place: "food", day: "2026-11-27" }, "2026-11-30", store);
    expect(readPlace(store)).toEqual({ place: "food", day: "2026-11-27" });
  });

  it("saves today as no day at all, so tomorrow opens on tomorrow", () => {
    const store = memory();
    writePlace({ place: "sleep", day: "2026-11-30" }, "2026-11-30", store);
    expect(JSON.parse(store.map.get(PLACE_KEY)!)).toEqual({ place: "sleep", day: null });
    expect(readPlace(store)).toEqual({ place: "sleep", day: null });
  });

  it("treats a stored value that is broken or from elsewhere as Overview and today", () => {
    for (const raw of ["not json", '"food"', '{"place":"nowhere","day":"yesterday"}', "null"]) {
      expect(readPlace({ getItem: () => raw })).toEqual({ place: "overview", day: null });
    }
    expect(readPlace({ getItem: () => { throw new Error("blocked"); } })).toEqual({ place: "overview", day: null });
    expect(() => writePlace({ place: "food", day: null }, "2026-11-30", { setItem: () => { throw new Error("full"); } })).not.toThrow();
  });
});

describe("NavFit in bb: the Food page in words", () => {
  it("says eaten against the goal, what is left, at goal, and over, from whole numbers", () => {
    expect(eatenWords(1840.4, 2600)).toBe("1,840 of 2,600 kcal");
    expect(eatenWords(1840, null)).toBe("1,840 kcal");
    expect(leftWords(760, "kcal")).toBe("760 kcal left");
    expect(leftWords(-500, "kcal")).toBe("Over by 500 kcal");
    expect(leftWords(40, "kcal", true)).toBe("At goal");
    expect(leftWords(null, "g")).toBe("No goal set");
    expect(leftWords(-12, "g")).toBe("Over by 12 g");
  });

  it("groups the day's meals breakfast first, in time order, with the worked-out totals only", () => {
    const e = (id: string, meal: string, time: string, state: string, kcal: number) => ({ id, meal, time, state, totals: { kcal, protein: 10, carbs: 20, fat: 5 } });
    const groups = groupMeals([e("d", "dinner", "2026-11-30T19:00:00Z", "ready", 800), e("b2", "breakfast", "2026-11-30T09:00:00Z", "working", 0),
      e("b1", "breakfast", "2026-11-30T07:30:00Z", "ready", 300), e("x", "elevenses", "2026-11-30T11:00:00Z", "ready", 100)]);
    expect(groups.map((g) => [g.title, g.entries.map((x) => x.id)])).toEqual([["Breakfast", ["b1", "b2"]], ["Dinner", ["d"]], ["Snack", ["x"]]]);
    expect(groups[0]!.totals).toEqual({ kcal: 300, protein: 10, carbs: 20, fat: 5 });
    expect(groups[0]!.ready).toBe(1);
  });

  it("asks again while a meal is being worked out, for five minutes and a little more", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(shouldPoll([{ state: "working", createdAt: "2026-11-30T11:58:00Z" }], now)).toBe(true);
    expect(shouldPoll([{ state: "working", createdAt: "2026-11-30T11:50:00Z" }], now)).toBe(false);
    expect(shouldPoll([{ state: "ready", createdAt: "2026-11-30T11:59:00Z" }], now)).toBe(false);
  });

  it("writes the meal's moment on the chosen day with this browser's offset for that day", () => {
    const at = mealMoment("2026-11-29", "08:05");
    expect(at).toMatch(/^2026-11-29T08:05:00[+-]\d{2}:\d{2}$/);
    // The same moment, read back, is 08:05 on the 29th here.
    const back = new Date(at);
    expect([back.getFullYear(), back.getMonth() + 1, back.getDate(), back.getHours(), back.getMinutes()]).toEqual([2026, 11, 29, 8, 5]);
  });
});

describe("NavFit in bb: the goals form arithmetic", () => {
  it("reads typed figures as numbers, empty and 0 as none, and never rounds a stored goal", () => {
    expect(goalNumber("2,600")).toBe(2600);
    expect(goalNumber(" 203 ")).toBe(203);
    expect(goalNumber("72.5")).toBe(72.5);
    expect(goalNumber("")).toBeNull();
    expect(goalNumber("0")).toBeNull();
    expect(goalNumber("abc")).toBeNull();
    expect(draftFrom({ kcal: 2615.5, protein: 203, carbs: null, fat: 70 })).toEqual({ kcal: "2615.5", protein: "203", carbs: "", fat: "70" });
  });

  it("marks a field that is not a number above 0 or above its limit, and leaves an empty one alone", () => {
    expect(goalIsBad("", 1000)).toBe(false);
    expect(goalIsBad("abc", 1000)).toBe(true);
    expect(goalIsBad("-5", 1000)).toBe(true);
    expect(goalIsBad("1001", 1000)).toBe(true);
    expect(draftHasMistake({ kcal: "2600", protein: "200", carbs: "x", fat: "" })).toBe(true);
    expect(draftHasMistake({ kcal: "2600", protein: "200", carbs: "", fat: "" })).toBe(false);
  });

  it("says the phone's line when the macros and the kcal goal disagree, and when the macros stand in for kcal", () => {
    expect(draftNote({ kcal: "2600", protein: "200", carbs: "300", fat: "70" })).toBe("Your macros add up to 2,630 kcal, 30 more than your kcal goal.");
    expect(draftNote({ kcal: "2700", protein: "200", carbs: "300", fat: "70" })).toBe("Your macros add up to 2,630 kcal, 70 less than your kcal goal.");
    expect(draftNote({ kcal: "", protein: "200", carbs: "300", fat: "70" })).toBe("Your macros add up to 2,630 kcal. That is your kcal goal.");
    expect(draftNote({ kcal: "", protein: "200", carbs: "", fat: "" })).toBe("Set all three macros, or a kcal goal, for the Food ring.");
    expect(draftNote({ kcal: "2630", protein: "200", carbs: "300", fat: "70" })).toBeNull();
    // Half a kcal rounds away from zero, as on the phone.
    expect(draftNote({ kcal: "2615.5", protein: "200", carbs: "300", fat: "70" })).toBe("Your macros add up to 2,630 kcal, 15 more than your kcal goal.");
    expect(draftNote({ kcal: "2600", protein: "", carbs: "", fat: "" })).toBeNull();
  });

  it("steps 50 kcal and 5 g to the next round figure, and empties below the first step", () => {
    expect(nudge("", 50)).toBe("50");
    expect(nudge("2600", 50)).toBe("2650");
    expect(nudge("2615", 50)).toBe("2650");
    expect(nudge("2615", -50)).toBe("2600");
    expect(nudge("203", 5)).toBe("205");
    expect(nudge("203", -5)).toBe("200");
    expect(nudge("5", -5)).toBe("");
  });

  it("sends every goal on save, null where empty, the numbers exactly as typed", () => {
    expect(goalsChange({ kcal: "2615.5", protein: "203", carbs: "", fat: "70" })).toEqual({ kcalGoal: 2615.5, proteinGoal: 203, carbsGoal: null, fatGoal: 70 });
    expect(goalsChange({ kcal: "", protein: "", carbs: "", fat: "" })).toEqual({ kcalGoal: null, proteinGoal: null, carbsGoal: null, fatGoal: null });
    expect(draftGoals({ kcal: "0", protein: "", carbs: "", fat: "" }).kcal).toBeNull();
  });
});
