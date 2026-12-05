// The Food place in the BB Health tab: the day's food against the user's goals, the meals grouped by meal, a box to
// type or dictate what they ate, the goals form, and the last 14 days as a chart. The iPhone app's Food tab is
// the model for the structure and the words. Every change goes through NavFit's food log on this Mac, the
// same one the phones use (server-navfit-mac.ts), so both phones see it after their next refresh.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { readSnap, writeSnap } from "./snapshot";
import { useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../server";
import type { FoodDay } from "../server-food";
import { atGoalHigh, macroTones } from "./food-goals";
import { Ring, ensureHealthStyle } from "./health-parts";
import { dayTime } from "./health-view";
import { Segmented } from "./home-kit";
import { display } from "./shared";
import { browserParts, createDictation, type DictationParts, type DictationState } from "./dictation";
import {
  draftFrom, draftGoals, draftHasMistake, draftNote, eatenWords, emptyDraft, goalFields, goalIsBad, goalsChange, groupMeals, kcalText,
  leftWords, mealMoment, mealOrder, mealTitles, nudge, sameGoals, shouldPoll, startGoals, timeNow, type GoalDraft, type MealName,
} from "./navfit-food-view";

const gold = "var(--warning, #b56d38)";
const button = "nav-hl-btn min-h-8 rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const quiet = "rounded-full px-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";
const input = "min-h-9 rounded-[10px] border border-input bg-background px-2.5 text-[14px] text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";
const timeOf = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
type Entry = FoodDay["entries"][number];
type Metric = "kcal" | "protein" | "carbs" | "fat";
const metrics: Array<{ value: Metric; label: string }> = [{ value: "kcal", label: "kcal" }, { value: "protein", label: "Protein" }, { value: "carbs", label: "Carbs" }, { value: "fat", label: "Fat" }];
const macroText = (p: number, c: number, f: number) => `P ${kcalText(p)} · C ${kcalText(c)} · F ${kcalText(f)} g`;
const plainError = (error: unknown, fallback: string) => {
  const message = error instanceof Error ? error.message : "";
  return message && !/rpc|transport|fetch|network/i.test(message) ? message.slice(0, 200) : fallback;
};

/** The ring's face: the share of the kcal goal, full at or over it, and nothing without a goal. */
export function foodFaceOf(food: FoodDay) {
  const ring = food.ring;
  if (ring.state === "none") return { value: null, note: "No goal set", colour: gold };
  if (ring.state === "over") return { value: 100, note: `Over by ${kcalText(ring.over ?? 0)} kcal`, colour: macroTones.over };
  return { value: ring.share ?? 0, note: ring.state === "at" ? "At goal" : leftWords(food.left.kcal, "kcal"), colour: gold };
}

export function FoodPlace({ day, today, onChanged, dictation, pollMs = 4000 }: {
  day: string; today: string;
  /** How often to ask again while a meal is being worked out. */
  pollMs?: number;
  /** Tells the card its own copy of today's food is out of date. */
  onChanged?: () => void;
  /** For tests: the microphone, recorder and transcriber. The page uses the browser's and bb's own. */
  dictation?: DictationParts;
}) {
  ensureHealthStyle();
  const rpc = useRpc<typeof rpcContract>();
  const client = useRef(rpc);
  client.current = rpc;
  // Each day starts from the copy saved on its last visit (src/snapshot.ts); the fresh answer replaces it.
  const [food, setFood] = useState<FoodDay | null>(() => readSnap<FoodDay>(`food_day:${day}`)?.value ?? null);
  const [failed, setFailed] = useState(false);
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const asked = useRef(day);
  asked.current = day;

  const load = useCallback(async () => {
    const want = asked.current;
    try {
      const value = await client.current.call("food_day", { day: want });
      if (value) writeSnap(`food_day:${want}`, value);
      if (asked.current === want) {
        setFood(value);
        setFailed(false);
      }
    } catch {
      if (asked.current === want) setFailed(true);
    }
  }, []);
  useEffect(() => {
    setFood((current) => (current?.day === day ? current : (readSnap<FoodDay>(`food_day:${day}`)?.value ?? null)));
    void load();
  }, [day, load]);
  // While a meal is being worked out, ask again every four seconds (the phone's rule, five minutes at most).
  const polling = food ? shouldPoll(food.entries, Date.now()) : false;
  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => void load(), pollMs);
    return () => window.clearInterval(timer);
  }, [polling, load, pollMs]);
  const changed = useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);

  if (!food) {
    return <p className="px-1 text-[13px] text-muted-foreground" role="status">{failed ? "BB could not load the food log. It will try again when you come back." : "Reading the food log…"}</p>;
  }
  const isToday = day === today;
  const anyReady = food.entries.some((entry) => entry.state === "ready");
  const eaten = anyReady ? food.totals.kcal : 0;
  const face = foodFaceOf(food);
  const left = food.left.kcal;
  const overBy = left !== null && left < 0;

  return (
    <div data-nav-part="health-food-place" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[15px] font-medium leading-tight" style={display}>Food</h3>
        <button type="button" className={button} aria-expanded={goalsOpen} onClick={() => { setGoalsOpen(!goalsOpen); setSaved(null); }}>Goals</button>
      </div>
      {saved ? <p className="px-1 text-[13px] text-muted-foreground" role="status">{saved}</p> : null}
      {goalsOpen ? (
        <GoalsForm settings={food.settings} onCancel={() => setGoalsOpen(false)}
          onSaved={async () => { setGoalsOpen(false); setSaved("Goals saved. They count from today; past days keep the goals they had."); await changed(); }} />
      ) : null}

      <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,180px)_1fr]">
        <div className="mx-auto w-full max-w-[180px]">
          <Ring value={face.value} label="Food" note={face.note} colour={face.colour} />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <div data-nav-part="health-food-kcal">
            <p className="text-lg font-medium leading-tight tabular-nums" style={display}>{eatenWords(eaten, food.kcalGoal)}</p>
            <p className={cn("text-[13px] tabular-nums", overBy ? "font-medium" : "text-muted-foreground")} style={overBy ? { color: macroTones.over } : undefined}>
              {food.kcalGoal === null ? "No kcal goal set. Press Goals to set one." : leftWords(left, "kcal", food.ring.state === "at")}
            </p>
          </div>
          <div className="nav-hl-surface flex flex-col gap-2.5 px-3 py-2.5" style={{ ["--tint" as string]: gold }}>
            <MacroBar name="Protein" tone={macroTones.protein} eaten={food.totals.protein} goal={food.goals.protein} left={food.left.protein} />
            <MacroBar name="Carbs" tone={macroTones.carbs} eaten={food.totals.carbs} goal={food.goals.carbs} left={food.left.carbs} />
            <MacroBar name="Fat" tone={macroTones.fat} eaten={food.totals.fat} goal={food.goals.fat} left={food.left.fat} />
          </div>
          <p data-nav-part="health-food-place-burned" className="px-1 text-xs text-muted-foreground">
            {food.burned === null ? `Burned ${isToday ? "today" : "this day"}: not known yet`
              : `Burned ${isToday ? "today" : "this day"}: ${kcalText(food.burned)} kcal${food.burnedPartial && isToday ? " so far" : ""}`}
          </p>
        </div>
      </div>

      <AddFood day={day} today={today} onAdded={changed} dictation={dictation} />
      <Meals entries={food.entries} onChanged={changed} />
      <FoodChart history={food.history} />
    </div>
  );
}

