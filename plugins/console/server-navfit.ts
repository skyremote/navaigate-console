// NavFit inside the plugin's server: its stores, the phone's routes, its timers, the `bb navfit` commands and the
// BB Health card's RPCs, in one of two modes read once when the server starts (server-navfit-nas.ts):
//
// "local" (no switch file, or {"mode":"local"}): this Mac is NavFit's home, as before. The stores live in
//   ~/.config/navaigate, hidden bb chats work out meals and write the day summary, Oura is refreshed here.
// "nas" ({"mode":"nas"} or {"mode":"server"}): NavFit lives on the user's own NavFit server (navfit-server, at the
//   addresses in the plugin setting navfitServers) and this Mac holds nothing live for it. No store, no Oura client,
//   no timer, no hidden chat; the phone routes answer 410. The card's RPCs keep their names and shapes but read
//   GET /reader/card from that server, and the card's actions (food add, delete, goals) and the workouts detail use the
//   phone's own operations on /health/food and /health/workouts.
//
// Off (BB Health unticked in Setup, the default): nothing at all is registered but the card's RPC names, which
//   answer that BB Health is switched off. No route, file, token, timer, chat or command.
//
// Timers (both modes): every NavFit timer starts from bb.background.service and never in the factory. bb runs a
// plugin's services only after its load is committed, and aborts them on reload, disable and shutdown. A reload
// whose new factory throws or times out is discarded WITHOUT running its onDispose hooks (bb's start-server.js,
// discardCandidate). A timer started in the factory then lived on with that build's code: a reload that failed
// on 29 Nov 15:12 left a food sweeper rewriting food-log.json every 30 seconds without goalHistory. One-shot
// timers (a chat's removal 20 seconds after its answer) are kept in the same set and cleared on dispose.
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { appleHealthImport, appleHealthSnapshot, localDateKey, type AppleHealthSnapshot } from "./health-data";
import { createAppleHealth } from "./server-apple-health";
import { createHealthIngest, healthIngestPath } from "./server-health-ingest";
import { createHealthNow, healthNowPath } from "./server-health-now";
import { createHealthDays, healthDaysPath } from "./server-health-days";
import type { StrengthSession } from "./navfit-scores";
import { createFood, createFoodRoute, createFoodStore, foodPath, foodRequest, localClock, navfitUsage, runNavfit, type FoodDay, type FoodEntry, type NavfitFood } from "./server-food";
import { macWorkouts, navfitMacContract, navfitMacHandlers } from "./server-navfit-mac";
import { createSummary, createSummaryStore, runSummary, summariesForFeed, summaryFacts, summaryUsage, type SummaryOut } from "./server-summary";
import { cardSessions, createWorkoutStore, createWorkoutsRoute, emptyWorkouts, kinds, navfitDay, navfitMinutesByDay, navfitStrengthByDay, runWorkouts, workoutUsage, workoutsPath, workoutsStoreVersion, type CardSession, type StoredRecord, type WorkoutStore, type WorkoutsState } from "./server-workouts";
import { createOura, ouraCallbackPath, ouraSnapshotSchema, ouraStartSchema } from "./server-oura";
import { writeAudit } from "./server-recovery-audit";
import { createNasReader, NasError, nasWords, parseNavfitServers, readNavfitMode, type CardView, type NasOptions, type NasReader, type NavfitMode } from "./server-navfit-nas";

/** The Setup tick for BB Health (NavFit). Off by default; the private edition has it on. */
export const BB_HEALTH_FEATURE = "EXTRA-AP";

type Snapshot = z.infer<typeof ouraSnapshotSchema>;
const anything = <T>() => z.custom<T>((value) => typeof value === "object" && value !== null);

/** Where the card's data comes from, for the one quiet line under "Health". The line is null when there is nothing to say. */
export const navfitSourceSchema = z.object({
  mode: z.enum(["local", "nas"]),
  state: z.enum(["local", "live", "stale", "unset", "signed-out", "refused", "unreachable"]),
  asOf: z.string().nullable(),
  line: z.string().nullable(),
});
export type NavfitSource = z.infer<typeof navfitSourceSchema>;

