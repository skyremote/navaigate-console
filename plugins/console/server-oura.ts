import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";

export const ouraCallbackPath = "/oura/callback";
const publicCallbackPath = "/api/v1/plugins/navaigate-skin/http" + ouraCallbackPath;
const api = "https://api.ouraring.com";
const userAgent = "NavAIgate-BB-Oura/1.0";
const dayMs = 86_400_000;
const historyDays = 365;
const updateDays = 7;
const metric = z.number().finite().nonnegative().nullable();

/** Oura's part scores for one day (its "contributors"), 0 to 100, by Oura's own names. Only the parts Oura gave. */
const partScores = z.record(z.string(), z.number().finite().min(0).max(100));
/**
 * The main sleep of one night, from Oura's `sleep` collection. Bedtimes are Oura's local times with
 * their offset ("2026-11-28T23:41:12+01:00"); durations are seconds; breathing is breaths a minute.
 */
const nightRow = z.object({
  bedStart: z.string().max(40), bedEnd: z.string().max(40),
  inBedSeconds: z.number().finite().nonnegative(), latencySeconds: z.number().finite().nonnegative(),
  deepSeconds: z.number().finite().nonnegative(), remSeconds: z.number().finite().nonnegative(),
  lightSeconds: z.number().finite().nonnegative(), awakeSeconds: z.number().finite().nonnegative(),
  breathing: z.number().finite().nonnegative(),
  // For NavFit recovery v2: the full-night average heart rate, the night's temperature deviation in °C
  // (below zero is cooler than usual), and the stages every five minutes (1 deep, 2 light, 3 REM, 4 awake).
  averageHeartRate: z.number().finite().nonnegative(), temperatureDeviation: z.number().finite(),
  phases: z.string().regex(/^[1-4]{1,400}$/),
}).partial();

const dailyRow = z.object({
  day: z.iso.date(),
  sleep: metric,
  readiness: metric,
  activity: metric,
  steps: metric,
  sleepSeconds: metric,
  hrv: metric,
  restingHeartRate: metric,
  stressSeconds: metric,
  // Added later and optional, so a day kept before them still fits; left out when Oura gave none.
  readinessParts: partScores.optional(),
  sleepParts: partScores.optional(),
  night: nightRow.optional(),
});
export const ouraSnapshotSchema = z.object({
  status: z.enum(["setup", "connect", "ready", "unavailable"]),
  checkedAt: z.iso.datetime().nullable(),
  days: z.array(dailyRow).max(historyDays),
  message: z.string().nullable(),
});
export const ouraStartSchema = z.object({ url: z.url() });
type Snapshot = z.infer<typeof ouraSnapshotSchema>;
type Day = z.infer<typeof dailyRow>;
/** The fields of a day that are not single readings: left out wherever the readings are listed. */
export type OuraDetail = "readinessParts" | "sleepParts" | "night";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});
const tokenFile = tokenResponse.extend({ expiresAt: z.number(), clientId: z.string() });
type Tokens = z.infer<typeof tokenFile>;
type Config = { clientId: string; secret: string; redirect: URL };
const nullable = metric.optional();
const score = z.number().min(0).max(100).nullable().optional();
const scoredDay = z.object({ day: z.iso.date(), score });
const activity = scoredDay.extend({ steps: nullable });
// The newer fields never fail a whole page: an odd value is read as missing, so the scores still come through.
const soft = z.number().finite().nonnegative().nullish().catch(null);
const contributors = z.record(z.string(), z.number().finite().min(0).max(100).nullable()).nullish().catch(null);
const partedDay = scoredDay.extend({ contributors, temperature_deviation: z.number().finite().nullish().catch(null) });
const sleep = z.object({
  day: z.iso.date(), type: z.string().optional(), total_sleep_duration: nullable,
  average_hrv: nullable, lowest_heart_rate: nullable,
  bedtime_start: z.string().max(40).nullish().catch(null), bedtime_end: z.string().max(40).nullish().catch(null),
  time_in_bed: soft, latency: soft, deep_sleep_duration: soft, rem_sleep_duration: soft,
  light_sleep_duration: soft, awake_time: soft, average_breath: soft,
  average_heart_rate: soft,
  readiness: z.object({ temperature_deviation: z.number().finite().nullish().catch(null) }).nullish().catch(null),
  sleep_phase_5_min: z.string().max(400).nullish().catch(null),
});
const stress = z.object({ day: z.iso.date(), stress_high: nullable });
class OuraError extends Error {
  constructor(readonly status: number, readonly retryAfterMs = 0) { super("Oura request failed"); }
}

