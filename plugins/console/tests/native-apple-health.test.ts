import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { appleHealthExpandedLimit, readAppleHealth } from "../src/apple-health-import";
import { appleHealthImport } from "../health-data";

const day = "2026-11-27";
const now = Date.parse(day + "T12:00:00Z");
const at = (hhmm: string) => day + " " + hhmm + ":00 +0100";
const record = (type: string, sourceName: string, from: string, to: string, value: string, unit = "") =>
  '<Record type="' + type + '" sourceName="' + sourceName + '" startDate="' + at(from) + '" endDate="' + at(to) + '" value="' + value + '" unit="' + unit + '"/>';
const workout = (source: string, from: string, to: string) =>
  '<Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="' + source + '" startDate="' + at(from) + '" endDate="' + at(to) + '"/>';
const sample = '<HealthData locale="en_GB">' + [
  record("HKQuantityTypeIdentifierStepCount", "Apple Watch", "01:00", "01:10", "300"),
  record("HKQuantityTypeIdentifierStepCount", "Apple Watch", "01:05", "01:15", "200"),
  record("HKQuantityTypeIdentifierStepCount", "iPhone", "01:00", "01:15", "550"),
  record("HKQuantityTypeIdentifierStepCount", "Oura", "01:00", "01:15", "2400"),
  record("HKCategoryTypeIdentifierSleepAnalysis", "Apple Watch", "02:00", "03:00", "HKCategoryValueSleepAnalysisAsleepREM"),
  record("HKCategoryTypeIdentifierSleepAnalysis", "Apple Watch", "02:00", "03:30", "HKCategoryValueSleepAnalysisAsleepUnspecified"),
  record("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", "Apple Watch", "07:00", "07:00", "45", "ms"),
  record("HKQuantityTypeIdentifierBodyMass", "Scale", "10:00", "10:00", "200", "lb"),
  record("HKQuantityTypeIdentifierBodyFatPercentage", "Scale", "10:00", "10:00", "0.158", "%"),
  workout("Apple Watch", "08:00", "08:45"),
  workout("Bevel", "08:00", "08:45"),
  workout("Oura", "08:00", "08:45"),
] .join("") + '</HealthData>';

describe("Apple Health browser import", () => {
  it("reads the Apple ZIP and keeps one count for overlapping sources", async () => {
    const zip = zipSync({ "apple_health_export/export.xml": strToU8(sample), "apple_health_export/other.xml": strToU8("ignored") });
    const days = await readAppleHealth(new File([zip.slice().buffer], "export.zip"), now);
    expect(appleHealthImport.safeParse({ days }).success).toBe(true);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day, watchSteps: 400, watchSleepSeconds: 5400, watchHrv: 45, workoutCount: 1, workoutMinutes: 45 });
    expect(days[0]!.weightKg).toBeCloseTo(90.718);
    expect(days[0]!.bodyFatPercent).toBeCloseTo(15.8); // Apple writes 0.158
  });

  it("rejects unrelated XML and never needs the user's raw file on the server", async () => {
    await expect(readAppleHealth(new File(["<OtherData/>"], "export.xml"), now)).rejects.toThrow(/Apple Health/);
  });

  // A real export of 28 November 2026 unpacked to 3,129,246,875 bytes. The old 2 GB ceiling refused it,
  // and the ZIP reader then replaced the reason with "could not be opened".
  it("accepts an export.xml as large as a real multi-year export", () => {
    expect(appleHealthExpandedLimit).toBeGreaterThan(3_129_246_875);
  });

  it("gives the real reason when a ZIP unpacks beyond the limit", async () => {
    const zip = zipSync({ "apple_health_export/export.xml": strToU8(sample) });
    await expect(readAppleHealth(new File([zip.slice().buffer], "export.zip"), now, { expandedLimit: 100 }))
      .rejects.toThrow(/expands beyond/);
  });

  it("reports how far through the file it is, ending at the whole file", async () => {
    const zip = zipSync({ "apple_health_export/export.xml": strToU8(sample) });
    const seen: number[] = [];
    await readAppleHealth(new File([zip.slice().buffer], "export.zip"), now, { onProgress: (fraction) => seen.push(fraction) });
    expect(seen.at(-1)).toBe(1);
    expect(seen.every((fraction, i) => fraction >= 0 && fraction <= 1 && (i === 0 || fraction >= seen[i - 1]!))).toBe(true);
  });
});
