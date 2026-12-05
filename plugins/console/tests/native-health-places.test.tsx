// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDateKey } from "../health-data";
import { createFood, createFoodStore, type FoodItem } from "../server-food";
import { navfitMacHandlers } from "../server-navfit-mac";
import { emptyWorkouts } from "../server-workouts";
import { dayKeys } from "../src/health-view";
import type { DictationParts, RecorderLike } from "../src/dictation";

// These render the whole card several times; give them room on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const today = localDateKey(Date.now());
const days = dayKeys(today, 40);
const oura = {
  status: "ready" as const, checkedAt: new Date().toISOString(), message: null,
  days: days.map((day, i) => ({ day, sleep: 40 + i, readiness: 50 + i, activity: 99, steps: 4000, sleepSeconds: 20_000 + i * 60, hrv: 30 + i, restingHeartRate: 60, stressSeconds: 3600,
    night: { inBedSeconds: 30_000, deepSeconds: 5400, remSeconds: 6000, lightSeconds: 12_000, awakeSeconds: 1800 } })),
};

// The food log is the real one, in a temporary folder, reached through the same handlers bb registers.
const world = vi.hoisted(() => ({ rpc: null as null | ((name: string, input: unknown) => unknown), calls: [] as string[] }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  const client = { call: async (name: string, input: unknown) => { world.calls.push(name); return world.rpc!(name, input); } };
  return { ...actual, useRpc: () => client, useSdk: () => ({ system: { transcribeVoice: async () => ({ text: "" }) } }) };
});

import { OuraCard } from "../src/oura-card";
import { FoodPlace } from "../src/health-food-place";
import { PLACE_KEY } from "../src/navfit-food-view";

let dir: string;
let startFails = false;
let started: string[] = [];
let food: ReturnType<typeof createFood>;
const bbPage = { experimental_caller: { kind: "client" } };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-places-"));
  startFails = false;
  started = [];
  world.calls = [];
  food = createFood(createFoodStore(dir), {
    async start(entry) { if (startFails) throw new Error("no provider"); started.push(entry.id); return `thr_${entry.id}`; },
    async remove() {},
  }, () => null, { now: () => Date.now(), later: () => undefined });
  const handlers = navfitMacHandlers(food, () => emptyWorkouts(), () => today);
  world.rpc = (name, input) => {
    switch (name) {
      case "oura_home": return oura;
      case "apple_health_home": return null;
      case "food_day": return food.day((input as { day?: string } | null)?.day);
      case "navfit_summaries": return {};
      case "navfit_workouts": return { sessions: [], minutes: {} };
      case "navfit_workouts_detail": return handlers.navfit_workouts_detail(null, bbPage);
      case "food_add": return handlers.food_add(input as never, bbPage);
      case "food_delete": return handlers.food_delete(input as never, bbPage);
      case "food_goals": return handlers.food_goals(input as never, bbPage);
      default: return null;
    }
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

const item = (name: string, kcal: number, protein: number, carbs: number, fat: number): FoodItem => ({ name, grams: 100, kcal, protein, carbs, fat });
async function eat(text: string, items: FoodItem[], meal: "breakfast" | "lunch" | "dinner" | "snack" = "lunch") {
  const entry = await food.add({ text, meal, source: "chat" });
  await food.result(entry.id, { items, confidence: "medium", note: "Typical portions." });
  return entry.id;
}
const goals = (kcal: number | null, protein: number | null = 200, carbs: number | null = 300, fat: number | null = 70) =>
  food.settings({ kcalGoal: kcal, proteinGoal: protein, carbsGoal: carbs, fatGoal: fat });
const place = () => document.querySelector('[data-nav-part="health-food-place"]') as HTMLElement | null;
const showFood = async () => { render(<FoodPlace day={today} today={today} pollMs={30} />); await waitFor(() => expect(place()).toBeTruthy()); };
const memoryStorage = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); }, clear: () => map.clear(), key: () => null, length: 0, map };
};