function dateKeys(now: number, count: number, timeZone: string) {
  const local = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(now);
  const today = Date.parse(local + "T00:00:00Z");
  const iso = (shift: number) => new Date(today + shift * dayMs).toISOString().slice(0, 10);
  return { end: iso(1), days: Array.from({ length: count }, (_, i) => iso(i - count + 1)) };
}

/** Oura's contributors without the empty ones; undefined when none is left. */
export function ouraParts(contributors: Record<string, number | null> | null | undefined) {
  const kept = Object.entries(contributors ?? {}).filter((entry): entry is [string, number] => entry[1] !== null);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** The night's bedtimes, stage lengths and breathing from one `sleep` row, leaving out what Oura did not give. */
export function ouraNight(row: z.infer<typeof sleep> | undefined): Day["night"] {
  if (!row) return undefined;
  const night: NonNullable<Day["night"]> = {};
  const clock = (text: string | null | undefined) => (text && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) ? text : undefined);
  const put = <K extends keyof typeof night>(key: K, value: (typeof night)[K] | null | undefined) => { if (value !== null && value !== undefined) night[key] = value; };
  put("bedStart", clock(row.bedtime_start));
  put("bedEnd", clock(row.bedtime_end));
  put("inBedSeconds", row.time_in_bed);
  put("latencySeconds", row.latency);
  put("deepSeconds", row.deep_sleep_duration);
  put("remSeconds", row.rem_sleep_duration);
  put("lightSeconds", row.light_sleep_duration);
  put("awakeSeconds", row.awake_time);
  put("breathing", row.average_breath);
  put("averageHeartRate", row.average_heart_rate);
  put("temperatureDeviation", row.readiness?.temperature_deviation);
  put("phases", row.sleep_phase_5_min && /^[1-4]{1,400}$/.test(row.sleep_phase_5_min) ? row.sleep_phase_5_min : undefined);
  return Object.keys(night).length ? night : undefined;
}

const empty = (status: Snapshot["status"], message: string | null = null): Snapshot =>
  ({ status, message, checkedAt: null, days: [] });

