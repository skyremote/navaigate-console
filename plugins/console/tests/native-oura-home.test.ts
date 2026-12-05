import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOura, ouraNight, ouraSnapshotSchema } from "../server-oura";

const callback = "https://bb.example/api/v1/plugins/navaigate-skin/http/oura/callback";
const day = "2026-11-27";
let dir = "";
afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));

function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-oura-test-"));
  fs.writeFileSync(path.join(dir, "oura.env"), "OURA_CLIENT_ID=app\nOURA_CLIENT_SECRET=fake-secret\n");
  fs.writeFileSync(path.join(dir, "oura.redirect"), callback);
}
const token = (id: string, seconds: number) => ({ access_token: "access-" + id, refresh_token: "refresh-" + id, expires_in: seconds });

describe("Oura BB Home", () => {
  it("uses the browser’s calendar date on either side of UTC midnight", async () => {
    setup();
    const clock = Date.parse("2026-11-27T23:30:00Z");
    fs.writeFileSync(path.join(dir, "oura.tokens.json"), JSON.stringify({
      ...token("first", 3600), clientId: "app", expiresAt: clock + 3_600_000,
    }));
    const lookup: typeof fetch = async () => Response.json({ data: [], next_token: null });
    const oura = createOura(dir, lookup, () => clock);
    expect((await oura.snapshot("Europe/Berlin")).days.at(-1)?.day).toBe("2026-11-28");
    expect((await oura.snapshot("UTC")).days.at(-1)?.day).toBe("2026-11-27");
  });

  it("checks Oura again on a pull down, but at most once a minute", async () => {
    setup();
    let clock = Date.parse("2026-11-27T12:00:00Z");
    fs.writeFileSync(path.join(dir, "oura.tokens.json"), JSON.stringify({ ...token("first", 3600), clientId: "app", expiresAt: clock + 3_600_000 }));
    let reads = 0;
    const lookup: typeof fetch = async () => { reads++; return Response.json({ data: [], next_token: null }); };
    const oura = createOura(dir, lookup, () => clock);
    await oura.snapshot("UTC");
    const first = reads;
    expect(first).toBeGreaterThan(0);
    // Within the 15-minute copy: a plain read and an early forced read both use the copy.
    clock += 30_000;
    await oura.snapshot("UTC");
    await oura.snapshot("UTC", { fresh: true });
    expect(reads).toBe(first);
    // A minute on, a forced read asks Oura again; a plain read still does not.
    clock += 31_000;
    await oura.snapshot("UTC");
    expect(reads).toBe(first);
    await oura.snapshot("UTC", { fresh: true });
    expect(reads).toBeGreaterThan(first);
  });

  it("checks state and PKCE, stores rotated credentials privately and shares concurrent refreshes", async () => {
    setup();
    let time = Date.parse(day + "T12:00:00Z");
    let exchanges = 0;
    let reads = 0;
    let challenge = "";
    const request: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/oauth/token") {
        exchanges++;
        const form = new URLSearchParams(String(init?.body));
        if (form.get("grant_type") === "authorization_code") {
          expect(form.get("code")).toBe("test-code");
          expect(form.get("client_secret")).toBe("fake-secret");
          expect(form.get("redirect_uri")).toBe(callback);
          expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(challenge);
          return Response.json(token("first", 120));
        }
        expect(form.get("refresh_token")).toBe("refresh-first");
        return Response.json(token("rotated", 3600));
      }
      reads++;
      expect(url.searchParams.get("start_date")).toBe("2025-11-28");
      expect(url.searchParams.get("end_date")).toBe("2026-11-28");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access-rotated");
      if (url.pathname.endsWith("/daily_activity") && !url.searchParams.has("next_token")) {
        return Response.json({ data: [], next_token: "next" });
      }
      const rows: Record<string, unknown[]> = {
        daily_readiness: [{ day, score: 87, contributors: { previous_night: 80, hrv_balance: 74, body_temperature: null, sleep_regularity: 90 } }],
        // An odd part score is read as no parts, never as a failed page.
        daily_sleep: [{ day: "2026-11-26", score: 70, contributors: { deep_sleep: "high" } }, { day, score: 91, contributors: { deep_sleep: 99, rem_sleep: 64 } }],
        daily_activity: [{ day, score: 72, steps: 6300 }],
        sleep: [
          { day, type: "late_nap", total_sleep_duration: 1200 },
          { day, type: "long_sleep", total_sleep_duration: 26100, average_hrv: 39, lowest_heart_rate: 51,
            bedtime_start: "2026-11-26T23:41:12+01:00", bedtime_end: "2026-11-27T07:12:40+01:00", time_in_bed: 27088, latency: 540,
            deep_sleep_duration: 4200, rem_sleep_duration: 6000, light_sleep_duration: 15900, awake_time: -5, average_breath: 14.625,
            average_heart_rate: 61.5, readiness: { temperature_deviation: -0.15, score: 87 }, sleep_phase_5_min: "44221111223333" },
        ],
      };
      const endpoint = url.pathname.split("/").pop()!;
      if (endpoint === "daily_stress") return new Response(null, { status: 403 });
      return Response.json({ data: rows[endpoint], next_token: null });
    };
    const oura = createOura(dir, request, () => time);
    expect((await oura.snapshot()).status).toBe("connect");
    const auth = new URL(oura.start().url);
    const state = auth.searchParams.get("state");
    challenge = auth.searchParams.get("code_challenge")!;
    expect(auth.searchParams.get("scope")).toBe("daily");
    expect((await oura.callback(callback + "?state=wrong&code=test-code")).status).toBe(400);
    expect(exchanges).toBe(0);
    const returnUrl = callback + "?state=" + state + "&code=test-code";
    const result = await oura.callback(returnUrl);
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe("https://bb.example/plugins/navaigate-skin/home");
    expect((await oura.callback(returnUrl)).status).toBe(400);
    time += 90_000;
    const [first, second] = await Promise.all([oura.snapshot(), oura.snapshot()]);
    expect(ouraSnapshotSchema.safeParse(first).success).toBe(true);
    expect(first).toEqual(second);
    expect(first.days).toHaveLength(365);
    expect(first.days.at(-1)).toEqual({
      day, readiness: 87, sleep: 91, activity: 72, steps: 6300, sleepSeconds: 26100,
      hrv: 39, restingHeartRate: 51, stressSeconds: null,
      readinessParts: { previous_night: 80, hrv_balance: 74, sleep_regularity: 90 },
      sleepParts: { deep_sleep: 99, rem_sleep: 64 },
      // The awake time below zero is left out; the rest of the night is kept.
      night: { bedStart: "2026-11-26T23:41:12+01:00", bedEnd: "2026-11-27T07:12:40+01:00", inBedSeconds: 27088, latencySeconds: 540,
        deepSeconds: 4200, remSeconds: 6000, lightSeconds: 15900, breathing: 14.625,
        averageHeartRate: 61.5, temperatureDeviation: -0.15, phases: "44221111223333" },
    });
    // A day without parts keeps the old shape: no empty fields.
    expect(first.days.at(-2)).toEqual({ day: "2026-11-26", readiness: null, sleep: 70, activity: null, steps: null, sleepSeconds: null, hrv: null, restingHeartRate: null, stressSeconds: null });
    expect(exchanges).toBe(2);
    expect(reads).toBe(6);
    expect(JSON.stringify(first)).not.toContain("access-rotated");
    const saved = path.join(dir, "oura.tokens.json");
    expect(JSON.parse(fs.readFileSync(saved, "utf8")).refresh_token).toBe("refresh-rotated");
    expect(fs.statSync(saved).mode & 0o777).toBe(0o600);
  });

  it("keeps the night's values for recovery v2 and drops a stage string it cannot read", () => {
    const row = { day, type: "long_sleep", average_hrv: 32, average_heart_rate: 65.75, average_breath: 15.875, readiness: { temperature_deviation: 0.2 } };
    expect(ouraNight({ ...row, sleep_phase_5_min: "4422x1" } as never)).toEqual({ averageHeartRate: 65.75, breathing: 15.875, temperatureDeviation: 0.2 });
    expect(ouraNight({ ...row, sleep_phase_5_min: "4422" } as never)?.phases).toBe("4422");
  });
});
