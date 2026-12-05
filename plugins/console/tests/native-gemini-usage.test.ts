import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createGeminiUsage, geminiReading, geminiWindows, type GeminiReading } from "../server-gemini-usage";
import { createUsageTrend, trendSchema } from "../server-usage-trend";
import { usageOrbs } from "../src/usage-orbs-model";

const NOW = Date.UTC(2026, 10, 26, 19, 17, 43);
const HOUR = 3_600_000;
const USED_RESET = "2026-11-27T00:11:29Z";
/** An untouched allowance reports the time of the reading plus five hours. */
const PLACEHOLDER_RESET = "2026-11-27T00:17:26Z";

const model = (modelId: string, label: string, remainingFraction: number, resetTime: string) => ({ label, modelId, supportsImages: true, quotaInfo: { remainingFraction, resetTime } });
/** Shaped like the Antigravity command line's status reply, with the person taken out. */
const status = (geminiLeft = 0.9716) => ({
  userStatus: {
    name: "Pat Example",
    email: "pat@example.test",
    userTier: { id: "g1-pro-tier", name: "Google AI Pro" },
    planStatus: { planInfo: { planName: "Pro" }, availablePromptCredits: 500 },
    cascadeModelConfigData: {
      clientModelConfigs: [
        model("gemini-4-neon-high", "Gemini 4 Neon (High)", geminiLeft, geminiLeft < 1 ? USED_RESET : PLACEHOLDER_RESET),
        model("gemini-4-neon-low", "Gemini 4 Neon (Low)", geminiLeft, geminiLeft < 1 ? USED_RESET : PLACEHOLDER_RESET),
        model("gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)", geminiLeft, geminiLeft < 1 ? USED_RESET : PLACEHOLDER_RESET),
        model("claude-opus-5-5-high", "Claude Opus 5.5 (High)", 1, PLACEHOLDER_RESET),
        model("claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)", 1, PLACEHOLDER_RESET),
        model("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", 1, PLACEHOLDER_RESET),
        { label: "No quota reported", modelId: "gemini-preview" },
      ],
    },
  },
});

const dirs: string[] = [];
const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

function antigravityDir(logs: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-usage-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "log"));
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(dir, "log", name), text);
  return dir;
}
const startUp = (https: number, http: number) => `I1126 11:11:25.380454      67 server.go:1308] Language server listening on random port at ${https} for HTTPS (gRPC)\nI1126 11:11:25.380707      67 server.go:1316] Language server listening on random port at ${http} for HTTP\n`;

describe("Gemini usage from the Antigravity command line", () => {
  it("shows Gemini models as the main session and each other maker's models as their own window", () => {
    const windows = geminiWindows(status(), NOW);
    expect(windows).toEqual([
      { id: "main", label: "Session", kind: "five-hour", model: null, pct: 2.8, resetsAt: Date.parse(USED_RESET) },
      { id: "maker:claude", label: "Session", kind: "five-hour", model: "Claude models", pct: 0, resetsAt: null },
      { id: "maker:gpt", label: "Session", kind: "five-hour", model: "GPT-OSS 120B", pct: 0, resetsAt: null },
    ]);
  });

  it("keeps no reset for an untouched allowance, whose reset time is only a placeholder", () => {
    const [main] = geminiWindows(status(1), NOW);
    expect(main).toMatchObject({ id: "main", pct: 0, resetsAt: null });
  });

  it("shows the fullest model when models of one maker differ, and names a longer window by its length", () => {
    const reply = status();
    reply.userStatus.cascadeModelConfigData.clientModelConfigs[2] = model("gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)", 0.4, new Date(NOW + 3 * 24 * HOUR).toISOString());
    expect(geminiWindows(reply, NOW)[0]).toMatchObject({ id: "main", label: "Week", kind: "weekly", pct: 60, resetsAt: NOW + 3 * 24 * HOUR });
  });

  it("reads the plan and account, and refuses a reply with no allowance in it", () => {
    expect(geminiReading(status(), NOW)).toMatchObject({ email: "pat@example.test", plan: "Google AI Pro", status: "ok" });
    expect(geminiReading({ userStatus: { email: "pat@example.test" } }, NOW)).toBeNull();
    expect(geminiReading({ code: "unauthenticated" }, NOW)).toBeNull();
  });

  it("asks only a running process, on the plain HTTP port its log names", async () => {
    const dir = antigravityDir({
      "acp-server-20261126_111223-24928.log": startUp(60900, 60901), // newer, already gone
      "acp-server-20261126_111125-22944.log": startUp(60840, 60841),
      "cli-20261126_111416.log": startUp(60950, 60951), // names no process: never asked
    });
    const asked: string[] = [];
    const usage = createGeminiUsage({
      dir,
      now: () => NOW,
      alive: (pid) => pid === 22944,
      fetch: (async (url: string, init?: RequestInit) => {
        asked.push(`${init?.method} ${url}`);
        return new Response(JSON.stringify(status()), { status: 200, headers: { "Content-Type": "application/json" } });
      }) as typeof fetch,
    });
    const reading = await usage.read();
    expect(asked).toEqual(["POST http://127.0.0.1:60841/exa.language_server_pb.LanguageServerService/GetUserStatus"]);
    expect(reading).toMatchObject({ status: "ok", plan: "Google AI Pro" });
    expect(reading?.windows[0]).toMatchObject({ pct: 2.8 });
  });

  it("is silent on a machine with no Antigravity, and reports an error when none is running", async () => {
    const never = (async () => { throw new Error("must not be called"); }) as unknown as typeof fetch;
    expect(await createGeminiUsage({ dir: path.join(os.tmpdir(), "gemini-usage-absent-fixture"), fetch: never }).read()).toBeNull();
    const dir = antigravityDir({ "acp-server-20261126_111125-22944.log": startUp(60840, 60841) });
    expect(await createGeminiUsage({ dir, alive: () => false, fetch: never }).read()).toEqual({ email: null, plan: null, status: "error", windows: [] });
    const refused = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    expect(await createGeminiUsage({ dir, alive: () => true, fetch: refused }).read()).toMatchObject({ status: "error" });
  });
});

