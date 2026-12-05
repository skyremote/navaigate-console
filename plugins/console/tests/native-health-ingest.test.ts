import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHealthIngest, ensureHealthIngestToken, healthIngestLimit } from "../server-health-ingest";
import { createAppleHealth } from "../server-apple-health";
import type { AppleHealthDay } from "../health-data";

const row = (day: string, watchSteps: number | null = 1000): AppleHealthDay => ({
  day, watchSteps, watchSleepSeconds: null, watchHrv: null, watchRestingHeartRate: null, vo2Max: null,
  heartRateRecovery: null, weightKg: null, bodyFatPercent: null, leanMassKg: null, workoutMinutes: null, workoutCount: null,
});
const dayAt = (offset: number) => new Date(Date.UTC(2025, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);

let dir: string;
let tokenFile: string;
let token: string;
let store: ReturnType<typeof createAppleHealth>;
let ingest: ReturnType<typeof createHealthIngest>;

const post = (body: unknown, auth: string | null = "Bearer " + token, type = "application/json") => {
  const headers: Record<string, string> = { "content-type": type };
  if (auth !== null) headers.authorization = auth;
  return ingest.handle(new Request("https://bb.example/api/v1/plugins/navaigate-skin/http/health/ingest", {
    method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body),
  }));
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "health-ingest-"));
  tokenFile = path.join(dir, "secret", "health-ingest.token");
  store = createAppleHealth(path.join(dir, "store"));
  ingest = createHealthIngest({ tokenFile, snapshot: store.snapshot, save: store.save });
  token = fs.readFileSync(tokenFile, "utf8").trim();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("health ingest route", () => {
  it("makes an owner-only 32-byte hex token once and keeps it", () => {
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(tokenFile).mode & 0o777).toBe(0o600);
    ensureHealthIngestToken(tokenFile);
    expect(fs.readFileSync(tokenFile, "utf8").trim()).toBe(token);
  });

  it("refuses a missing, empty or wrong token and saves nothing", async () => {
    for (const auth of [null, "", "Bearer ", "Bearer " + token.slice(0, -1) + "x", token, "Basic " + token]) {
      const res = await post({ days: [row("2026-11-27")] }, auth);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: "Missing or wrong token." });
    }
    expect(store.snapshot()).toBeNull();
  });

  it("refuses everything when the token file is empty", async () => {
    fs.writeFileSync(tokenFile, "");
    const res = await post({ days: [row("2026-11-27")] }, "Bearer ");
    expect(res.status).toBe(503);
  });

  it("refuses a body over 1 MB", async () => {
    const res = await post("x".repeat(healthIngestLimit + 1));
    expect(res.status).toBe(413);
    expect((await res.json()).ok).toBe(false);
  });

  it("refuses non-JSON, bad JSON and the wrong shape", async () => {
    expect((await post({ days: [row("2026-11-27")] }, undefined, "text/plain")).status).toBe(415);
    expect((await post("{not json")).status).toBe(400);
    expect((await post({ days: [] })).status).toBe(400);
    expect((await post({ days: [{ day: "2026-11-27" }] })).status).toBe(400);
    expect((await post({ days: [row("2026-11-28"), row("2026-11-27")] })).status).toBe(400);
    expect((await post({ days: [row("2026-11-27", -5)] })).status).toBe(400);
    expect(store.snapshot()).toBeNull();
  });

  it("keeps the other saved days when a few days are uploaded", async () => {
    store.save(Array.from({ length: 362 }, (_, i) => row(dayAt(i))));
    const res = await post({ days: [row(dayAt(362)), row(dayAt(363)), row(dayAt(364))] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, days: 365, received: 3 });
    const saved = store.snapshot()!.days;
    expect(saved).toHaveLength(365);
    expect(saved[0]!.day).toBe(dayAt(0));
    expect(saved.at(-1)!.day).toBe(dayAt(364));
  });

  it("replaces a day that is uploaded again", async () => {
    await post({ days: [row("2026-11-26", 500), row("2026-11-27", 600)] });
    const res = await post({ days: [row("2026-11-27", 9000)] });
    expect(await res.json()).toEqual({ ok: true, days: 2, received: 1 });
    expect(store.snapshot()!.days.map((d) => [d.day, d.watchSteps])).toEqual([["2026-11-26", 500], ["2026-11-27", 9000]]);
  });

  it("a gap in one phone's upload never wipes what the other phone sent", async () => {
    await post({ days: [{ ...row("2026-11-27", 7000), weightKg: 88.1, watchHrv: 45 }] });
    // The second phone knows the steps but its Apple Health has no weight or heart readings for that day yet.
    const res = await post({ days: [{ ...row("2026-11-27", 7300), weightKg: null, watchHrv: null }] });
    expect(res.status).toBe(200);
    const [day] = store.snapshot()!.days;
    expect([day!.watchSteps, day!.weightKg, day!.watchHrv]).toEqual([7300, 88.1, 45]);
  });

  it("keeps a rating when a later upload from the other phone has none, and takes a changed one", async () => {
    // Phone one: the user taps 4 with Travel. Phone two: an older app version, no rating fields at all.
    const rated = { feel: 4, tags: ["travel", "alcohol"], drinks: 2, feelAt: "2026-11-27T07:40:00+01:00", feelAfterScore: false };
    await post({ days: [{ ...row("2026-11-27", 7000), ...rated }] });
    expect((await post({ days: [row("2026-11-27", 7300)] })).status).toBe(200);
    expect((await post({ days: [{ ...row("2026-11-27", 7400), feel: null, tags: null, drinks: null, feelAt: null, feelAfterScore: null }] })).status).toBe(200);
    let [day] = store.snapshot()!.days;
    expect([day!.watchSteps, day!.feel, day!.tags, day!.drinks, day!.feelAt, day!.feelAfterScore]).toEqual([7400, 4, ["travel", "alcohol"], 2, rated.feelAt, false]);
    // Later that day the user changes it on either phone, after seeing the score; switching every tag off sends an empty list.
    await post({ days: [{ ...row("2026-11-27", null), feel: 2, tags: [], feelAt: "2026-11-27T12:05:00+01:00", feelAfterScore: true }] });
    [day] = store.snapshot()!.days;
    expect([day!.watchSteps, day!.feel, day!.tags, day!.drinks, day!.feelAfterScore]).toEqual([7400, 2, [], 2, true]);
  });

  it("refuses a rating outside 1 to 5 and a tag it does not know", async () => {
    expect((await post({ days: [{ ...row("2026-11-27"), feel: 6 }] })).status).toBe(400);
    expect((await post({ days: [{ ...row("2026-11-27"), feel: 2.5 }] })).status).toBe(400);
    expect((await post({ days: [{ ...row("2026-11-27"), tags: ["coffee"] }] })).status).toBe(400);
    expect((await post({ days: [{ ...row("2026-11-27"), drinks: 11 }] })).status).toBe(400);
    expect((await post({ days: [{ ...row("2026-11-27"), feelAt: "this morning" }] })).status).toBe(400);
    expect(store.snapshot()).toBeNull();
  });

  it("keeps only the newest 365 days", async () => {
    store.save(Array.from({ length: 365 }, (_, i) => row(dayAt(i))));
    const res = await post({ days: [row(dayAt(365)), row(dayAt(366))] });
    expect(await res.json()).toEqual({ ok: true, days: 365, received: 2 });
    const saved = store.snapshot()!.days;
    expect(saved).toHaveLength(365);
    expect(saved[0]!.day).toBe(dayAt(2));
    expect(saved.at(-1)!.day).toBe(dayAt(366));
  });
});