export function createOura(dir = path.join(os.homedir(), ".config", "navaigate"), request = fetch, now = Date.now) {
  const file = path.join(dir, "oura.tokens.json");
  let pending: { config: Config; state: string; verifier: string; expires: number } | null = null;
  let flight: Promise<Snapshot> | null = null;
  let exchange: Promise<void> | null = null;
  let cache: { clientId: string; until: number; anchor: string; historyAt: number | null; snapshot: Snapshot } | null = null;
  /** When Oura was last asked, so a forced check ("fresh") happens at most once a minute. */
  let lastAsked = 0;

  function config(): Config | null {
    try {
      const values = parseEnv(fs.readFileSync(path.join(dir, "oura.env"), "utf8"));
      const clientId = values.OURA_CLIENT_ID?.trim();
      const secret = values.OURA_CLIENT_SECRET?.trim();
      const redirect = new URL(fs.readFileSync(path.join(dir, "oura.redirect"), "utf8").trim());
      if (clientId && secret && redirect.protocol === "https:" && redirect.pathname === publicCallbackPath &&
          !redirect.username && !redirect.password && !redirect.search && !redirect.hash) return { clientId, secret, redirect };
    } catch { /* Setup is incomplete. */ }
    return null;
  }

  function readTokens(clientId: string): Tokens | null {
    try {
      const result = tokenFile.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return result.success && result.data.clientId === clientId ? result.data : null;
    } catch { return null; }
  }

  async function saveTokens(cfg: Config, params: Record<string, string>) {
    const reply = await request(api + "/oauth/token", {
      method: "POST",
      headers: { "User-Agent": userAgent, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.secret, ...params }),
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });
    if (!reply.ok) throw new OuraError(reply.status);
    const data = tokenResponse.parse(await reply.json());
    const tokens: Tokens = { ...data, clientId: cfg.clientId, expiresAt: now() + data.expires_in * 1000 };
    const temp = file + "." + randomBytes(10).toString("hex");
    try {
      fs.writeFileSync(temp, JSON.stringify(tokens), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return tokens;
  }

  function start() {
    const cfg = config();
    if (!cfg) throw new Error("Oura needs its app credentials before it can connect.");
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    pending = { config: cfg, state, verifier, expires: now() + 15 * 60_000 };
    const url = new URL("https://cloud.ouraring.com/oauth/authorize");
    url.search = new URLSearchParams({
      response_type: "code", client_id: cfg.clientId, redirect_uri: cfg.redirect.href,
      state, scope: "daily", code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    return { url: url.href };
  }

  async function callback(rawUrl: string) {
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    const { searchParams } = new URL(rawUrl);
    const attempt = pending;
    if (!attempt || attempt.expires <= now() || searchParams.get("state") !== attempt.state) {
      return new Response("This Oura connection link expired. Start again from BB Home.", { status: 400, headers });
    }
    pending = null;
    const code = searchParams.get("code");
    if (searchParams.has("error") || !code || code.length > 4096 || exchange) {
      return new Response("Oura access was not granted. Return to BB Home to try again.", { status: 400, headers });
    }
    const previous = flight;
    exchange = (async () => {
      await previous;
      await saveTokens(attempt.config, {
        grant_type: "authorization_code", code, redirect_uri: attempt.config.redirect.href, code_verifier: attempt.verifier,
      });
      cache = null;
    })();
    try {
      await exchange;
      return new Response(null, { status: 303, headers: { ...headers, Location: new URL("/plugins/navaigate-skin/home", attempt.config.redirect).href } });
    } catch {
      return new Response("Oura could not complete the connection. Return to BB Home and try again.", { status: 502, headers });
    } finally {
      exchange = null;
    }
  }

  async function collection<T extends z.ZodType>(name: string, schema: T, bearer: string, start: string, end: string) {
    const url = new URL(api + "/v2/usercollection/" + name);
    url.search = new URLSearchParams({ start_date: start, end_date: end }).toString();
    const pageSchema = z.object({ data: z.array(schema), next_token: z.string().nullish() });
    const data: Array<z.infer<T>> = [];
    for (let page = 0; page < 5; page++) {
      const reply = await request(url, {
        headers: { Authorization: "Bearer " + bearer, "User-Agent": userAgent },
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!reply.ok) {
        const retryAfter = reply.headers.get("retry-after");
        const seconds = retryAfter && /^[0-9]+$/.test(retryAfter) ? Number(retryAfter) : 0;
        throw new OuraError(reply.status, Math.min(24 * 60 * 60, seconds) * 1000);
      }
      const result = pageSchema.parse(await reply.json());
      data.push(...result.data);
      if (!result.next_token) return data;
      url.searchParams.set("next_token", result.next_token);
    }
    throw new Error("Oura collection pagination limit reached");
  }

  async function readDays(tokens: Tokens, count: number, at: number, timeZone: string) {
    const { days, end } = dateKeys(at, count, timeZone);
    const read = <T extends z.ZodType>(name: string, schema: T) =>
      collection(name, schema, tokens.access_token, days[0]!, end);
    const optional = <T>(rows: Promise<T[]>): Promise<T[]> => rows.catch((error: unknown) => {
      if (error instanceof OuraError && error.status === 403) return [];
      throw error;
    });
    const [scores, readiness, steps, sessions, stressDays] = await Promise.all([
      read("daily_sleep", partedDay), read("daily_readiness", partedDay), read("daily_activity", activity),
      optional(read("sleep", sleep)), optional(read("daily_stress", stress)),
    ]);
    const byDay = <T extends { day: string }>(rows: T[]) => new Map(rows.map((row) => [row.day, row]));
    const sleepScores = byDay(scores);
    const readinessScores = byDay(readiness);
    const activityDays = byDay(steps);
    const stressByDay = byDay(stressDays);
    const mainSleep = byDay(sessions.filter((row) => row.type === "long_sleep").sort((a, b) => (a.total_sleep_duration ?? 0) - (b.total_sleep_duration ?? 0)));
    return days.map((day): Day => {
      const night = mainSleep.get(day);
      const row: Day = {
        day, sleep: sleepScores.get(day)?.score ?? null, readiness: readinessScores.get(day)?.score ?? null,
        activity: activityDays.get(day)?.score ?? null, steps: activityDays.get(day)?.steps ?? null,
        sleepSeconds: night?.total_sleep_duration ?? null, hrv: night?.average_hrv ?? null,
        restingHeartRate: night?.lowest_heart_rate ?? null, stressSeconds: stressByDay.get(day)?.stress_high ?? null,
      };
      // Oura's part scores and the night's detail come in the same rows: no extra request.
      const readinessParts = ouraParts(readinessScores.get(day)?.contributors);
      const sleepParts = ouraParts(sleepScores.get(day)?.contributors);
      let detail = ouraNight(night);
      const dailyTemperature = readinessScores.get(day)?.temperature_deviation;
      if (detail && detail.temperatureDeviation === undefined && typeof dailyTemperature === "number") detail = { ...detail, temperatureDeviation: dailyTemperature };
      if (readinessParts) row.readinessParts = readinessParts;
      if (sleepParts) row.sleepParts = sleepParts;
      if (detail) row.night = detail;
      return row;
    });
  }

  async function refresh(cfg: Config, tokens: Tokens, at: number, timeZone: string, anchor: string): Promise<Snapshot> {
    lastAsked = at;
    let until = at + 15 * 60_000;
    let value: Snapshot;
    const previous = cache?.clientId === cfg.clientId ? cache : null;
    let historyAt = previous?.historyAt ?? null;
    const full = historyAt === null || at - historyAt >= dayMs || !previous?.snapshot.checkedAt || previous.anchor > anchor;
    const count = full ? historyDays : updateDays;
    const renew = (current: Tokens) => saveTokens(cfg, { grant_type: "refresh_token", refresh_token: current.refresh_token })
      .catch((error: unknown) => {
        if (error instanceof OuraError && [400, 401].includes(error.status)) throw new OuraError(401);
        throw error;
      });
    try {
      if (tokens.expiresAt - now() < 60_000) tokens = await renew(tokens);
      const recent = await readDays(tokens, count, at, timeZone).catch(async (error: unknown) => {
        if (!(error instanceof OuraError) || error.status !== 401) throw error;
        return readDays(await renew(tokens), count, at, timeZone);
      });
      const cutoff = dateKeys(at, historyDays, timeZone).days[0]!;
      const older = full ? [] : previous!.snapshot.days.filter((day) => day.day >= cutoff && day.day < recent[0]!.day);
      value = { status: "ready", checkedAt: new Date(now()).toISOString(), days: [...older, ...recent], message: null };
      if (full) historyAt = now();
    } catch (error) {
      const status = error instanceof OuraError ? error.status : 0;
      const message = status === 403 ? "Check that Oura granted daily data access and your membership is active."
        : status === 429 ? "Oura is limiting requests. BB will retry later."
        : "Oura could not refresh. BB will retry shortly.";
      value = status === 401 ? empty("connect", "Oura needs to be reconnected.")
        : previous?.snapshot.checkedAt ? { ...previous.snapshot, message } : empty("unavailable", message);
      until = now() + Math.max(120_000, error instanceof OuraError ? error.retryAfterMs : 0);
    }
    cache = { clientId: cfg.clientId, snapshot: value, until, anchor, historyAt };
    return value;
  }

  /**
   * The Oura days, from the copy kept for 15 minutes. `fresh` (a pull down on the phone) checks Oura
   * again, but at most once a minute and never while Oura asked BB to wait after an error.
   */
  async function snapshot(timeZone = "UTC", options: { fresh?: boolean } = {}): Promise<Snapshot> {
    const cfg = config();
    if (!cfg) return empty("setup");
    if (exchange) return empty("connect");
    const tokens = readTokens(cfg.clientId);
    if (!tokens) return empty("connect");
    const at = now();
    let anchor: string;
    try {
      anchor = dateKeys(at, 1, timeZone).days[0]!;
    } catch {
      timeZone = "UTC";
      anchor = dateKeys(at, 1, timeZone).days[0]!;
    }
    const forced = options.fresh === true && at - lastAsked >= 60_000 && cache?.snapshot.message === null;
    if (!forced && cache?.clientId === cfg.clientId && cache.anchor === anchor && at < cache.until) return cache.snapshot;
    if (flight) return flight;
    flight = refresh(cfg, tokens, at, timeZone, anchor).finally(() => { flight = null; });
    return flight;
  }

  return { start, callback, snapshot };
}