describe("The BB Health tab: places", () => {
  it("opens a place from the row and from a ring, goes back to Overview, and keeps the place across a reload", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    await eat("a chicken wrap", [item("Chicken wrap", 480, 32, 46, 17)]);
    const { unmount } = render(<OuraCard collapsible />);
    const row = await waitFor(() => screen.getByRole("group", { name: "Health places" }));
    for (const name of ["Overview", "Food", "Recovery", "Sleep", "Strain", "Workouts"]) expect(row.querySelector(`button[data-value="${name.toLowerCase()}"]`)).toBeTruthy();
    // The Food ring opens Food.
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: /^Food: .*Open Food\.$/ })));
    await waitFor(() => expect(place()).toBeTruthy());
    expect(JSON.parse(storage.map.get(PLACE_KEY)!)).toEqual({ place: "food", day: null });
    // The day strip stays on top.
    expect(screen.getByRole("group", { name: /Choose a day/ })).toBeTruthy();
    // A reload opens on Food again.
    unmount();
    render(<OuraCard collapsible />);
    await waitFor(() => expect(place()).toBeTruthy());
    // Back to Overview.
    fireEvent.click(screen.getByRole("button", { name: "Back to Overview" }));
    expect(place()).toBeNull();
    expect(screen.getByRole("button", { name: /^Recovery: / })).toBeTruthy();
    expect(JSON.parse(storage.map.get(PLACE_KEY)!).place).toBe("overview");
    // The rings open their places; Sleep shows Oura's stages and the time in bed.
    fireEvent.click(screen.getByRole("button", { name: /^Sleep: .*Open Sleep\.$/ }));
    const sleep = document.querySelector('[data-nav-part="health-sleep-place"]')!;
    expect(sleep.textContent).toContain("Time in bed8h 20m");
    expect(sleep.querySelector('[data-nav-part="health-sleep-stages"]')!.textContent).toContain("Deep 1h 30m");
    const again = screen.getByRole("group", { name: "Health places" });
    fireEvent.click(again.querySelector('button[data-value="strain"]')!);
    expect(document.querySelector('[data-nav-part="health-strain-place"]')!.textContent).toContain("4,000");
    fireEvent.click(again.querySelector('button[data-value="workouts"]')!);
    await waitFor(() => expect(document.querySelector('[data-nav-part="health-workouts-place"]')!.textContent).toContain("No plans yet"));
    fireEvent.click(again.querySelector('button[data-value="recovery"]')!);
    expect(document.querySelector('[data-nav-part="health-recovery-place"]')).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Recovery trend" })).toBeTruthy();
  });

  it("says so in one line when NavFit's workouts cannot be read, instead of reading for ever", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const base = world.rpc!;
    world.rpc = (name, input) => (name === "navfit_workouts_detail" ? Promise.reject(new Error("offline")) : base(name, input));
    render(<OuraCard collapsible />);
    const row = await waitFor(() => screen.getByRole("group", { name: "Health places" }));
    fireEvent.click(row.querySelector('button[data-value="workouts"]')!);
    await waitFor(() => expect(document.body.textContent).toContain("BB could not read NavFit’s workouts."));
    expect(document.body.textContent).not.toContain("Reading NavFit’s workouts");
  });

  it("keeps an earlier day chosen on the strip across a reload, and today is not pinned", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    const { unmount } = render(<OuraCard collapsible />);
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Previous day" })));
    await waitFor(() => expect(JSON.parse(storage.map.get(PLACE_KEY)!).day).toBe(dayKeys(today, 2)[0]));
    unmount();
    render(<OuraCard collapsible />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Today" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(JSON.parse(storage.map.get(PLACE_KEY)!).day).toBeNull());
  });
});

