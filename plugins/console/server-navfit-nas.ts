// NavFit on your own NavFit server (navfit-server, github.com/skyremote/navfit), as BB on this Mac reaches it in
// "nas" (server) mode (server-navfit.ts).
//
// The switch: ~/.config/navaigate/navfit-mode.json, {"mode":"local"} or {"mode":"nas"} ({"mode":"server"} is the
// same), read once when the plugin's server starts. A missing or unreadable file is "local". There is no other switch.
//
// The way there: the addresses in the plugin setting "NavFit server addresses" (navfitServers), tried in order,
// for example your home network address first, then a VPN address, then a public one. None is built in: with
// no address set the card says so in one line. A route is chosen by an unauthenticated GET /healthz with a 0.8
// second timeout and kept for 60 seconds. When no route answers, that is remembered for 10 seconds, so the
// page's five parallel reads do not each probe. NAVFIT_NAS_ROUTES replaces the setting in tests only: it is
// read only while vitest runs.
//
// https:// only, with three exceptions for plain http://: this Mac itself (localhost, 127.0.0.0/8, ::1), the
// shared address range mesh VPNs hand out (100.64/10, that is 100.64 to 100.127) and *.ts.net names. The /healthz
// check proves nothing about who answers: any machine on the same network could pass it and then read the token
// in the clear. Any other http:// address is skipped (never probed, never sent a token) and the card says why.
//
// Sign-in: two owner-only files, ~/.config/navaigate/navfit-reader.token (sent only to /reader/card) and
// ~/.config/navaigate/navfit-health.token (sent only to /health/*). They may hold the same value. Nothing is
// sent to /healthz. A token is never logged, never put in an error and never handed to the page. Either file
// missing counts as not signed in: the card then shows one line and nothing that would fail.
//
// The card: GET /reader/card?day=<this Mac's day>, one answer with the Oura snapshot, the Apple snapshot, the
// food day, the summaries and the workouts. One fetch per day is shared by the page's parallel reads and kept
// 5 seconds. The last good answer is kept in ~/.cache/navaigate/navfit-card.json (mode 600): the shared parts
// once, the food day per day (the 14 fetched last). When no route answers, the card shows that copy "as of" its time.
//
// Writes (food add, delete, goals) go to /health/food with the phone's own operations. A write is tried on the
// next route only when the connection never opened, because an add has no key that would stop a second copy;
// when the request went out and no answer came, the words say to check the Food page before trying again.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";
import type { AppleHealthSnapshot } from "./health-data";
import type { FoodDay } from "./server-food";
import type { ouraSnapshotSchema } from "./server-oura";
import type { SummaryOut } from "./server-summary";
import type { CardSession } from "./server-workouts";
import type { StrengthSession } from "./navfit-scores";

export type NavfitMode = "local" | "nas";
type Snapshot = z.infer<typeof ouraSnapshotSchema>;
/** strength (from navfit-server image 7 on): every finished session by day, for Strain t2. An older server or cached card leaves it out. */
export type CardWorkouts = { sessions: CardSession[]; minutes: Record<string, number>; strength?: Record<string, StrengthSession[]> };

const config = () => path.join(os.homedir(), ".config", "navaigate");
export const navfitModeFile = () => path.join(config(), "navfit-mode.json");
export const readerTokenFile = () => path.join(config(), "navfit-reader.token");
export const healthTokenFile = () => path.join(config(), "navfit-health.token");
export const cardCacheFile = () => path.join(os.homedir(), ".cache", "navaigate", "navfit-card.json");
/** No server address is built in: the user names their own in the plugin setting navfitServers. */
export const nasRoutes: readonly string[] = [];

const probeMs = 800;
const routeKeepMs = 60_000;
const downKeepMs = 10_000;
const cardKeepMs = 5_000;
const requestMs = 10_000;
const foodDaysKept = 14;
// Cloudflare refuses some default agents (the brain met error 1010 with urllib's).
const userAgent = "navaigate-bb-navfit/1";

