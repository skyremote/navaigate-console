// The Watch whole night and the heart-rate bands in the upload (contract /tmp/navfit-both/CONTRACT_v1.md,
// 1 Dec 2026): an old upload is still accepted, the new fields are stored, the merge keeps them key by key,
// and an odd value is read as missing instead of refusing the phone's one-time 120-day re-send.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHealthIngest, mergeHealthDays } from "../server-health-ingest";
import { createAppleHealth } from "../server-apple-health";
import { appleHealthImport, hrBandKeys, type AppleHealthDay } from "../health-data";

const old = (day: string, watchSteps: number | null = 1000): AppleHealthDay => ({
  day, watchSteps, watchSleepSeconds: 15_576, watchHrv: 48.6, watchRestingHeartRate: 67, vo2Max: null,
  heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: 40, workoutCount: 2,
});
/** All 13 night keys with explicit nulls where the Watch gave nothing, as the phone sends them. */
const night = {
  watchNightStart: "2026-11-30T19:14:00+01:00", watchNightEnd: "2026-12-01T03:49:00+01:00",
  watchAsleepSeconds: 26_100, watchDeepSeconds: 2_400, watchRemSeconds: 4_800, watchCoreSeconds: 18_900, watchAwakeSeconds: 2_700,
  watchNightHrv: 41.2, watchSleepingHeartRate: 64.5, watchLowestHeartRate: 55, watchBreathing: 15.4,
  watchWristTemperature: 35.62, watchOxygen: null,
};
const bands = { ...Object.fromEntries(hrBandKeys.map((key) => [key, 0])), hrBand80: 312.5, hrBand90: 140.2, hrBand130: 12, hrCoveredMinutes: 980.4 };

let dir: string;
let store: ReturnType<typeof createAppleHealth>;
let ingest: ReturnType<typeof createHealthIngest>;
let token: string;
const post = (body: unknown) => ingest.handle(new Request("https://bb.example/health/ingest", {
  method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: JSON.stringify(body),
}));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-night-"));
  const tokenFile = path.join(dir, "secret", "health-ingest.token");
  store = createAppleHealth(path.join(dir, "store"));
  ingest = createHealthIngest({ tokenFile, snapshot: store.snapshot, save: store.save });
  token = fs.readFileSync(tokenFile, "utf8").trim();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the Watch whole night and heart-rate bands in the upload", () => {
  it("names 12 band keys from hrBand80 to hrBand190", () => {
    expect(hrBandKeys).toEqual(["hrBand80", "hrBand90", "hrBand100", "hrBand110", "hrBand120", "hrBand130", "hrBand140", "hrBand150", "hrBand160", "hrBand170", "hrBand180", "hrBand190"]);
  });

  it("still accepts an old upload without any of the new fields, and stores it as before", async () => {
    const res = await post({ days: [old("2026-11-30")] });
    expect(res.status).toBe(200);
    expect(store.snapshot()!.days).toEqual([old("2026-11-30")]);
  });

  it("stores every new field of a new upload", async () => {
    const res = await post({ days: [{ ...old("2026-12-01"), ...night, ...bands }] });
    expect(res.status).toBe(200);
    const saved = store.snapshot()!.days[0]!;
    for (const [key, value] of Object.entries({ ...night, ...bands })) expect(saved[key as keyof AppleHealthDay], key).toEqual(value);
    // The file holds them too, so a restart reads the same.
    const file = JSON.parse(fs.readFileSync(path.join(dir, "store", "apple-health-summaries.json"), "utf8")) as { days: Array<Record<string, unknown>> };
    expect(file.days[0]!.watchNightEnd).toBe("2026-12-01T03:49:00+01:00");
    expect(file.days[0]!.hrCoveredMinutes).toBe(980.4);
  });

  it("keeps the new fields key by key: an upload without them, or with nulls, never wipes them", async () => {
    await post({ days: [{ ...old("2026-12-01"), ...night, ...bands }] });
    // An older phone (no new fields) and a phone still catching up (explicit nulls) both upload the same day.
    await post({ days: [old("2026-12-01", 2000)] });
    await post({ days: [{ ...old("2026-12-01", 3000), ...Object.fromEntries(Object.keys(night).map((k) => [k, null])), ...Object.fromEntries(Object.keys(bands).map((k) => [k, null])) }] });
    const saved = store.snapshot()!.days[0]!;
    expect(saved.watchSteps).toBe(3000);
    expect(saved.watchAsleepSeconds).toBe(26_100);
    expect(saved.watchNightStart).toBe("2026-11-30T19:14:00+01:00");
    expect(saved.hrBand80).toBe(312.5);
    expect(saved.hrCoveredMinutes).toBe(980.4);
    // A later night value replaces the earlier one.
    await post({ days: [{ ...old("2026-12-01"), watchAsleepSeconds: 27_000, hrBand90: 150 }] });
    expect(store.snapshot()!.days[0]!.watchAsleepSeconds).toBe(27_000);
    expect(store.snapshot()!.days[0]!.hrBand90).toBe(150);
    expect(store.snapshot()!.days[0]!.hrBand80).toBe(312.5);
  });

  it("reads an odd new value as missing instead of refusing the upload", () => {
    const parsed = appleHealthImport.safeParse({ days: [{ ...old("2026-12-01"), watchNightStart: "last night", watchAsleepSeconds: -5, watchOxygen: 140, hrBand80: "lots" }] });
    expect(parsed.success).toBe(true);
    const day = parsed.data!.days[0]!;
    expect([day.watchNightStart, day.watchAsleepSeconds, day.watchOxygen, day.hrBand80]).toEqual([null, null, null, null]);
    // The old fields keep their strict rules.
    expect(appleHealthImport.safeParse({ days: [{ ...old("2026-12-01"), watchSteps: -5 }] }).success).toBe(false);
  });

  it("merges stored and new rows with mergeHealthDays as before", () => {
    const merged = mergeHealthDays([{ ...old("2026-11-30"), ...night }], [{ ...old("2026-11-30"), watchNightHrv: 45 } as AppleHealthDay]);
    expect(merged[0]!.watchNightHrv).toBe(45);
    expect(merged[0]!.watchSleepingHeartRate).toBe(64.5);
  });
});
