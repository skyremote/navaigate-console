import { z } from "zod";

export const healthHistoryDays = 365;
export const healthDayMs = 86_400_000;

const reading = z.number().finite().nonnegative().nullable();
const soft = z.number().finite().nonnegative().nullish().catch(null);
const softShare = z.number().finite().min(0).max(100).nullish().catch(null);
const softTime = z.iso.datetime({ offset: true }).nullish().catch(null);
/** The heart-rate bands: minutes in [x, x+10) bpm for x = 80, 90, ..., 180, and hrBand190 for 190 bpm or more. */
export const hrBandFloors = [80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190] as const;
export type HrBandKey = `hrBand${typeof hrBandFloors[number]}`;
export const hrBandKeys = hrBandFloors.map((x) => `hrBand${x}` as HrBandKey);
const hrBandShape = Object.fromEntries(hrBandKeys.map((key) => [key, soft])) as Record<HrBandKey, typeof soft>;
export const appleHealthDay = z.object({
  day: z.iso.date(),
  watchSteps: reading,
  watchSleepSeconds: reading,
  watchHrv: reading,
  watchRestingHeartRate: reading,
  vo2Max: reading,
  heartRateRecovery: reading,
  weightKg: reading,
  bodyFatPercent: reading,
  leanMassKg: reading,
  workoutMinutes: reading,
  workoutCount: reading,
  // Energy burned, from the NavFit app. Optional, so an older app version still uploads without them.
  activeEnergyKcal: reading.optional(),
  restingEnergyKcal: reading.optional(),
  // "Compared with a usual morning, how do you feel?", tapped in NavFit: 1 (much worse) to 5 (much
  // better), the tags the user switched on about the night before, the drinks if they counted them, when they
  // rated, and whether the recovery score was already on screen when they did. Optional and nullable,
  // so an older app version still uploads without them.
  feel: z.number().int().min(1).max(5).nullable().optional(),
  tags: z.array(z.enum(["alcohol", "lateMeal", "ill", "travel"])).max(4).nullable().optional(),
  drinks: z.number().int().min(0).max(10).nullable().optional(),
  feelAt: z.iso.datetime({ offset: true }).nullable().optional(),
  feelAfterScore: z.boolean().nullable().optional(),
  // The Watch night that ENDS on this local day, and the day's heart rate in 10 bpm bands (contract
  // /tmp/navfit-both/CONTRACT_v1.md, 1 Dec 2026). Watch samples only. Optional and nullable, so an older
  // app version still uploads without them, and soft: an odd value is read as missing instead of
  // refusing the whole upload, because the phone sends its 120-day history with them only once.
  watchNightStart: softTime, watchNightEnd: softTime,
  watchAsleepSeconds: soft, watchDeepSeconds: soft, watchRemSeconds: soft, watchCoreSeconds: soft, watchAwakeSeconds: soft,
  watchNightHrv: soft, watchSleepingHeartRate: soft, watchLowestHeartRate: soft, watchBreathing: soft,
  watchWristTemperature: soft, watchOxygen: softShare,
  ...hrBandShape,
  hrCoveredMinutes: soft,
});
/**
 * The fields of a day that are not single readings: the tapped rating and what goes with it, and the
 * Watch night's start and end. Left out wherever the readings are listed.
 */
export type HealthDayNote = "feel" | "tags" | "drinks" | "feelAt" | "feelAfterScore" | "watchNightStart" | "watchNightEnd";
const days = z.array(appleHealthDay).min(1).max(healthHistoryDays)
  .refine((rows) => rows.every((row, i) => i === 0 || row.day > rows[i - 1]!.day), "Health dates must be unique and sorted.");
export const appleHealthImport = z.object({ days });
export const appleHealthSnapshot = appleHealthImport.extend({ importedAt: z.iso.datetime() }).nullable();
export type AppleHealthDay = z.infer<typeof appleHealthDay>;
export type AppleHealthSnapshot = z.infer<typeof appleHealthSnapshot>;

export function localDateKey(time: number) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(time);
}