/** The mode in the switch file, and a problem when the file is there but is not one of the two shapes. */
export function readNavfitMode(file = navfitModeFile()): { mode: NavfitMode; problem: string | null } {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return { mode: "local", problem: null }; }
  try {
    const got = JSON.parse(text) as { mode?: unknown };
    if (got?.mode === "nas" || got?.mode === "server") return { mode: "nas", problem: null };
    if (got?.mode === "local") return { mode: "local", problem: null };
  } catch { /* said below */ }
  return { mode: "local", problem: `${path.basename(file)} is not {"mode":"local"} or {"mode":"nas"}, so NavFit stays local.` };
}

/** The addresses in a setting's text: separated by commas, spaces or new lines, http or https only, no trailing slash. */
export function parseNavfitServers(text: string | null | undefined): string[] {
  return (text ?? "").split(/[\s,]+/).map((url) => url.trim().replace(/\/+$/, "")).filter((url) => /^https?:\/\/[^\s/]+/.test(url));
}

/** Whether plain http:// may carry a token to this host: this Mac (loopback), the 100.64/10 VPN range or a *.ts.net name. */
export function plainHttpAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".ts.net")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 127 || (a === 100 && b >= 64 && b <= 127);
}

/** Whether a server address may be sent a token: any https:// address, or http:// only where plainHttpAllowed says so. */
export function navfitRouteSafe(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && plainHttpAllowed(parsed.hostname);
}

/** The addresses that are tried, and the http:// ones that are skipped because they would send the token in the clear. */
export function splitNavfitRoutes(routes: readonly string[]): { safe: string[]; skipped: string[] } {
  return { safe: routes.filter(navfitRouteSafe), skipped: routes.filter((url) => !navfitRouteSafe(url)) };
}

/** The configured addresses, or the test override. The override is read only under vitest, so a real bb never follows it. */
export function navfitRoutes(env: NodeJS.ProcessEnv = process.env, configured: readonly string[] = nasRoutes): string[] {
  const override = env.VITEST ? env.NAVFIT_NAS_ROUTES : undefined;
  const list = parseNavfitServers(override);
  return list.length ? list : [...configured];
}

export type NasProblem = "unset" | "signed-out" | "refused" | "unreachable" | "failed";
export const nasWords = {
  unset: "No NavFit server address is set. Add yours in the Console's plugin settings, under NavFit server addresses.",
  "signed-out": "BB is not signed in to your NavFit server yet.",
  refused: "Your NavFit server did not accept BB's NavFit sign-in.",
  unreachable: "Your NavFit server cannot be reached just now. BB will try again.",
  write: "Your NavFit server cannot be reached just now, so nothing was changed. Try again in a minute.",
  /** The request went out but no answer came back, so it may have landed. */
  unsure: "Your NavFit server did not answer in time. Check the Food page before you try again.",
  /** Every address set is plain http:// to another machine, so none is used. */
  insecure: (skipped: readonly string[]) =>
    `NavFit sends your sign-in only over https://, so ${skipped.join(", ")} ${skipped.length === 1 ? "was" : "were"} skipped. Plain http:// is allowed only for this Mac (localhost), a VPN address from 100.64 to 100.127, or a *.ts.net name. Change the address to https:// in the Console's plugin settings, under NavFit server addresses.`,
} as const;

/** An error whose message is plain words for the user. It never holds a token, a header or an address with a secret. */
export class NasError extends Error {
  constructor(readonly problem: NasProblem, message: string) {
    super(message);
    this.name = "NasError";
  }
}

// MARK: - The cache

type Shared = { at: string; today: string; oura: Snapshot | null; apple: AppleHealthSnapshot; summaries: Record<string, SummaryOut[]>; workouts: CardWorkouts };
type CacheFile = { version: 1; shared: Shared | null; foods: Record<string, { at: string; food: FoodDay }> };
const emptyCache = (): CacheFile => ({ version: 1, shared: null, foods: {} });

