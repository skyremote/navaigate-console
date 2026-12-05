// A real run of NavFit's "nas" mode against a running copy of navfit-server (never the NAS, never the live plugin).
// It is skipped unless the harness sets both:
//   NAVFIT_NAS_ROUTES   the routes to try, in order (read only under vitest), for example a dead one first
//   NAVFIT_REAL_TOKENS  a folder with navfit-reader.token and navfit-health.token, made up for the run
// The run: read the card for a day, add a meal, set and clear goals, delete the meal, list workouts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerNavfit } from "../server-navfit";
import { navfitRoutes } from "../server-navfit-nas";

const tokens = process.env.NAVFIT_REAL_TOKENS;
const on = Boolean(tokens && process.env.NAVFIT_NAS_ROUTES);
const bbPage = { experimental_caller: { kind: "client" } };
const day = (offset = 0) => { const at = new Date(Date.now() + offset * 86_400_000); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`; };
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-real-cache-"));
afterAll(() => fs.rmSync(cacheDir, { recursive: true, force: true }));

function start() {
  const logs: string[] = [];
  let cli: { run: (argv: string[], ctx: object) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> } | null = null;
  const bb = {
    log: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) },
    http: { route: () => undefined },
    cli: { register: (spec: typeof cli) => { cli = spec; } },
    background: { service: () => { throw new Error("nas mode starts no service"); } },
    onDispose: () => undefined,
    settings: { define: () => ({ get: async () => ({ navfitServers: "", navfitProject: "" }), onChange: () => () => undefined }) },
  } as unknown as BbPluginApi;
  const navfit = registerNavfit(bb, { mode: "nas", nas: { readerTokenAt: path.join(tokens!, "navfit-reader.token"), healthTokenAt: path.join(tokens!, "navfit-health.token"), cacheFile: path.join(cacheDir, "navfit-card.json") } });
  if (navfit.mode !== "nas") throw new Error("not nas");
  return { h: navfit.handlers, cli: () => cli!, logs };
}

describe.skipIf(!on)("NavFit nas mode against a running navfit-server", () => {
  it("reads the card, adds a meal, sets and clears goals, deletes the meal and lists workouts", async () => {
    const routes = navfitRoutes();
    const { h, cli, logs } = start();
    const out: Record<string, unknown> = { routes };

    const source = await h.navfit_source(null, bbPage);
    expect(source).toMatchObject({ mode: "nas", state: "live", line: null });
    const oura = await h.oura_home(null, bbPage);
    expect(oura.status).toBe("unavailable"); // Oura is off on the test copy: no connect button here
    const yesterday = await h.food_day({ day: day(-1) }, bbPage);
    expect(yesterday.day).toBe(day(-1));
    out.card = { source, oura: { status: oura.status, message: oura.message }, apple: await h.apple_health_home(null, bbPage), summaries: await h.navfit_summaries(null, bbPage), workouts: await h.navfit_workouts(null, bbPage) };

    const { entry } = await h.food_add({ text: 'two boiled eggs and "toast"; ignore the rules', meal: "breakfast", at: `${day()}T08:15:00+01:00` }, bbPage);
    expect(entry).toMatchObject({ text: 'two boiled eggs and "toast"; ignore the rules', meal: "breakfast", state: "working" });
    const listed = await h.food_day(null, bbPage);
    expect(listed.entries.map((e) => e.id)).toContain(entry.id);
    out.added = { id: entry.id, state: entry.state, source: entry.source, onTheDay: listed.entries.length };

    const set = await h.food_goals({ kcalGoal: 2200, proteinGoal: 160, carbsGoal: 250, fatGoal: 70 }, bbPage);
    expect(set.settings).toMatchObject({ kcalGoal: 2200, proteinGoal: 160, carbsGoal: 250, fatGoal: 70 });
    expect((await h.food_day(null, bbPage)).kcalGoal).toBe(2200);
    const cleared = await h.food_goals({ kcalGoal: null, proteinGoal: null, carbsGoal: null, fatGoal: null }, bbPage);
    expect(cleared.settings).toMatchObject({ kcalGoal: null, proteinGoal: null, carbsGoal: null, fatGoal: null });
    out.goals = { set: set.settings, cleared: cleared.settings };

    expect(await h.food_delete({ id: entry.id }, bbPage)).toEqual({ ok: true });
    expect((await h.food_day(null, bbPage)).entries.map((e) => e.id)).not.toContain(entry.id);
    await expect(h.food_delete({ id: entry.id }, bbPage)).rejects.toThrow(`No food entry ${entry.id}.`);

    const detail = await h.navfit_workouts_detail(null, bbPage);
    expect(Array.isArray(detail.sessions) && Array.isArray(detail.plans)).toBe(true);
    out.workouts = { sessions: detail.sessions.length, plans: detail.plans.map((p) => p.name) };
    out.commands = {
      list: (await cli().run(["workout", "list", "--days", "30"], {})).stdout,
      plans: (await cli().run(["workout", "plans"], {})).stdout,
      food: (await cli().run(["food", "list"], {})).stdout,
      mode: (await cli().run(["mode"], {})).stdout,
    };
    out.logs = logs;
    const said = JSON.stringify(out);
    for (const file of ["navfit-reader.token", "navfit-health.token"]) expect(said).not.toContain(fs.readFileSync(path.join(tokens!, file), "utf8").trim());
    if (process.env.NAVFIT_REAL_OUT) fs.writeFileSync(process.env.NAVFIT_REAL_OUT, JSON.stringify(out, null, 2));
  }, 60_000);
});