describe("The Food place", () => {
  it("under goal: the ring's share, eaten of the goal with what is left, the macro bars with grams left, and the meals grouped", async () => {
    await goals(2600);
    await eat("porridge", [item("Porridge with milk", 420, 18, 60, 11)], "breakfast");
    await eat("chicken wrap and a flat white", [item("Chicken wrap", 480, 32, 46, 17), item("Flat white", 110, 6, 9, 6)], "lunch");
    await showFood();
    const page = place()!;
    expect(screen.getByRole("img", { name: /^Food: / }).getAttribute("aria-label")).toBe("Food: 39 out of 100");
    expect(page.querySelector('[data-nav-part="health-food-kcal"]')!.textContent).toBe("1,010 of 2,600 kcal1,590 kcal left");
    expect(page.querySelector('[data-nav-part="health-food-bar-protein"]')!.textContent).toBe("Protein56 of 200 g144 g left");
    expect(page.querySelector('[data-nav-part="health-food-bar-fat"]')!.textContent).toBe("Fat34 of 70 g36 g left");
    expect(page.querySelector('[data-nav-part="health-food-place-burned"]')!.textContent).toBe("Burned today: not known yet");
    const meals = Array.from(page.querySelectorAll('[data-nav-part="health-food-meal"]'));
    expect(meals.map((m) => m.getAttribute("aria-label"))).toEqual(["Breakfast", "Lunch"]);
    expect(meals[1]!.textContent).toContain("590 kcal");
    expect(meals[1]!.textContent).toContain("P 38 · C 55 · F 23 g");
    expect(meals[1]!.textContent).toContain("Flat white 100 g");
    expect(page.querySelector('[data-nav-part="health-food-chart"]')!.textContent).toContain("1 of 14 days logged");
  });

  it("at goal and over goal: full ring, then how far over in the over tone, on the bars too", async () => {
    await goals(1000, 30);
    await eat("big lunch", [item("Lunch", 1010, 40, 100, 30)]);
    await showFood();
    expect(place()!.querySelector('[data-nav-part="health-food-kcal"]')!.textContent).toContain("At goal");
    expect(screen.getByRole("img", { name: /^Food: / }).getAttribute("aria-label")).toBe("Food: 100 out of 100");
    cleanup();
    await eat("pudding", [item("Sticky toffee pudding", 500, 5, 70, 20)], "dinner");
    await showFood();
    expect(place()!.querySelector('[data-nav-part="health-food-kcal"]')!.textContent).toBe("1,510 of 1,000 kcalOver by 510 kcal");
    expect(screen.getByRole("img", { name: /^Food: / }).textContent).toContain("Over by 510 kcal");
    expect(place()!.querySelector('[data-nav-part="health-food-bar-protein"]')!.textContent).toBe("Protein45 of 30 gOver by 15 g");
  });

  it("with no goal: no ring figure, the kcal alone, and a pointer to Goals", async () => {
    await eat("toast", [item("Toast", 200, 6, 30, 5)]);
    await showFood();
    expect(screen.getByRole("img", { name: /^Food: / }).getAttribute("aria-label")).toBe("Food: no reading");
    expect(place()!.querySelector('[data-nav-part="health-food-kcal"]')!.textContent).toBe("200 kcalNo kcal goal set. Press Goals to set one.");
    expect(place()!.querySelector('[data-nav-part="health-food-bar-carbs"]')!.textContent).toBe("Carbs30 gNo goal");
  });

  it("the goals form: the phone's fields, steps and line; Save stores the numbers as typed; Clear and Save removes them", async () => {
    await showFood();
    fireEvent.click(screen.getByRole("button", { name: "Goals" }));
    const form = screen.getByRole("group", { name: "Food goals" });
    const energy = screen.getByLabelText("Energy") as HTMLInputElement;
    expect(energy.value).toBe("");
    expect((screen.getByRole("button", { name: "Save goals" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Use these as a start" }));
    expect((screen.getByLabelText("Protein") as HTMLInputElement).value).toBe("200");
    expect(form.querySelector('[data-nav-part="health-food-goals-note"]')!.textContent).toBe("Your macros add up to 2,630 kcal. That is your kcal goal.");
    fireEvent.change(energy, { target: { value: "2615.5" } });
    expect(form.querySelector('[data-nav-part="health-food-goals-note"]')!.textContent).toBe("Your macros add up to 2,630 kcal, 15 more than your kcal goal.");
    fireEvent.click(screen.getByRole("button", { name: "Protein up 5" }));
    expect((screen.getByLabelText("Protein") as HTMLInputElement).value).toBe("205");
    fireEvent.change(screen.getByLabelText("Fat"), { target: { value: "abc" } });
    expect(screen.getByText("Type numbers above 0, or leave a goal empty.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save goals" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Fat"), { target: { value: "72.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save goals" }));
    await waitFor(() => expect(screen.getByText(/Goals saved/)).toBeTruthy());
    expect(food.day().goals).toEqual({ kcal: 2615.5, protein: 205, carbs: 300, fat: 72.5 });
    // Open again: the stored numbers come back exactly as typed.
    fireEvent.click(screen.getByRole("button", { name: "Goals" }));
    expect((screen.getByLabelText("Energy") as HTMLInputElement).value).toBe("2615.5");
    expect((screen.getByLabelText("Fat") as HTMLInputElement).value).toBe("72.5");
    fireEvent.click(screen.getByRole("button", { name: "Clear all goals" }));
    expect((screen.getByLabelText("Energy") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Save goals" }));
    await waitFor(() => expect(food.day().goals).toEqual({ kcal: null, protein: null, carbs: null, fat: null }));
  });

  it("adds by typing: working it out, then ready when the estimate lands; a meal can be deleted after a confirm", async () => {
    await showFood();
    const words = screen.getByLabelText("What did you eat?") as HTMLTextAreaElement;
    fireEvent.change(words, { target: { value: "TEST two boiled eggs" } });
    fireEvent.change(screen.getByLabelText("Meal"), { target: { value: "breakfast" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "07:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByText("Working it out…")).toBeTruthy());
    expect(words.value).toBe("");
    const [entry] = food.day().entries;
    expect(entry).toMatchObject({ text: "TEST two boiled eggs", meal: "breakfast", source: "chat", day: today, state: "working" });
    expect(new Date(entry!.time).getHours()).toBe(7);
    expect(started).toEqual([entry!.id]);
    await food.result(entry!.id, { items: [item("Boiled egg", 156, 12.6, 1.2, 10.6)], confidence: "high", note: "Two medium eggs." });
    await waitFor(() => expect(place()!.querySelector('[data-nav-part="health-food-entry"]')!.getAttribute("data-state")).toBe("ready"));
    expect(place()!.textContent).toContain("Two medium eggs.");
    fireEvent.click(screen.getByRole("button", { name: "Delete TEST two boiled eggs" }));
    expect(screen.getByText("Delete this meal from the log?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(food.day().entries).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Delete TEST two boiled eggs" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(food.day().entries).toHaveLength(0));
    await waitFor(() => expect(screen.getByText("Nothing logged on this day.")).toBeTruthy());
  });

  it("the time follows the clock until the user changes it: a page left open logs the moment of Add, and goes back to now after Add", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = new Date();
      start.setHours(8, 0, 0, 0);
      vi.setSystemTime(start);
      await showFood();
      expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe("08:00");
      // Hours later, with the page still open.
      const later = new Date(start);
      later.setHours(13, 20);
      vi.setSystemTime(later);
      fireEvent.change(screen.getByLabelText("What did you eat?"), { target: { value: "TEST a sandwich" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(food.day().entries).toHaveLength(1));
      const first = new Date(food.day().entries[0]!.time);
      expect([first.getHours(), first.getMinutes()]).toEqual([13, 20]);
      expect(food.day().entries[0]!.meal).toBe("lunch");
      // A time the user types is kept for that meal only.
      fireEvent.change(screen.getByLabelText("Time"), { target: { value: "07:15" } });
      fireEvent.change(screen.getByLabelText("What did you eat?"), { target: { value: "TEST porridge" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(food.day().entries).toHaveLength(2));
      const second = food.day().entries.find((e) => e.text === "TEST porridge")!;
      expect(new Date(second.time).getHours()).toBe(7);
      await waitFor(() => expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe("13:20"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed estimate shows its reason and Try again, which logs the same words again and drops the failed one", async () => {
    startFails = true;
    await showFood();
    fireEvent.change(screen.getByLabelText("What did you eat?"), { target: { value: "TEST a banana" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("The estimate could not start: no provider"));
    const failedId = food.day().entries[0]!.id;
    startFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Working it out…")).toBeTruthy());
    const after = food.day().entries;
    expect(after).toHaveLength(1);
    expect(after[0]!.id).not.toBe(failedId);
    expect(after[0]!.text).toBe("TEST a banana");
  });
});

describe("The Food place: dictation", () => {
  function fakeMic(refuse = false) {
    const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
    const sent: Blob[] = [];
    let recorder: RecorderLike & { emit(n: number): void } = null!;
    const parts: DictationParts = {
      getStream: () => (refuse ? Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })) : Promise.resolve({ getTracks: () => tracks })),
      makeRecorder: () => {
        recorder = { mimeType: "audio/mp4", ondataavailable: null, onstop: null, onerror: null, start() {}, stop() { this.onstop?.(); },
          emit(n: number) { this.ondataavailable?.({ data: new Blob([new Uint8Array(n)]) }); } } as RecorderLike & { emit(n: number): void };
        return recorder;
      },
      transcribe: async (audio) => { sent.push(audio); return "TEST porridge with blueberries"; },
      later: () => 0, cancelLater: () => {},
    };
    return { parts, tracks, sent, recorder: () => recorder };
  }

  it("records, puts the words in the field to check, logs nothing until Add, and keeps no audio", async () => {
    const mic = fakeMic();
    render(<FoodPlace day={today} today={today} pollMs={30} dictation={mic.parts} />);
    const button = await waitFor(() => screen.getByRole("button", { name: "Dictate what you ate" }));
    fireEvent.click(button);
    const stop = await waitFor(() => screen.getByRole("button", { name: "Stop recording" }));
    expect(screen.getByText(/Recording\. Press the button again to stop/)).toBeTruthy();
    mic.recorder().emit(4000);
    fireEvent.click(stop);
    const words = screen.getByLabelText("What did you eat?") as HTMLTextAreaElement;
    await waitFor(() => expect(words.value).toBe("TEST porridge with blueberries"));
    expect(screen.getByText("Check the words, then press Add.")).toBeTruthy();
    expect(mic.sent).toHaveLength(1);
    expect(mic.tracks[0]!.stopped).toBe(true);
    // Nothing was logged by dictating.
    expect(world.calls).not.toContain("food_add");
    expect(food.day().entries).toHaveLength(0);
    // The user can change the words, then Add logs them.
    fireEvent.change(words, { target: { value: "TEST porridge with blueberries and honey" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(food.day().entries).toHaveLength(1));
    expect(food.day().entries[0]!.text).toBe("TEST porridge with blueberries and honey");
  });

  it("a refused microphone says so in one line, and typing still works", async () => {
    const mic = fakeMic(true);
    render(<FoodPlace day={today} today={today} pollMs={30} dictation={mic.parts} />);
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Dictate what you ate" })));
    await waitFor(() => expect(document.querySelector('[data-nav-part="health-food-mic-note"]')!.textContent)
      .toBe("The browser did not allow the microphone, so dictation is off. You can still type what you ate."));
    fireEvent.change(screen.getByLabelText("What did you eat?"), { target: { value: "TEST an apple" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(food.day().entries).toHaveLength(1));
    expect(mic.sent).toHaveLength(0);
  });
});