function readCache(file: string): CacheFile {
  try {
    const got = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CacheFile>;
    if (got?.version !== 1) return emptyCache();
    return { version: 1, shared: got.shared ?? null, foods: got.foods && typeof got.foods === "object" ? got.foods : {} };
  } catch {
    return emptyCache();
  }
}

/** Written whole through a temporary file, readable by the owner only. A cache that cannot be written is only a cache. */
function writeCache(file: string, cache: CacheFile) {
  try {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(cache), { mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  } catch { /* the next good answer tries again */ }
}

// MARK: - The card as the page gets it

export type CardView =
  | { state: "live" | "stale"; asOf: string; day: string; oura: Snapshot | null; apple: AppleHealthSnapshot; food: FoodDay | null; summaries: Record<string, SummaryOut[]>; workouts: CardWorkouts }
  | { state: "unset" | "signed-out" | "refused" | "unreachable"; asOf: null; day: string; /** Unset because every address was plain http:// elsewhere: the words that say so. */ line?: string };

type Answer = { status: number; json: unknown };
type Fetch = typeof fetch;

export type NasOptions = {
  /** The server addresses, or a reader of the setting that holds them (read on every probe, so a change applies at once). */
  routes?: readonly string[] | (() => Promise<readonly string[]> | readonly string[]);
  fetch?: Fetch;
  now?: () => number;
  readerTokenAt?: string;
  healthTokenAt?: string;
  cacheFile?: string;
  log?: (message: string) => void;
};

/** Network errors that mean the connection never opened, so nothing reached the NAS. */
const neverOpened = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "EADDRNOTAVAIL", "UND_ERR_CONNECT_TIMEOUT"]);
const causeCode = (error: unknown): string | undefined => {
  for (let at: unknown = error, depth = 0; at && depth < 4; depth++) {
    const code = (at as { code?: unknown }).code;
    if (typeof code === "string") return code;
    at = (at as { cause?: unknown }).cause;
  }
  return undefined;
};

