import { Unzip, UnzipInflate } from "fflate";
import { SaxesParser } from "saxes";
import { healthDayMs, healthHistoryDays, localDateKey, type AppleHealthDay } from "../health-data";

type Interval = { from: number; to: number; amount: number };
type Workout = Interval & { type: string; priority: number };
type Quantity = Exclude<keyof AppleHealthDay, "day" | "watchSteps" | "watchSleepSeconds" | "workoutMinutes" | "workoutCount">;
type QuantitySample = { at: number; value: number };
type DayBuilder = {
  steps: Map<string, Interval[]>;
  sleep: Interval[];
  quantities: Partial<Record<Quantity, QuantitySample>>;
  workouts: Workout[];
};

const quantity: Partial<Record<string, Quantity>> = {
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: "watchHrv",
  HKQuantityTypeIdentifierRestingHeartRate: "watchRestingHeartRate",
  HKQuantityTypeIdentifierVO2Max: "vo2Max",
  HKQuantityTypeIdentifierHeartRateRecoveryOneMinute: "heartRateRecovery",
  HKQuantityTypeIdentifierBodyMass: "weightKg",
  HKQuantityTypeIdentifierBodyFatPercentage: "bodyFatPercent",
  HKQuantityTypeIdentifierLeanBodyMass: "leanMassKg",
};
const kg = (n: number, unit: string) => unit === "lb" ? n * 0.45359237 : unit === "g" ? n / 1000 : unit === "kg" ? n : null;
const isWatch = (source: string, device: string) => /apple\s*watch|hardware:\s*watch\d/i.test(source + " " + device);
const time = (raw?: string) => Date.parse((raw ?? "").replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, "$1T$2$3:$4"));
const zipLimit = 2_000_000_000;
// export.xml grows with every year of readings: one real export was 3.13 GB in November 2026.
// The parser streams and keeps one year of samples, so size costs time (about 15 seconds a gigabyte), not memory.
export const appleHealthExpandedLimit = 40_000_000_000;
export type AppleHealthReadOptions = { expandedLimit?: number; onProgress?: (fraction: number) => void };
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

function intervalTotal(samples: Interval[], counts: boolean) {
  let sum = 0;
  let until = -Infinity;
  // Use earlier, broader samples first where samples from one source overlap.
  for (const sample of samples.sort((a, b) => a.from - b.from || b.to - a.to || b.amount - a.amount)) {
    const duration = sample.to - sample.from;
    if (sample.to <= until || duration <= 0) continue;
    const span = sample.to - Math.max(sample.from, until);
    sum += counts ? sample.amount * span / duration : span / 1000;
    until = sample.to;
  }
  return sum;
}

function uniqueWorkouts(workouts: Workout[]) {
  const kept: Workout[] = [];
  for (const workout of workouts.sort((a, b) => b.priority - a.priority || a.from - b.from)) {
    const overlaps = kept.some((item) => {
      const overlap = Math.min(workout.to, item.to) - Math.max(workout.from, item.from);
      return item.type === workout.type && overlap >= 0.8 * Math.max(workout.to - workout.from, item.to - item.from);
    });
    if (!overlaps) kept.push(workout);
  }
  return kept;
}

