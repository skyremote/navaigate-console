// The whole plugin server loads in both NavFit modes on the SDK's fake host, which checks every registration the
// way bb does (a CLI command bb refuses made a reload fail on 29 Nov and left an orphaned food sweeper running).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";

let home: string;
const realHome = process.env.HOME;
const realProfile = process.env.NAVAIGATE_CONSOLE_PROFILE;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "navfit-load-")); process.env.HOME = home; });
afterEach(() => { process.env.HOME = realHome; process.env.NAVAIGATE_CONSOLE_PROFILE = realProfile; vi.useRealTimers(); fs.rmSync(home, { recursive: true, force: true }); });

/** The fixture profile with BB Health ticked or not (it is off by default). */
function profileWith(health: boolean) {
  const profile = JSON.parse(fs.readFileSync(realProfile!, "utf8"));
  profile.features = { ...(profile.features ?? {}), picks: { ...(profile.features?.picks ?? {}), "EXTRA-AP": health } };
  const file = path.join(home, "profile.json");
  fs.writeFileSync(file, JSON.stringify(profile));
  process.env.NAVAIGATE_CONSOLE_PROFILE = file;
}

const navfitRoutes = ["/health/ingest", "/health/now", "/health/days", "/health/food", "/health/workouts", "/oura/callback"];

describe("the plugin server with NavFit", () => {
  it.each(["local", "nas"] as const)("loads in %s mode with every registration accepted", async (mode) => {
    profileWith(true);
    if (mode === "nas") {
      fs.mkdirSync(path.join(home, ".config", "navaigate"), { recursive: true });
      fs.writeFileSync(path.join(home, ".config", "navaigate", "navfit-mode.json"), '{"mode":"nas"}');
    }
    vi.useFakeTimers({ toFake: ["setInterval"] });
    const host = createFakePluginHost({ pluginId: "navaigate-skin" });
    await plugin(host.bb);
    // No NavFit interval at load in either mode: they start only from the service, after a committed load.
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    const reg = host.harness.inspection.registrations;
    for (const name of ["oura_home", "apple_health_home", "food_day", "navfit_summaries", "navfit_workouts", "navfit_source", "food_add", "food_delete", "food_goals", "navfit_workouts_detail", "oura_start", "apple_health_import"]) expect(reg.rpcMethods).toContain(name);
    const paths = reg.httpRoutes.map((route) => (route as { path: string }).path);
    for (const where of navfitRoutes) expect(paths.some((p) => p.endsWith(where))).toBe(true);
    const services = reg.services.map((service) => (service as { name: string }).name);
    expect(services.includes("navfit-timers")).toBe(mode === "local");
    expect(JSON.stringify(reg.cli)).toContain('"mode"');
    expect(fs.existsSync(path.join(home, ".config", "navaigate", "food-log.json"))).toBe(false);
    if (mode === "nas") expect(fs.existsSync(path.join(home, ".navaigate"))).toBe(false);
    await host.harness.lifecycle.dispose();
  });

  it("registers no NavFit route, service, command or file while BB Health is unticked (the default)", async () => {
    profileWith(false);
    const host = createFakePluginHost({ pluginId: "navaigate-skin" });
    await plugin(host.bb);
    const reg = host.harness.inspection.registrations;
    expect(reg.rpcMethods).toContain("oura_home");
    const paths = reg.httpRoutes.map((route) => (route as { path: string }).path);
    for (const where of navfitRoutes) expect(paths.some((p) => p.endsWith(where))).toBe(false);
    expect(reg.services.map((service) => (service as { name: string }).name)).not.toContain("navfit-timers");
    expect(JSON.stringify(reg.cli)).not.toContain('"navfit"');
    expect(fs.existsSync(path.join(home, ".navaigate"))).toBe(false);
    await host.harness.lifecycle.dispose();
  });
});