export const navfitContract = {
  apple_health_home: { input: z.null(), output: appleHealthSnapshot },
  food_day: { input: z.union([z.null(), z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })]), output: anything<FoodDay>() },
  navfit_summaries: { input: z.null(), output: anything<Record<string, SummaryOut[]>>() },
  navfit_workouts: { input: z.null(), output: anything<{ sessions: CardSession[]; minutes: Record<string, number>; strength?: Record<string, StrengthSession[]> }>() },
  ...navfitMacContract,
  navfit_source: { input: z.null(), output: navfitSourceSchema },
  apple_health_import: { input: appleHealthImport, output: appleHealthSnapshot },
  oura_home: { input: z.union([z.null(), z.object({ timeZone: z.string().min(1).max(96) })]), output: ouraSnapshotSchema },
  oura_start: { input: z.null(), output: ouraStartSchema },
} as const;

type Caller = { experimental_caller: { kind: string } };
const onlyBb = (context: Caller, message: string) => {
  if (context.experimental_caller.kind !== "client") throw new Error(message);
};
type Cli = { exitCode: number; stdout?: string; stderr?: string };

// MARK: - Timers that are always cleared

/** Every NavFit timer goes through here, so a dispose (or the end of the timers' service) clears all of them. */
export function createNavfitTimers() {
  const live = new Map<ReturnType<typeof setTimeout>, "once" | "every">();
  return {
    later(fn: () => void, ms: number): unknown {
      const handle = setTimeout(() => { live.delete(handle); fn(); }, ms);
      live.set(handle, "once");
      return handle;
    },
    every(fn: () => void, ms: number) {
      const handle = setInterval(fn, ms);
      live.set(handle, "every");
      return handle;
    },
    clearAll() {
      for (const [handle, kind] of live) (kind === "every" ? clearInterval : clearTimeout)(handle);
      live.clear();
    },
    get count() { return live.size; },
  };
}

export type NavfitOptions = {
  /** Whether BB Health is ticked, read once at load. Left out: on (the unit tests). The server passes its Setup gate. */
  on?: () => boolean;
  /** The mode; read from the switch file when left out. */
  mode?: NavfitMode;
  /** NAS reader options (routes, fetch, files) for tests. */
  nas?: NasOptions;
  /** The Mac's own day; tests fix it. */
  today?: () => string;
  /** The plugin settings (set by registerNavfit). */
  settings?: ReturnType<typeof navfitSettings>;
};

const modeCommand = { name: "mode", summary: "Say whether NavFit lives on this Mac (local) or on your NavFit server (nas), and where the BB Health card reads from", usage: "bb navfit mode" };

/** The plugin settings NavFit reads. Both empty by default: nothing personal is built in. */
function navfitSettings(bb: BbPluginApi) {
  return bb.settings.define({
    navfitServers: {
      type: "string",
      label: "NavFit server addresses",
      description:
        "Only for BB Health in server mode (~/.config/navaigate/navfit-mode.json says {\"mode\":\"nas\"}): the addresses of your own NavFit server (navfit-server), tried in order, separated by commas or new lines, for example your home network address first and a public one last. Each must be https://, except plain http:// to this Mac (localhost), a VPN address from 100.64 to 100.127 or a *.ts.net name: any other http:// address is skipped, because it would send your sign-in in the clear. Empty: BB Health says no address is set.",
      default: "",
    },
    navfitProject: {
      type: "string",
      label: "NavFit chat project",
      description:
        "Only for BB Health on this Mac: the name of the bb project where NavFit starts its hidden chats (each works out one meal's figures or writes the day's summary, then is deleted). Empty: meals are logged without figures until you name a project.",
      default: "",
    },
    navfitHiddenChatAccess: {
      type: "select",
      label: "NavFit hidden chat access",
      description:
        "Only for BB Health on this Mac: how much NavFit's hidden chats may do. Nobody watches these chats. Auto (the default) lets a safety check block risky actions; the chats only read the meal (and its photo), write one file in /tmp and run one bb navfit command, which Auto allows. Full skips that check: choose it only if Auto stops them.",
      options: [...navfitHiddenChatModes],
      experimental_optionLabels: { auto: "Auto (safety check on)", full: "Full access" },
      default: "auto",
    },
  });
}