describe("Gemini in the usage sampler", () => {
  function fixture() {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    let gemini: GeminiReading | null = geminiReading(status(), NOW);
    const host = createFakePluginHost({ sdk: {
      plugins: { callRpc: async (args) => {
        // The Account Pooler lists its accounts on every pass: a listing must not remove what this machine reads by itself.
        const value = args.method === "provider-usage.v1.listResources" ? { resources: [] } : {};
        return args.outputSchema ? (args.outputSchema as any).parse(value) : (value as never);
      } },
      threads: { list: async () => [] },
    } });
    hosts.push(host);
    const trend = createUsageTrend(host.bb, { cursorUsage: async () => null, geminiUsage: async () => gemini, planLabel: async (_provider, raw) => raw, accountFor: () => null, fleetUsage: async () => ({ readings: [], coverage: [] }) });
    return { trend, gemini(value: GeminiReading | null) { gemini = value; } };
  }

  it("records one Gemini subscription the Usage card can draw", async () => {
    const f = fixture();
    await f.trend.sample();
    const card = trendSchema.parse(await f.trend.card());
    expect(card.machines).toEqual([expect.objectContaining({ key: "gemini:local:gemini", provider: "gemini", harness: "other", label: "pat", plan: "Google AI Pro", freshness: "fresh", allowanceId: "gemini" })]);
    expect(card.accounts).toEqual([expect.objectContaining({ id: "gemini", harness: "other", plan: "Google AI Pro", status: "ok" })]);
    const [orb] = usageOrbs(card);
    expect(orb).toMatchObject({ id: "gemini", brand: "gemini", name: "Gemini", plan: "Google AI Pro", who: "pat", state: "current", period: "session", resetsAt: Date.parse(USED_RESET) });
    expect(orb.left).toBeCloseTo(97.2, 5);
    expect(orb.windows.map((w) => w.label)).toEqual(["Session", "Session · Claude models", "Session · GPT-OSS 120B"]);
  });

  it("keeps the last reading through later passes when Antigravity stops running", async () => {
    const f = fixture();
    await f.trend.sample();
    f.gemini({ email: null, plan: null, status: "error", windows: [] });
    vi.setSystemTime(NOW + 3 * 60_000);
    await f.trend.sample();
    vi.setSystemTime(NOW + 6 * 60_000);
    await f.trend.sample();
    const card = trendSchema.parse(await f.trend.card());
    expect(card.machines).toEqual([expect.objectContaining({ key: "gemini:local:gemini", label: "pat", plan: "Google AI Pro", freshness: "unavailable", observedAt: NOW })]);
    expect(card.accounts).toEqual([expect.objectContaining({ id: "gemini", email: "pat@example.test", plan: "Google AI Pro", status: "error" })]);
    const [orb] = usageOrbs(card);
    expect(orb).toMatchObject({ brand: "gemini", state: "retained" });
    expect(orb.left).toBeCloseTo(97.2, 5);
  });

  it("adds nothing on a machine with no Antigravity", async () => {
    const f = fixture();
    f.gemini(null);
    await f.trend.sample();
    const card = await f.trend.card();
    expect(card.machines).toEqual([]);
    expect(card.accounts).toEqual([]);
  });
});