/** One macro against its goal: "54 of 200 g", a bar, and what is left. Over the goal the bar is full and the part over is drawn in the second tone. */
export function MacroBar({ name, tone, eaten, goal, left }: { name: string; tone: string; eaten: number; goal: number | null; left: number | null }) {
  const share = goal ? Math.min(1, eaten / goal) : 0;
  const over = goal && eaten > goal ? Math.min(0.5, (eaten - goal) / eaten) : 0;
  return (
    <div data-nav-part={`health-food-bar-${name.toLowerCase()}`} className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-[13px]">
        <span className="inline-flex items-center gap-1.5 font-medium"><span aria-hidden className="inline-block size-2 rounded-full" style={{ background: tone }} />{name}</span>
        <span className="tabular-nums">{goal === null ? `${kcalText(eaten)} g` : `${kcalText(eaten)} of ${kcalText(goal)} g`}</span>
      </div>
      {goal !== null ? (
        <div aria-hidden className="relative h-2 overflow-hidden rounded-full" style={{ background: `color-mix(in oklab, ${tone} 16%, transparent)` }}>
          <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${share > 0 ? Math.max(share * 100, 3) : 0}%`, background: tone }} />
          {over > 0 ? <span className="absolute inset-y-0 right-0 rounded-full" style={{ width: `${Math.max(over * 100, 3)}%`, background: macroTones.over }} /> : null}
        </div>
      ) : null}
      <span className={cn("text-xs tabular-nums", left !== null && left < 0 ? "font-medium" : "text-muted-foreground")} style={left !== null && left < 0 ? { color: macroTones.over } : undefined}>
        {goal === null ? "No goal" : leftWords(left, "g")}
      </span>
    </div>
  );
}

// MARK: - Adding a meal

function AddFood({ day, today, onAdded, dictation }: { day: string; today: string; onAdded: () => Promise<void>; dictation?: DictationParts }) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [text, setText] = useState("");
  const [meal, setMeal] = useState<"auto" | MealName>("auto");
  // The time follows the clock until the user changes it: null is "now", read again at Add and every half minute on screen.
  const [chosenTime, setChosenTime] = useState<string | null>(null);
  const [clock, setClock] = useState(() => timeNow());
  useEffect(() => {
    if (chosenTime !== null) return;
    setClock(timeNow());
    const timer = window.setInterval(() => setClock(timeNow()), 30_000);
    return () => window.clearInterval(timer);
  }, [chosenTime]);
  const time = chosenTime ?? clock;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [voice, setVoice] = useState<DictationState>({ phase: "idle", message: null, error: false });
  const words = useRef<HTMLTextAreaElement>(null);
  const control = useRef<ReturnType<typeof createDictation> | null>(null);
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  if (!control.current) {
    const parts = dictation ?? browserParts(async (audio) =>
      (await sdkRef.current.system.transcribeVoice({ file: audio, prompt: "What someone ate, for a food log." })).text);
    control.current = createDictation(parts, setVoice, (heard) => {
      setText((current) => (current.trim() ? `${current.trimEnd()} ${heard}` : heard));
      window.setTimeout(() => words.current?.focus(), 0);
    });
  }
  useEffect(() => () => control.current?.close(), []);

  const listening = voice.phase === "recording" || voice.phase === "starting";
  const working = voice.phase === "transcribing";
  const add = async () => {
    const said = text.trim();
    if (!said || busy || listening || working) return;
    setBusy(true);
    setProblem(null);
    try {
      await rpc.call("food_add", { text: said, ...(meal === "auto" ? {} : { meal }), at: mealMoment(day, chosenTime ?? timeNow()) });
      setText("");
      setChosenTime(null);
      await onAdded();
    } catch (error) {
      setProblem(plainError(error, "BB could not log that meal. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-nav-part="health-food-add" className="nav-hl-surface flex flex-col gap-2 px-3 py-3" style={{ ["--tint" as string]: gold }}>
      <label htmlFor="navfit-food-words" className="text-[13px] font-medium" style={display}>What did you eat?</label>
      <div className="flex items-start gap-2">
        <textarea id="navfit-food-words" ref={words} rows={2} value={text} maxLength={1000} disabled={busy}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void add(); }}
          placeholder="For example: two boiled eggs and a slice of buttered toast"
          className={cn(input, "min-w-0 flex-1 resize-y py-2 leading-snug")} />
        <button type="button" data-nav-part="health-food-mic" disabled={busy || working}
          aria-pressed={listening} aria-label={listening ? "Stop recording" : "Dictate what you ate"}
          onClick={() => (listening ? control.current?.stop() : control.current?.start())}
          className={cn("nav-hl-btn grid size-10 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", listening ? "nav-hl-on" : null)}
          style={listening ? { ["--tint" as string]: macroTones.over, color: macroTones.over } : undefined}>
          {listening ? (
            <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="currentColor"><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg>
          ) : (
            <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" /><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" /></svg>
          )}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">Meal
          <select value={meal} onChange={(event) => setMeal(event.target.value as "auto" | MealName)} className={cn(input, "min-h-8 text-[13px]")}>
            <option value="auto">Automatic</option>
            {mealOrder.map((name) => <option key={name} value={name}>{mealTitles[name]}</option>)}
          </select>
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">Time
          <input type="time" value={time} onChange={(event) => setChosenTime(event.target.value || null)} className={cn(input, "min-h-8 text-[13px] tabular-nums")} />
        </label>
        {day === today ? null : <span className="text-xs text-muted-foreground">on {dayFormatter.format(dayTime(day))}</span>}
        <button type="button" disabled={!text.trim() || busy || listening || working} onClick={() => void add()}
          className="nav-hl-btn ml-auto inline-flex min-h-8 items-center rounded-full !bg-primary px-4 text-[13px] font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
          {busy ? "Adding…" : "Add"}
        </button>
      </div>
      {voice.phase === "starting" ? <p className="text-xs text-muted-foreground" role="status">Asking for the microphone…</p> : null}
      {voice.phase === "recording" ? <p className="text-xs" role="status" style={{ color: macroTones.over }}>Recording. Press the button again to stop (one minute at most).</p> : null}
      {voice.phase === "transcribing" ? <p className="text-xs text-muted-foreground" role="status">Writing out what you said…</p> : null}
      {voice.phase === "idle" && voice.message ? (
        <p data-nav-part="health-food-mic-note" className={cn("text-xs", voice.error ? "font-medium text-destructive-text" : "text-muted-foreground")} role={voice.error ? "alert" : "status"}>{voice.message}</p>
      ) : null}
      {problem ? <p className="text-xs font-medium text-destructive-text" role="alert">{problem}</p> : null}
    </div>
  );
}

// MARK: - The meals of the day

function Meals({ entries, onChanged }: { entries: Entry[]; onChanged: () => Promise<void> }) {
  const groups = useMemo(() => groupMeals(entries), [entries]);
  if (!groups.length) return <p className="px-1 text-[13px] text-muted-foreground">Nothing logged on this day.</p>;
  return (
    <div data-nav-part="health-food-meals" className="flex flex-col gap-3">
      {groups.map((group) => (
        <section key={group.meal} data-nav-part="health-food-meal" aria-label={group.title} className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-1">
            <h4 className="text-[15px] font-semibold leading-tight" style={display}>{group.title}</h4>
            {group.ready ? (
              <span className="text-right text-[13px] tabular-nums">
                <span className="font-medium">{kcalText(group.totals.kcal)} kcal</span>
                <span className="ml-2 text-xs text-muted-foreground">{macroText(group.totals.protein, group.totals.carbs, group.totals.fat)}</span>
              </span>
            ) : null}
          </div>
          {group.entries.map((entry) => <MealEntry key={entry.id} entry={entry} onChanged={onChanged} />)}
        </section>
      ))}
    </div>
  );
}

function MealEntry({ entry, onChanged }: { entry: Entry; onChanged: () => Promise<void> }) {
  const rpc = useRpc<typeof rpcContract>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await rpc.call("food_delete", { id: entry.id });
      await onChanged();
    } catch (error) {
      setProblem(plainError(error, "BB could not delete that meal. Try again."));
      setBusy(false);
    }
  };
  // Try again: the same words, meal and time go in as a new meal, then the failed one goes.
  const retry = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const at = new Date(entry.time);
      const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
      await rpc.call("food_add", { text: entry.text, meal: entry.meal, at: mealMoment(day, timeNow(at)) });
      await rpc.call("food_delete", { id: entry.id }).catch(() => undefined);
      await onChanged();
    } catch (error) {
      setProblem(plainError(error, "BB could not try that again."));
      setBusy(false);
    }
  };
  return (
    <div data-nav-part="health-food-entry" data-state={entry.state} className="nav-hl-surface flex flex-col gap-1 px-3 py-2.5" style={{ ["--tint" as string]: gold }}>
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-[13px] leading-snug">{entry.text || "Photo"}</p>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{timeOf.format(new Date(entry.time))}</span>
      </div>
      {entry.state === "working" ? <p className="text-xs text-muted-foreground" role="status">Working it out…</p> : null}
      {entry.state === "failed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs font-medium text-destructive-text" role="alert">{entry.reason ?? "The estimate failed."}</p>
          {entry.text ? <button type="button" className={button} disabled={busy} onClick={() => void retry()}>Try again</button> : null}
        </div>
      ) : null}
      {entry.state === "ready" ? (
        <>
          <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            {entry.items.map((item, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-3">
                <span><span className="text-foreground">{item.name}</span> {kcalText(item.grams)} g</span>
                <span className="tabular-nums">{kcalText(item.kcal)} kcal · {macroText(item.protein, item.carbs, item.fat)}</span>
              </li>
            ))}
          </ul>
          <p className="text-[13px] tabular-nums"><span className="font-medium">{kcalText(entry.totals.kcal)} kcal</span>
            <span className="ml-2 text-xs text-muted-foreground">{macroText(entry.totals.protein, entry.totals.carbs, entry.totals.fat)}</span></p>
          {entry.note ? <p className="text-xs text-muted-foreground">{entry.note}</p> : null}
        </>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {confirm ? (
          <>
            <span className="mr-auto text-xs text-muted-foreground">Delete this meal from the log?</span>
            <button type="button" className={quiet} disabled={busy} onClick={() => setConfirm(false)}>Keep</button>
            <button type="button" className={cn(button, "text-destructive-text")} disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</button>
          </>
        ) : <button type="button" className={quiet} aria-label={`Delete ${entry.text || "this meal"}`} onClick={() => setConfirm(true)}>Delete</button>}
      </div>
      {problem ? <p className="text-xs font-medium text-destructive-text" role="alert">{problem}</p> : null}
    </div>
  );
}

// MARK: - The goals form

const settingsGoals = (settings: FoodDay["settings"]) => ({
  kcal: settings.kcalGoal ?? null, protein: settings.proteinGoal ?? null, carbs: settings.carbsGoal ?? null, fat: settings.fatGoal ?? null,
});
const fieldTones: Record<keyof GoalDraft, string> = { kcal: gold, protein: macroTones.protein, carbs: macroTones.carbs, fat: macroTones.fat };

/** The phone's goals screen: four optional fields, the line when macros and kcal disagree, a start, Save and Clear. Nothing is saved until Save. */
export function GoalsForm({ settings, onSaved, onCancel }: { settings: FoodDay["settings"]; onSaved: () => void | Promise<void>; onCancel: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const stored = useMemo(() => settingsGoals(settings), [settings]);
  const [draft, setDraft] = useState<GoalDraft>(() => draftFrom(stored));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mistake = draftHasMistake(draft);
  const changed = !sameGoals(draftGoals(draft), stored);
  const note = draftNote(draft);
  const empty = goalFields.every((field) => !draft[field.key].trim());
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await rpc.call("food_goals", goalsChange(draft));
      await onSaved();
    } catch (error) {
      setProblem(plainError(error, "Not saved. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-nav-part="health-food-goals" role="group" aria-label="Food goals" className="nav-hl-surface flex flex-col gap-3 px-3 py-3" style={{ ["--tint" as string]: gold }}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[15px] font-semibold" style={display}>Food goals</h4>
        <button type="button" className={quiet} onClick={onCancel}>Cancel</button>
      </div>
      <p className="text-xs text-muted-foreground">Each day</p>
      <div className="flex flex-col divide-y divide-border">
        {goalFields.map((field) => {
          const bad = goalIsBad(draft[field.key], field.max);
          return (
            <div key={field.key} className="flex items-center gap-2 py-1.5">
              <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: fieldTones[field.key] }} />
              <label htmlFor={`navfit-goal-${field.key}`} className="min-w-0 flex-1 text-[13px]">{field.title}</label>
              <input id={`navfit-goal-${field.key}`} inputMode="decimal" placeholder="None" value={draft[field.key]} aria-invalid={bad || undefined}
                onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
                className={cn(input, "w-20 text-right tabular-nums", bad ? "border-destructive" : null)} />
              <span className="w-8 text-xs text-muted-foreground">{field.unit}</span>
              <span className="inline-flex overflow-hidden rounded-full border border-border">
                <button type="button" aria-label={`${field.title} down ${field.step}`} className="grid size-8 place-items-center text-base outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setDraft({ ...draft, [field.key]: nudge(draft[field.key], -field.step) })}>−</button>
                <button type="button" aria-label={`${field.title} up ${field.step}`} className="grid size-8 place-items-center border-l border-border text-base outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setDraft({ ...draft, [field.key]: nudge(draft[field.key], field.step) })}>+</button>
              </span>
            </div>
          );
        })}
      </div>
      {note ? <p data-nav-part="health-food-goals-note" className="text-xs text-muted-foreground">{note}</p> : null}
      {mistake ? <p className="text-xs font-medium" style={{ color: macroTones.over }} role="alert">Type numbers above 0, or leave a goal empty.</p> : null}
      <div className="flex flex-col gap-1">
        <button type="button" className={cn(button, "self-start")} onClick={() => setDraft({ ...draft, ...startGoals })}>Use these as a start</button>
        <p className="text-xs text-muted-foreground">200 g protein, 300 g carbs and 70 g fat, about 2,630 kcal. Change any figure before you save.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!changed || mistake || busy} onClick={() => void save()}
          className="nav-hl-btn inline-flex min-h-8 items-center rounded-full !bg-primary px-4 text-[13px] font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
          {busy ? "Saving…" : "Save goals"}
        </button>
        {empty ? null : <button type="button" className={cn(button, "text-destructive-text")} onClick={() => setDraft(emptyDraft)}>Clear all goals</button>}
      </div>
      <p className="text-xs text-muted-foreground">New goals count from today. Past days keep the goals they had. Both phones see them after their next refresh.</p>
      {problem ? <p className="text-xs font-medium text-destructive-text" role="alert">{problem}</p> : null}
    </div>
  );
}

// MARK: - The 14 days

const toneOf: Record<Metric, string> = { kcal: gold, protein: macroTones.protein, carbs: macroTones.carbs, fat: macroTones.fat };

/** The 14 days that end on the chosen day: a bar for each day eaten, the goal as a dashed mark over each day, and a readout under the pointer. */
export function FoodChart({ history }: { history: FoodDay["history"] }) {
  const [metric, setMetric] = useState<Metric>("kcal");
  const [active, setActive] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const W = 600;
  const H = 150;
  const unit = metric === "kcal" ? "kcal" : "g";
  const rows = history.map((row) => {
    const value = metric === "kcal" ? row.eaten : row[metric];
    const goal = metric === "kcal" ? row.goal : metric === "protein" ? row.pg : metric === "carbs" ? row.cg : row.fg;
    return { d: row.d, value: value ?? null, goal: goal ?? null };
  });
  const top = Math.max(1, ...rows.flatMap((row) => [row.value ?? 0, row.goal ?? 0])) * 1.12;
  const slot = W / Math.max(1, rows.length);
  const y = (v: number) => H - 6 - (v / top) * (H - 14);
  const over = (row: { value: number | null; goal: number | null }) => row.value !== null && row.goal !== null && row.value > row.goal * (metric === "kcal" ? atGoalHigh : 1);
  const tone = toneOf[metric];
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box?.width || !rows.length) return;
    setActive(Math.max(0, Math.min(rows.length - 1, Math.floor(((event.clientX - box.left) / box.width) * rows.length))));
  };
  const shown = active === null ? null : rows[active] ?? null;
  const name = metrics.find((m) => m.value === metric)!.label;
  const readout = shown
    ? `${dayFormatter.format(dayTime(shown.d))} · ${shown.value === null ? "nothing logged" : `${kcalText(shown.value)} ${unit}`}${shown.goal === null ? "" : `, goal ${kcalText(shown.goal)} ${unit}`}`
    : `${rows.filter((row) => row.value !== null).length} of ${rows.length} days logged`;
  const first = rows[0]?.d;
  const last = rows.at(-1)?.d;
  return (
    <div data-nav-part="health-food-chart" className="nav-hl-surface px-3 pb-2.5 pt-3" style={{ ["--tint" as string]: tone }}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[15px] font-medium leading-tight" style={display}>14 days</h4>
        <Segmented size="sm" label="Food chart measure" options={metrics} value={metric} onChange={(value) => { setMetric(value); setActive(null); }} />
      </div>
      <p className="mb-1 flex items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: tone }} />Eaten</span>
        <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block w-3 border-t border-dashed border-muted-foreground" />Goal</span>
        <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: macroTones.over }} />Over goal</span>
      </p>
      <svg ref={svg} role="img" aria-label={`${name} eaten each day for 14 days`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full touch-pan-y" style={{ height: H }}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)}>
        <line x1="0" x2={W} y1={H - 5.5} y2={H - 5.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        {rows.map((row, i) => {
          const x = i * slot + slot * 0.18;
          const w = slot * 0.64;
          return (
            <g key={row.d}>
              {i === active ? <rect x={i * slot} y="0" width={slot} height={H - 6} fill="var(--muted-foreground)" opacity="0.08" /> : null}
              {row.value !== null && row.value > 0 ? (
                <rect data-nav-part="health-food-chart-bar" x={x} y={y(row.value)} width={w} height={Math.max(1, H - 6 - y(row.value))} rx="3"
                  fill={over(row) ? macroTones.over : tone} opacity={active === null || active === i ? 1 : 0.55} />
              ) : null}
              {row.goal !== null ? <line x1={i * slot + 2} x2={(i + 1) * slot - 2} y1={y(row.goal)} y2={y(row.goal)} stroke="var(--foreground)" strokeOpacity="0.7" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" /> : null}
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{first ? dayFormatter.format(dayTime(first)) : ""}</span>
        <span data-nav-part="health-food-chart-readout" className={cn("tabular-nums", shown ? "font-medium text-foreground" : null)}>{readout}</span>
        <span>{last ? dayFormatter.format(dayTime(last)) : ""}</span>
      </div>
    </div>
  );
}