/** The access a hidden NavFit chat may be given: Auto unless the setting says Full. */
export const navfitHiddenChatModes = ["auto", "full"] as const;
export type NavfitHiddenChatMode = (typeof navfitHiddenChatModes)[number];
export const navfitHiddenChatMode = (value: unknown): NavfitHiddenChatMode => (value === "full" ? "full" : "auto");

/**
 * The fields every hidden NavFit chat is started with. Each chosen field is marked "explicit", so bb keeps it
 * instead of re-deriving it from the project's remembered defaults (which could be Full access).
 */
export function navfitHiddenChat(model: { providerId: string; model: string }, access: NavfitHiddenChatMode) {
  return {
    visibility: "hidden" as const,
    providerId: model.providerId,
    model: model.model,
    permissionMode: access,
    executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" } as const,
  };
}

/** What every card RPC answers while BB Health is unticked in Setup. */
const switchedOff = (): never => { throw new Error("BB Health is switched off. Tick it in the Console's Setup, then reload the plugin."); };

/** Registers NavFit in the mode of the switch file and returns the card's RPC handlers. */
export function registerNavfit(bb: BbPluginApi, options: NavfitOptions = {}) {
  if (options.on && !options.on()) {
    bb.log.info("navfit: BB Health is switched off in Setup");
    return { mode: "off" as const, handlers: Object.fromEntries(Object.keys(navfitContract).map((name) => [name, switchedOff])) as Record<keyof typeof navfitContract, typeof switchedOff> };
  }
  const settings = navfitSettings(bb);
  options = { ...options, settings };
  let mode = options.mode;
  if (!mode) {
    const read = readNavfitMode();
    if (read.problem) bb.log.warn(`navfit: ${read.problem}`);
    mode = read.mode;
  }
  bb.log.info(`navfit: ${mode} mode`);
  return mode === "nas" ? registerNas(bb, options) : registerLocal(bb, options);
}

// MARK: - Local: this Mac is NavFit's home