export async function readAppleHealth(file: File, now = Date.now(), options: AppleHealthReadOptions = {}): Promise<AppleHealthDay[]> {
  const zip = /\.zip$/i.test(file.name);
  const expandedLimit = options.expandedLimit ?? appleHealthExpandedLimit;
  if (file.size > (zip ? zipLimit : expandedLimit)) throw new Error("This export is larger than BB can import.");
  const today = localDateKey(now);
  const start = new Date(Date.parse(today + "T00:00:00Z") - (healthHistoryDays - 1) * healthDayMs).toISOString().slice(0, 10);
  const decoder = new TextDecoder();
  const parser = new SaxesParser();
  const days = new Map<string, DayBuilder>();
  let root = false;
  let failure: Error | null = null;
  let bytes = 0;
  let extracted = false;
  let complete = false;
  const getDay = (day: string) => {
    const known = days.get(day);
    if (known) return known;
    const added: DayBuilder = { steps: new Map(), sleep: [], quantities: {}, workouts: [] };
    days.set(day, added);
    return added;
  };

  parser.on("error", () => { failure = new Error("This is not a readable Apple Health export."); });
  parser.on("opentag", ({ name, attributes: a }) => {
    if (name === "HealthData") root = true;
    if (!root || (name !== "Record" && name !== "Workout")) return;
    const source = a.sourceName ?? "";
    if (/\boura\b/i.test(source)) return; // BB already has the direct Oura feed.
    const watch = isWatch(source, a.device ?? "");
    const type = a.type ?? "";
    const key = Object.hasOwn(quantity, type) ? quantity[type] : undefined;
    const steps = a.type === "HKQuantityTypeIdentifierStepCount";
    const sleep = a.type === "HKCategoryTypeIdentifierSleepAnalysis" && /^HKCategoryValueSleepAnalysisAsleep/.test(a.value ?? "");
    if (!key && !steps && !sleep && name !== "Workout") return;
    if (!watch && (steps || sleep || key === "watchHrv" || key === "watchRestingHeartRate")) return;
    const day = ((sleep ? a.endDate : a.startDate) ?? "").slice(0, 10);
    if (!isoDate.test(day) || day < start || day > today) return;
    const from = time(a.startDate);
    const to = time(a.endDate);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;

    if (name === "Workout" && to > from) {
      getDay(day).workouts.push({ from, to, amount: 0, type: a.workoutActivityType ?? "", priority: watch ? 2 : /\bbevel\b/i.test(source) ? 1 : 0 });
    } else if (sleep && to > from) {
      getDay(day).sleep.push({ from, to, amount: 0 });
    } else if (a.value !== undefined && a.value !== "") {
      const value = Number(a.value);
      if (!Number.isFinite(value) || value < 0) return;
      if (steps && to > from) {
        const sources = getDay(day).steps;
        const device = /hardware:\s*([^,>]+)/i.exec(a.device ?? "")?.[1] ?? source;
        const list = sources.get(device) ?? [];
        list.push({ from, to, amount: value });
        sources.set(device, list);
      } else if (key) {
        // Apple writes body fat as a fraction (0.158 for 15.8 %).
        const normalised = key === "weightKg" || key === "leanMassKg" ? kg(value, a.unit ?? "")
          : key === "bodyFatPercent" && value <= 1 ? value * 100 : value;
        if (normalised === null) return;
        const data = getDay(day).quantities;
        if (!data[key] || from >= data[key]!.at) data[key] = { at: from, value: normalised };
      }
    }
  });

  function consume(data: Uint8Array, final: boolean) {
    bytes += data.length;
    if (bytes > expandedLimit) throw new Error("This export expands beyond BB’s import limit.");
    parser.write(decoder.decode(data, { stream: !final }));
    if (failure) throw failure;
    if (final) {
      parser.close();
      if (failure) throw failure;
      complete = true;
    }
  }

  // fflate catches whatever the data handler throws and calls it again with that error,
  // so keep the first refusal: it is the reason the reader should see.
  let refusal: unknown = null;
  const unzip = new Unzip((entry) => {
    if (extracted || !/(^|\/)export\.xml$/i.test(entry.name)) return;
    extracted = true;
    entry.ondata = (error, chunk, last) => {
      if (error) throw refusal ?? new Error("The Apple Health ZIP could not be opened.");
      try {
        consume(chunk, last);
      } catch (thrown) {
        refusal = thrown;
        throw thrown;
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const reader = file.stream().getReader();
  try {
    let batch = 0;
    let read = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length;
      if (zip) {
        for (let offset = 0; offset < value.length; offset += 16_384) unzip.push(value.subarray(offset, offset + 16_384));
      } else consume(value, false);
      batch += value.length;
      if (batch >= 2_000_000) {
        batch = 0;
        options.onProgress?.(file.size ? Math.min(1, read / file.size) : 0);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    if (zip) unzip.push(new Uint8Array(), true);
    else consume(new Uint8Array(), true);
    options.onProgress?.(1);
  } finally {
    await reader.cancel();
  }

  if (!root || !complete) throw new Error("Choose the ZIP or export.xml created by Apple Health.");
  if (!days.size) throw new Error("No supported Apple Health readings were found in the last year.");
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, data]) => {
    const steps = [...data.steps.values()].map((entries) => intervalTotal(entries, true));
    const workouts = uniqueWorkouts(data.workouts);
    const value = (key: Quantity) => data.quantities[key]?.value ?? null;
    return {
      day, watchSteps: steps.length ? Math.round(Math.max(...steps)) : null,
      watchSleepSeconds: data.sleep.length ? Math.round(intervalTotal(data.sleep, false)) : null,
      watchHrv: value("watchHrv"), watchRestingHeartRate: value("watchRestingHeartRate"),
      vo2Max: value("vo2Max"), heartRateRecovery: value("heartRateRecovery"),
      weightKg: value("weightKg"), bodyFatPercent: value("bodyFatPercent"), leanMassKg: value("leanMassKg"),
      workoutMinutes: workouts.length ? Math.round(workouts.reduce((sum, w) => sum + (w.to - w.from) / 60_000, 0)) : null,
      workoutCount: workouts.length || null,
    };
  });
}
