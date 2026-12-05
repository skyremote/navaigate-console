// Gemini: what is left of a Google AI plan, as the Antigravity command line
// reports it. While `antigravity acp` runs (bb starts it for an Antigravity
// chat) it serves its own status on a local port with no token; the log it
// writes names that port. Nothing here signs in, calls Google, or starts
// Antigravity: with no live process the last reading is kept.
//
// The plan gives each group of models its own allowance that opens on first
// use and resets five hours later. An untouched allowance reports "now plus
// five hours" as its reset, so a reset is only kept once something is used.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { UsageReadingWindow } from "./server-usage-fleet";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The Setup tick for the Gemini row on the usage cards. */
export const GEMINI_USAGE_FEATURE = "EXTRA-AQ";

export type GeminiReading = { email: string | null; plan: string | null; status: "ok" | "error"; windows: UsageReadingWindow[] };

const statusSchema = z
  .object({
    userStatus: z
      .object({
        email: z.string().nullable().optional(),
        userTier: z.object({ name: z.string().nullable().optional() }).passthrough().nullable().optional(),
        planStatus: z.object({ planInfo: z.object({ planName: z.string().nullable().optional() }).passthrough().nullable().optional() }).passthrough().nullable().optional(),
        cascadeModelConfigData: z
          .object({
            clientModelConfigs: z
              .array(
                z
                  .object({
                    label: z.string().optional(),
                    modelId: z.string().optional(),
                    quotaInfo: z.object({ remainingFraction: z.number().optional(), resetTime: z.string().optional() }).passthrough().nullable().optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type GeminiStatus = z.infer<typeof statusSchema>;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** "Gemini 3.8 Flash (High)" is the family "Gemini 3.8 Flash". */
const family = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, "").trim();

type Pool = { used: number; resetsAt: number | null; name: string };

/**
 * The plan's windows: Gemini models first, with no model name, so it is the
 * level the sphere shows; then one window for each other maker's models
 * (Antigravity also serves Claude and open models, each on its own allowance).
 * Where models of one maker differ, the fullest one is shown.
 */
export function geminiWindows(status: GeminiStatus, now: number): UsageReadingWindow[] {
  const pools = new Map<string, Pool>();
  for (const config of status.userStatus.cascadeModelConfigData?.clientModelConfigs ?? []) {
    const left = config.quotaInfo?.remainingFraction;
    const name = config.modelId ?? config.label ?? "";
    if (typeof left !== "number" || !Number.isFinite(left) || !name) continue;
    const maker = name.toLowerCase().split(/[-\s]/)[0];
    const used = clamp((1 - left) * 100, 0, 100);
    const reset = config.quotaInfo?.resetTime ? Date.parse(config.quotaInfo.resetTime) : NaN;
    const resetsAt = used > 0 && Number.isFinite(reset) && reset > now ? reset : null;
    const pool = pools.get(maker);
    if (!pool || used > pool.used) pools.set(maker, { used, resetsAt, name: family(config.label ?? name) });
  }
  if (pools.size === 0) return [];
  const main = pools.has("gemini") ? "gemini" : [...pools].sort((a, b) => b[1].used - a[1].used)[0][0];
  const kindOf = (pool: Pool) => (pool.resetsAt === null || pool.resetsAt - now <= 5 * HOUR + 10 * MIN ? "five-hour" : pool.resetsAt - now <= 24 * HOUR + 10 * MIN ? "daily" : "weekly");
  const windowOf = (maker: string, pool: Pool): UsageReadingWindow => {
    const kind = kindOf(pool);
    const model = maker === main ? null : maker === "claude" ? "Claude models" : pool.name;
    return { id: maker === main ? "main" : `maker:${maker}`, label: kind === "five-hour" ? "Session" : kind === "daily" ? "Day" : "Week", kind, model, pct: Math.round(pool.used * 10) / 10, resetsAt: pool.resetsAt };
  };
  return [windowOf(main, pools.get(main)!), ...[...pools].filter(([maker]) => maker !== main).sort(([a], [b]) => a.localeCompare(b)).map(([maker, pool]) => windowOf(maker, pool))];
}

export function geminiReading(raw: unknown, now: number): GeminiReading | null {
  const parsed = statusSchema.safeParse(raw);
  if (!parsed.success) return null;
  const windows = geminiWindows(parsed.data, now);
  if (windows.length === 0) return null;
  const user = parsed.data.userStatus;
  const tier = user.userTier?.name ?? user.planStatus?.planInfo?.planName ?? null;
  return { email: user.email ?? null, plan: tier, status: "ok", windows };
}

type Options = {
  /** The Antigravity command line's folder; its absence means this machine has no Antigravity. */
  dir?: string;
  alive?(pid: number): boolean;
  fetch?: typeof fetch;
  now?(): number;
};

const LOG = /^acp-server-\d{8}_\d{6}-(\d+)\.log$/;
const PORT = /Language server listening on random port at (\d+) for HTTP\b/;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function createGeminiUsage(options: Options = {}) {
  const dir = options.dir ?? path.join(os.homedir(), ".gemini", "antigravity-cli");
  const alive = options.alive ?? processAlive;
  const call = options.fetch ?? fetch;
  const clock = options.now ?? Date.now;

  /** Local status ports of the Antigravity processes still running, newest first. */
  async function ports(): Promise<number[]> {
    const logs = path.join(dir, "log");
    const names = (await fs.promises.readdir(logs).catch(() => [] as string[])).filter((name) => LOG.test(name)).sort().reverse().slice(0, 12);
    const out: number[] = [];
    for (const name of names) {
      const pid = Number(LOG.exec(name)?.[1]);
      if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) continue;
      // The port line is written at start-up: the head of the log is enough.
      const handle = await fs.promises.open(path.join(logs, name), "r").catch(() => null);
      if (!handle) continue;
      try {
        const head = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        const port = Number(PORT.exec(head.subarray(0, bytesRead).toString("utf8"))?.[1]);
        if (Number.isInteger(port) && port > 0 && port < 65536) out.push(port);
      } finally {
        await handle.close();
      }
    }
    return out;
  }

  /** null: no Antigravity on this machine. "error": it is installed, and no running process answered. */
  async function read(): Promise<GeminiReading | null> {
    if (!fs.existsSync(dir)) return null;
    for (const port of await ports()) {
      try {
        const r = await call(`http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/GetUserStatus`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000) });
        if (!r.ok) continue;
        const reading = geminiReading(await r.json(), clock());
        if (reading) return reading;
      } catch {
        /* a port that has closed, or one another program took: try the next */
      }
    }
    return { email: null, plan: null, status: "error", windows: [] };
  }

  return { read };
}