function registerLocal(bb: BbPluginApi, options: NavfitOptions) {
  const timers = createNavfitTimers();
  bb.onDispose(() => timers.clearAll());
  const clock = { now: () => Date.now(), later: (fn: () => void, ms: number) => timers.later(fn, ms) };
  const oura = createOura();
  const appleHealth = createAppleHealth();
  // auth "none": the iPhone app sends the bearer token kept in ~/.navaigate/health-ingest.token.
  const healthIngest = createHealthIngest(appleHealth);
  bb.http.route("POST", healthIngestPath, (c) => healthIngest.handle(c.req.raw), { auth: "none" });
  // auth "none": the NavFit widget asks with the same bearer token.
  // NavFit's food log. Each meal is worked out by a hidden bb chat (the subscription route, never an API key),
  // which answers with `bb navfit food-result`. The chat is deleted about 20 seconds after its answer.
  const foodModel = { providerId: "claude-code", model: "claude-sonnet-5-5" } as const;
  /** The access named in the setting navfitHiddenChatAccess: Auto unless it says Full. */
  const hiddenChat = async () => navfitHiddenChat(foodModel, navfitHiddenChatMode((await options.settings?.get().catch(() => null))?.navfitHiddenChatAccess));
  /** The project named in the setting navfitProject. Nothing is guessed: with no name set, no hidden chat starts. */
  async function foodProject(): Promise<string> {
    const name = ((await options.settings?.get().catch(() => null))?.navfitProject ?? "").trim();
    if (!name) throw new Error("No project is set for NavFit's hidden chats. Name one in the Console's plugin settings, under NavFit chat project.");
    const list = (await bb.sdk.projects.list()) as unknown;
    const rows = (Array.isArray(list) ? list : ((list as { projects?: unknown[] } | null)?.projects ?? [])) as { id?: string; name?: string }[];
    const pick = rows.find((p) => p.name === name) ?? rows.find((p) => p.name?.toLowerCase() === name.toLowerCase());
    if (!pick?.id) throw new Error(`No bb project is called ${JSON.stringify(name)} (the NavFit chat project setting).`);
    return pick.id;
  }
  const food = createFood(createFoodStore(), {
    async start(entry, prompt) {
      const thread = await bb.sdk.threads.spawn({
        projectId: await foodProject(), environment: { type: "project-default" }, prompt,
        title: `NavFit food ${entry.id}`, ...(await hiddenChat()),
        pluginMetadata: { navfitFood: entry.id },
      });
      return thread.id;
    },
    async remove(threadId) {
      await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      await bb.sdk.threads.delete({ threadId, childThreadsConfirmed: true });
    },
  }, () => appleHealth.snapshot(), clock);
  const foodRoute = createFoodRoute(food);
  bb.http.route("GET", foodPath, (c) => foodRoute.handle(c.req.raw), { auth: "none" });
  bb.http.route("POST", foodPath, (c) => foodRoute.handle(c.req.raw), { auth: "none" });
  // NavFit's day summary under the rings: written by a hidden bb chat (the same route as food) once each
  // morning after last night's score exists and after each new workout, at most three a day. A check
  // runs every five minutes and after each health/now request; Oura's copy is kept for 15 minutes.
  const summary = createSummary(createSummaryStore(), {
    async start(id, prompt) {
      const thread = await bb.sdk.threads.spawn({
        projectId: await foodProject(), environment: { type: "project-default" }, prompt,
        title: `NavFit summary ${id}`, ...(await hiddenChat()),
        pluginMetadata: { navfitSummary: id },
      });
      return thread.id;
    },
    async remove(threadId) {
      await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      await bb.sdk.threads.delete({ threadId, childThreadsConfirmed: true });
    },
  }, clock);
  // NavFit's workout database: custom exercises, plans and sessions from the user's phones, owner-only in
  // ~/.config/navaigate/navfit-workouts.json. auth "none": the phones send the same bearer token.
  const workouts = createWorkoutStore(undefined, { log: (message) => bb.log.warn(message) });
  const workoutsRoute = createWorkoutsRoute(workouts);
  bb.http.route("GET", workoutsPath, (c) => workoutsRoute.handle(c.req.raw), { auth: "none" });
  bb.http.route("POST", workoutsPath, (c) => workoutsRoute.handle(c.req.raw), { auth: "none" });
  const navfitMinutes = () => navfitMinutesByDay(workouts.safeRead());
  const navfitStrength = () => navfitStrengthByDay(workouts.safeRead());
  const todayFacts = async () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const ouraNow = await oura.snapshot(timeZone).catch(() => null);
    const apple = appleHealth.snapshot();
    let eaten = null;
    try { eaten = food.now(); } catch { /* the words go out without food */ }
    const today = localDateKey(Date.now());
    return summaryFacts(ouraNow, apple, eaten, today, navfitDay(workouts.safeRead(), today));
  };
  let summaryChecking = false;
  const checkSummary = () => {
    if (summaryChecking) return;
    summaryChecking = true;
    void todayFacts().then((facts) => summary.check(facts)).catch(() => {}).finally(() => { summaryChecking = false; });
  };
  // The food sweep every 30 seconds, the summary check every five minutes and 20 seconds after the start:
  // only while this load is the live one (see the top of the file).
  bb.background.service("navfit-timers", {
    async start(signal) {
      if (signal.aborted) return;
      timers.every(() => void food.sweep().catch(() => {}), 30_000);
      timers.every(checkSummary, 5 * 60_000);
      timers.later(checkSummary, 20_000);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      timers.clearAll();
    },
  });
  bb.cli.register({
    name: "navfit",
    summary: "Your NavFit food log, day summary and workouts: log a meal, list a day, delete an entry, see or start the summary, list workouts and plans",
    commands: [
      { name: "food", summary: "Log what you ate (add), list a day's meals (list), or delete one (delete)", usage: `${navfitUsage[0]!} | ${navfitUsage[1]!} | ${navfitUsage[2]!}` },
      { name: "food-result", summary: "Only for the estimating chat: save its answer", usage: navfitUsage[3]! },
      { name: "summary", summary: "Show a day's written summaries, start today's now, or withdraw today's and write it again (within the three a day)", usage: `${summaryUsage[0]!} | ${summaryUsage[1]!} | ${summaryUsage[2]!}` },
      { name: "summary-result", summary: "Only for the summary chat: save its answer", usage: summaryUsage[3]! },
      { name: "workout", summary: "Read-only: list recent workout sessions (date, name, sets done, total weight, effort) or the plans", usage: `${workoutUsage[0]!} | ${workoutUsage[1]!}` },
      modeCommand,
    ],
    run: async (argv, ctx) => argv[0] === "mode" ? { exitCode: 0, stdout: "NavFit mode: local. NavFit lives on this Mac: the BB Health card reads its files in ~/.config/navaigate.\n" }
      : argv[0] === "workout" ? runWorkouts(argv, workouts)
      : (await runSummary(argv, summary, todayFacts, { threadId: ctx.threadId })) ?? runNavfit(argv, food, { threadId: ctx.threadId }),
  });
  const healthNowRoute = createHealthNow({ oura: (timeZone, fresh) => oura.snapshot(timeZone, { fresh }), apple: () => appleHealth.snapshot(), food: () => food.now(), summary: (day) => summary.day(day), navfitMinutes, strength: navfitStrength });
  bb.http.route("GET", healthNowPath, (c) => { const answer = healthNowRoute.handle(c.req.raw); void answer.then((r) => { if (r.ok) checkSummary(); }); return answer; }, { auth: "none" });
  // auth "none": the NavFit app asks for its day history with the same bearer token.
  // Each day's NavFit recovery v2 sums are kept in ~/.config/navaigate/recovery-audit.json for the later tuning.
  const healthDaysRoute = createHealthDays({ oura: (timeZone, fresh) => oura.snapshot(timeZone, { fresh }), apple: () => appleHealth.snapshot(), audit: (results) => { writeAudit(results); }, summaries: () => summary.all(), navfitMinutes, strength: navfitStrength });
  bb.http.route("GET", healthDaysPath, (c) => healthDaysRoute.handle(c.req.raw), { auth: "none" });
  bb.http.route("GET", ouraCallbackPath, (context) => oura.callback(context.req.url));

  const today = options.today ?? (() => localClock(new Date()).day);
  return {
    mode: "local" as const,
    timers,
    handlers: {
      apple_health_home: (_input: null, context: Caller) => {
        onlyBb(context, "Apple Health is private to BB.");
        return appleHealth.snapshot();
      },
      food_day: (input: { day: string } | null, context: Caller) => {
        onlyBb(context, "The food log is private to BB.");
        return food.day(input?.day);
      },
      navfit_workouts: (_input: null, context: Caller) => {
        onlyBb(context, "The workout log is private to BB.");
        const state = workouts.safeRead();
        return { sessions: cardSessions(state), minutes: Object.fromEntries(navfitMinutesByDay(state)), strength: Object.fromEntries(navfitStrengthByDay(state)) };
      },
      // NavFit from inside bb: log, delete and set goals on the Food page, and the read-only Workouts place.
      ...navfitMacHandlers(food, () => workouts.safeRead(), today),
      navfit_summaries: (_input: null, context: Caller) => {
        onlyBb(context, "The day summaries are private to BB.");
        return summariesForFeed(summary.all(), localDateKey(Date.now()));
      },
      navfit_source: (_input: null, context: Caller): NavfitSource => {
        onlyBb(context, "NavFit's source is private to BB.");
        return { mode: "local", state: "local", asOf: null, line: null };
      },
      apple_health_import: ({ days }: z.infer<typeof appleHealthImport>, context: Caller) => {
        onlyBb(context, "Import Apple Health from BB.");
        return appleHealth.save(days);
      },
      oura_home: (input: { timeZone: string } | null, context: Caller) => {
        onlyBb(context, "Oura analytics are available to the BB client.");
        return oura.snapshot(input?.timeZone);
      },
      oura_start: (_input: null, context: Caller) => {
        onlyBb(context, "Connect Oura from the BB client.");
        return oura.start();
      },
    },
  };
}