export function createNasReader(options: NasOptions = {}) {
  const given = options.routes;
  const log = options.log ?? (() => {});
  const warned = new Set<string>();
  /** Every address, the test override included, split into the ones tried and the plain http:// ones skipped (each said once in the log). */
  const routesSplit = async () => {
    const split = splitNavfitRoutes(navfitRoutes(process.env, typeof given === "function" ? await given() : given ?? nasRoutes));
    for (const url of split.skipped) {
      if (warned.has(`route:${url}`)) continue;
      warned.add(`route:${url}`);
      log(`${url} is skipped: NavFit sends its sign-in only over https://, or plain http:// to this Mac, a 100.64/10 VPN address or a *.ts.net name.`);
    }
    return split;
  };
  const routesNow = async (): Promise<string[]> => (await routesSplit()).safe;
  /** The words for "no address to try": that none is set, or that the ones set were all skipped. */
  const unsetWords = async () => {
    const { skipped } = await routesSplit();
    return skipped.length ? nasWords.insecure(skipped) : nasWords.unset;
  };
  const request: Fetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const files = { reader: options.readerTokenAt ?? readerTokenFile(), health: options.healthTokenAt ?? healthTokenFile() };
  const cacheFile = options.cacheFile ?? cardCacheFile();

  /** The token in a file, or null. A file other users can read is still used, with one plain warning (never its text). */
  function secret(file: string): string | null {
    try {
      const text = fs.readFileSync(file, "utf8").trim();
      if (!text) return null;
      if ((fs.statSync(file).mode & 0o077) !== 0 && !warned.has(file)) {
        warned.add(file);
        log(`${path.basename(file)} can be read by other users of this Mac. It should be owner-only (chmod 600).`);
      }
      return text;
    } catch {
      return null;
    }
  }

  // MARK: The route

  let chosen: { url: string; at: number } | null = null;
  let downUntil = 0;
  let probing: Promise<string | null> | null = null;

  async function healthy(url: string): Promise<boolean> {
    try {
      const reply = await request(url + "/healthz", { headers: { "user-agent": userAgent }, signal: AbortSignal.timeout(probeMs), redirect: "error" });
      if (reply.status !== 200) return false;
      const body = (await reply.json().catch(() => null)) as { ok?: unknown; service?: unknown } | null;
      return body?.ok === true && body?.service === "navfit";
    } catch {
      return false;
    }
  }

  /** The first route that answers, kept 60 seconds; null when none does (remembered 10 seconds). */
  function pick(skip: ReadonlySet<string> = new Set()): Promise<string | null> {
    if (chosen && now() - chosen.at < routeKeepMs && !skip.has(chosen.url)) return Promise.resolve(chosen.url);
    if (!skip.size && downUntil > now()) return Promise.resolve(null);
    if (!skip.size && probing) return probing;
    const run = (async () => {
      for (const url of await routesNow()) {
        if (skip.has(url)) continue;
        if (await healthy(url)) {
          chosen = { url, at: now() };
          downUntil = 0;
          return url;
        }
      }
      if (!skip.size) downUntil = now() + downKeepMs;
      return null;
    })();
    if (!skip.size) {
      probing = run;
      void run.finally(() => { if (probing === run) probing = null; });
    }
    return run;
  }
  const forget = (url: string) => { if (chosen?.url === url) chosen = null; };

  /**
   * One request to the NAS. A read moves to the next route after any network failure; a write only when the
   * connection never opened. 401 is never tried again elsewhere (the NAS counts failed sign-ins per address).
   */
  async function send(target: string, token: string, init: { method?: "GET" | "POST"; body?: unknown; write?: boolean } = {}): Promise<Answer> {
    const tried = new Set<string>();
    for (;;) {
      const base = await pick(tried);
      if (!base && !(await routesNow()).length) throw new NasError("unset", await unsetWords());
      if (!base) throw new NasError("unreachable", init.write ? nasWords.write : nasWords.unreachable);
      let reply: Response;
      try {
        reply = await request(base + target, {
          method: init.method ?? "GET",
          headers: { authorization: `Bearer ${token}`, "user-agent": userAgent, ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: AbortSignal.timeout(requestMs),
          redirect: "error",
        });
      } catch (error) {
        forget(base);
        tried.add(base);
        if (init.write && !neverOpened.has(causeCode(error) ?? "")) throw new NasError("unreachable", nasWords.unsure);
        continue;
      }
      const json = await reply.json().catch(() => null);
      if (reply.status === 401) throw new NasError("refused", nasWords.refused);
      if (reply.status === 429) throw new NasError("unreachable", init.write ? nasWords.write : nasWords.unreachable);
      return { status: reply.status, json };
    }
  }

  /** The NAS's own words for a refused request (the phone routes answer { ok: false, error }), cut short. */
  const refusal = (answer: Answer) => {
    const said = (answer.json as { error?: unknown } | null)?.error;
    return new NasError("failed", typeof said === "string" && said ? said.slice(0, 200) : `Your NavFit server answered ${answer.status}.`);
  };

  // MARK: The card

  const flights = new Map<string, { at: number; view: Promise<CardView> }>();

  function fromCache(day: string): CardView {
    const cache = readCache(cacheFile);
    if (!cache.shared) return { state: "unreachable", asOf: null, day };
    const food = cache.foods[day]?.food ?? null;
    return { state: "stale", asOf: cache.shared.at, day, oura: cache.shared.oura, apple: cache.shared.apple, food, summaries: cache.shared.summaries, workouts: cache.shared.workouts };
  }

  async function fetchCard(day: string): Promise<CardView> {
    if (!(await routesNow()).length) {
      const { skipped } = await routesSplit();
      return skipped.length ? { state: "unset", asOf: null, day, line: nasWords.insecure(skipped) } : { state: "unset", asOf: null, day };
    }
    // Both sign-ins or neither: a card that reads but cannot add, delete or set goals would offer what fails.
    const token = secret(files.reader);
    if (!token || !secret(files.health)) return { state: "signed-out", asOf: null, day };
    let answer: Answer;
    try {
      answer = await send(`/reader/card?day=${encodeURIComponent(day)}`, token);
    } catch (error) {
      if (error instanceof NasError && error.problem === "refused") return { state: "refused", asOf: null, day };
      return fromCache(day);
    }
    const body = answer.json as { ok?: unknown; updatedAt?: unknown; today?: unknown; oura?: Snapshot | null; apple?: AppleHealthSnapshot; food?: FoodDay; summaries?: Record<string, SummaryOut[]>; workouts?: CardWorkouts } | null;
    if (answer.status !== 200 || body?.ok !== true || !body.food || typeof body.food !== "object") return fromCache(day);
    const at = typeof body.updatedAt === "string" ? body.updatedAt : new Date(now()).toISOString();
    const shared: Shared = {
      at, today: typeof body.today === "string" ? body.today : day, oura: body.oura ?? null, apple: body.apple ?? null,
      summaries: body.summaries && typeof body.summaries === "object" ? body.summaries : {},
      workouts: body.workouts && Array.isArray(body.workouts.sessions) ? body.workouts : { sessions: [], minutes: {} },
    };
    const cache = readCache(cacheFile);
    // The day just fetched first, then the others in the order they were last fetched.
    const foods = [[day, { at, food: body.food }] as const, ...Object.entries(cache.foods).filter(([key]) => key !== day)].slice(0, foodDaysKept);
    writeCache(cacheFile, { version: 1, shared, foods: Object.fromEntries(foods) });
    return { state: "live", asOf: at, day, oura: shared.oura, apple: shared.apple, food: body.food, summaries: shared.summaries, workouts: shared.workouts };
  }

  /** The card for a day, one fetch shared by every read in the same 5 seconds. */
  function card(day: string): Promise<CardView> {
    const held = flights.get(day);
    if (held && now() - held.at < cardKeepMs) return held.view;
    const view = fetchCard(day);
    flights.set(day, { at: now(), view });
    return view;
  }

  /** After a write, the next read asks again. */
  const changed = () => flights.clear();

  // MARK: The phone's routes

  function healthToken(): string {
    const token = secret(files.health);
    if (!token) throw new NasError("signed-out", nasWords["signed-out"]);
    return token;
  }

  /** One operation on /health/food (add, delete, settings), exactly as the phone sends it. */
  async function foodOp(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const token = healthToken();
    const answer = await send("/health/food", token, { method: "POST", body, write: true });
    changed();
    if (answer.status !== 200 || (answer.json as { ok?: unknown } | null)?.ok !== true) throw refusal(answer);
    return answer.json as Record<string, unknown>;
  }

  /** A day of food from /health/food (the phone's read). */
  async function foodDay(day: string): Promise<FoodDay> {
    const token = healthToken();
    const answer = await send(`/health/food?day=${encodeURIComponent(day)}`, token);
    if (answer.status !== 200 || !answer.json || typeof answer.json !== "object") throw refusal(answer);
    return answer.json as FoodDay;
  }

  /** Every workout record from /health/workouts (after=0), tombstones included. */
  async function workoutsFeed(): Promise<Record<string, unknown>> {
    const token = healthToken();
    const answer = await send("/health/workouts", token);
    if (answer.status !== 200 || (answer.json as { ok?: unknown } | null)?.ok !== true) throw refusal(answer);
    return answer.json as Record<string, unknown>;
  }

  /** For `bb navfit mode`: which route answers now, and whether each sign-in file is there (never its text). */
  async function describe() {
    const { safe: routes, skipped } = await routesSplit();
    const route = await pick();
    const cache = readCache(cacheFile);
    return { routes, skipped, route, reader: secret(files.reader) !== null, health: secret(files.health) !== null, asOf: cache.shared?.at ?? null };
  }

  return { card, changed, foodOp, foodDay, workoutsFeed, describe, pick };
}
export type NasReader = ReturnType<typeof createNasReader>;