// MARK: - NAS: NavFit lives on the NAS, this Mac only reads and asks

/** The phone routes and the Oura callback, still answered so a phone on an old build is told plainly. */
const movedRoutes: Array<["GET" | "POST", string]> = [
  ["POST", healthIngestPath], ["GET", healthNowPath], ["GET", healthDaysPath],
  ["GET", foodPath], ["POST", foodPath], ["GET", workoutsPath], ["POST", workoutsPath], ["GET", ouraCallbackPath],
];
export const movedBody = { ok: false, error: "NavFit lives on its own NavFit server now, not on this Mac." };
const moved = () => new Response(JSON.stringify(movedBody), { status: 410, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const timeOnly = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** "As of 14:05" for today, "As of 29 Nov, 14:05" for an earlier day, in this Mac's own zone. */
export function asOfWords(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "As of an earlier answer";
  return "As of " + (localDateKey(at) === localDateKey(now) ? timeOnly.format(at) : dayAndTime.format(at));
}

/** The one line under "Health" for each state of the card. */
export function sourceOf(view: CardView, now = Date.now()): NavfitSource {
  switch (view.state) {
    case "live": return { mode: "nas", state: "live", asOf: view.asOf, line: null };
    case "stale": return { mode: "nas", state: "stale", asOf: view.asOf, line: `${asOfWords(view.asOf, now)} · your NavFit server did not answer just now` };
    case "unset": return { mode: "nas", state: "unset", asOf: null, line: view.line ?? nasWords.unset };
    case "signed-out": return { mode: "nas", state: "signed-out", asOf: null, line: nasWords["signed-out"] };
    case "refused": return { mode: "nas", state: "refused", asOf: null, line: nasWords.refused };
    case "unreachable": return { mode: "nas", state: "unreachable", asOf: null, line: nasWords.unreachable };
  }
}

/** The Oura part of the card, as the page reads it. Oura's connect step belongs to the NavFit server now, so it is never offered here. */
function ouraOf(view: CardView): Snapshot {
  const none: Snapshot = { status: "unavailable", checkedAt: null, days: [], message: null };
  if (view.state !== "live" && view.state !== "stale") return none;
  const oura = view.oura;
  if (!oura) return none;
  if (oura.status === "setup" || oura.status === "connect") return { ...oura, status: "unavailable", message: "Oura is not connected on your NavFit server yet." };
  return oura;
}

/** Workout records from the feed (every record, tombstones included) laid back into the store's shape. */
export function stateFromFeed(feed: Record<string, unknown>): WorkoutsState {
  const state = emptyWorkouts();
  state.version = workoutsStoreVersion;
  state.rev = typeof feed.rev === "number" ? feed.rev : 0;
  for (const kind of kinds) {
    for (const record of Array.isArray(feed[kind]) ? (feed[kind] as StoredRecord[]) : []) {
      if (record && typeof record.id === "string") state[kind][record.id] = record;
    }
  }
  return state;
}

const two = (n: number) => String(n).padStart(2, "0");
/** An ISO time with its offset ("2026-11-30T12:30:00+01:00"): the moment, at the given offset or this Mac's own. */
export function isoWithOffset(at: Date, offsetMinutes = -at.getTimezoneOffset()): string {
  const local = new Date(at.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 19);
  const size = Math.abs(offsetMinutes);
  return `${local}${offsetMinutes < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}

const movedCommand = (why: string): Cli => ({ exitCode: 1, stderr: `This command now lives on your NavFit server: ${why}\n` });
const failure = (error: unknown): Cli => ({ exitCode: 1, stderr: (error instanceof NasError || error instanceof Error ? error.message : String(error)) + "\n" });

function registerNas(bb: BbPluginApi, options: NavfitOptions) {
  for (const [method, where] of movedRoutes) bb.http.route(method, where, () => moved(), { auth: "none" });
  const configured = async () => parseNavfitServers((await options.settings?.get().catch(() => null))?.navfitServers);
  const nas: NasReader = createNasReader({ log: (message) => bb.log.warn(`navfit: ${message}`), routes: configured, ...options.nas });
  const today = options.today ?? (() => localDateKey(Date.now()));

  /** The food log as `runNavfit` uses it, on the NAS. */
  const nasFood: NavfitFood = {
    async add(input) {
      const at = isoWithOffset(input.at ?? new Date(), input.at ? input.offsetMinutes : undefined);
      const got = await nas.foodOp({ op: "add", text: input.text, ...(input.meal ? { meal: input.meal } : {}), at });
      return got.entry as FoodEntry;
    },
    async remove(id) {
      await nas.foodOp({ op: "delete", id });
      return { id };
    },
    async result() { throw new NasError("failed", "This command now lives on your NavFit server: its own worker saves each meal's figures."); },
    day: (on) => nas.foodDay(on ?? today()),
  };

  async function runNas(argv: string[]): Promise<Cli> {
    const [command, sub] = argv;
    try {
      if (command === "mode") {
        const seen = await nas.describe();
        const lines = [
          "NavFit mode: nas. NavFit lives on your NavFit server; this Mac keeps no NavFit files, timers or chats.",
          seen.routes.length ? `The BB Health card reads /reader/card from ${seen.route ?? "no route just now"} (the first that answers of ${seen.routes.join(", ")}).` : seen.skipped.length ? nasWords.insecure(seen.skipped) : nasWords.unset,
          ...(seen.routes.length && seen.skipped.length ? [nasWords.insecure(seen.skipped)] : []),
          `Sign-in for the card: ${seen.reader ? "present" : "missing"}. Sign-in for food and workouts: ${seen.health ? "present" : "missing"}.`,
          seen.asOf ? `Last good answer kept: ${asOfWords(seen.asOf).replace(/^As of /, "")}.` : "No answer kept yet.",
        ];
        return { exitCode: 0, stdout: lines.join("\n") + "\n" };
      }
      if (command === "food-result") return movedCommand("its own worker saves each meal's figures.");
      if (command === "summary-result") return movedCommand("its own worker saves the day summary.");
      if (command === "summary") {
        if (sub === "now" || sub === "redo") return movedCommand("it writes the day summary by itself, after last night's score and after each workout.");
        const on = sub ?? today();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return { exitCode: 1, stderr: "The day must look like 2026-11-29.\n" };
        const view = await nas.card(today());
        if (view.state !== "live" && view.state !== "stale") return { exitCode: 1, stderr: sourceOf(view).line + "\n" };
        const versions = view.summaries[on] ?? [];
        const head = view.state === "stale" ? `${asOfWords(view.asOf)} (your NavFit server did not answer just now).\n` : "";
        return { exitCode: 0, stdout: head + (versions.length ? versions.map((v) => `${v.a} (${v.k === "w" ? "workout" : "morning"})\n${v.h}\n${v.x}`).join("\n\n") + "\n" : `No summary for ${on} (the server keeps the last week here).\n`) };
      }
      if (command === "workout") {
        const state = stateFromFeed(await nas.workoutsFeed());
        return runWorkouts(argv, { read: () => state } as unknown as WorkoutStore, today());
      }
      return await runNavfit(argv, nasFood);
    } catch (error) {
      return failure(error);
    }
  }

  bb.cli.register({
    name: "navfit",
    summary: "Your NavFit on your NavFit server: log a meal, list a day, delete an entry, see the day summary, list workouts and plans",
    commands: [
      { name: "food", summary: "Log what you ate (add), list a day's meals (list), or delete one (delete), on your NavFit server", usage: `${navfitUsage[0]!} | ${navfitUsage[1]!} | ${navfitUsage[2]!}` },
      { name: "food-result", summary: "No longer used here: the server's worker saves each meal", usage: navfitUsage[3]! },
      { name: "summary", summary: "Show a day's written summary from your NavFit server (the last week); the server writes them by itself", usage: `${summaryUsage[0]!} | ${summaryUsage[1]!} | ${summaryUsage[2]!}` },
      { name: "summary-result", summary: "No longer used here: the server's worker saves the summary", usage: summaryUsage[3]! },
      { name: "workout", summary: "Read-only: list recent workout sessions or the plans, from your NavFit server", usage: `${workoutUsage[0]!} | ${workoutUsage[1]!}` },
      modeCommand,
    ],
    run: (argv) => runNas(argv),
  });

  /** The card's view for a day: the RPCs below share one fetch per day. */
  const view = (day?: string) => nas.card(day ?? today());
  const readable = (got: CardView) => got.state === "live" || got.state === "stale";
  /** A write's problem as plain words; the page shows the message as it is. */
  const plainly = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); } catch (error) { throw new Error(error instanceof Error ? error.message : String(error)); }
  };
  const problem = (error: z.ZodError) => "The request does not match: " + (error.issues[0]?.path.join(".") || "op") + " " + (error.issues[0]?.message ?? "");

  return {
    mode: "nas" as const,
    nas,
    handlers: {
      apple_health_home: async (_input: null, context: Caller): Promise<AppleHealthSnapshot> => {
        onlyBb(context, "Apple Health is private to BB.");
        const got = await view();
        return readable(got) && "apple" in got ? got.apple : null;
      },
      food_day: async (input: { day: string } | null, context: Caller): Promise<FoodDay> => {
        onlyBb(context, "The food log is private to BB.");
        const got = await view(input?.day);
        if (readable(got) && "food" in got && got.food) return got.food;
        throw new Error(got.state === "stale" ? nasWords.unreachable : sourceOf(got).line ?? nasWords.unreachable);
      },
      navfit_workouts: async (_input: null, context: Caller) => {
        onlyBb(context, "The workout log is private to BB.");
        const got = await view();
        return readable(got) && "workouts" in got ? got.workouts : { sessions: [], minutes: {} };
      },
      navfit_summaries: async (_input: null, context: Caller) => {
        onlyBb(context, "The day summaries are private to BB.");
        const got = await view();
        return readable(got) && "summaries" in got ? got.summaries : {};
      },
      navfit_source: async (_input: null, context: Caller): Promise<NavfitSource> => {
        onlyBb(context, "NavFit's source is private to BB.");
        return sourceOf(await view());
      },
      oura_home: async (_input: { timeZone: string } | null, context: Caller) => {
        onlyBb(context, "Oura analytics are available to the BB client.");
        return ouraOf(await view());
      },
      oura_start: async (_input: null, context: Caller): Promise<{ url: string }> => {
        onlyBb(context, "Connect Oura from the BB client.");
        throw new Error("Oura is connected on your NavFit server, not on this Mac.");
      },
      apple_health_import: async (_input: z.infer<typeof appleHealthImport>, context: Caller): Promise<AppleHealthSnapshot> => {
        onlyBb(context, "Import Apple Health from BB.");
        throw new Error("Apple Health reaches your NavFit server from the iPhone app, so BB on this Mac does not import it.");
      },
      // The Food page's actions: the phone's own operations on /health/food. The typed text goes as data in a JSON body.
      food_add: (input: z.infer<typeof navfitMacContract.food_add.input>, context: Caller) => plainly(async () => {
        onlyBb(context, "The food log is private to BB.");
        const parsed = foodRequest.safeParse({ op: "add", text: input.text, ...(input.meal ? { meal: input.meal } : {}), ...(input.at ? { at: input.at } : {}) });
        if (!parsed.success) throw new Error(problem(parsed.error));
        if (parsed.data.op !== "add" || !parsed.data.text) throw new Error("Say what you ate.");
        const body = parsed.data;
        const got = await nas.foodOp({ op: "add", text: body.text, ...(body.meal ? { meal: body.meal } : {}), at: body.at ?? isoWithOffset(new Date()) });
        return { entry: got.entry as Omit<FoodEntry, "threadId"> };
      }),
      food_delete: (input: { id: string }, context: Caller) => plainly(async () => {
        onlyBb(context, "The food log is private to BB.");
        await nas.foodOp({ op: "delete", id: input.id });
        return { ok: true as const };
      }),
      food_goals: (input: z.infer<typeof navfitMacContract.food_goals.input>, context: Caller) => plainly(async () => {
        onlyBb(context, "The food goals is private to BB.");
        const parsed = foodRequest.safeParse({ op: "settings", ...input });
        if (!parsed.success) throw new Error(problem(parsed.error));
        const got = await nas.foodOp(parsed.data as Record<string, unknown>);
        return { settings: got.settings as Record<string, unknown> };
      }),
      navfit_workouts_detail: (_input: null, context: Caller) => plainly(async () => {
        onlyBb(context, "The workout log is private to BB.");
        return macWorkouts(stateFromFeed(await nas.workoutsFeed()), today());
      }),
    },
  };
}
