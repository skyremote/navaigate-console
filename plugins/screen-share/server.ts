// bb-plugin-screen-share backend. Owns the one shared on/off flag so every bb
// window and remote client (desktop, or a phone viewing bb remotely) masks together.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { DEFAULT_COMPANIES, DEFAULT_KNOWN_NAMES, parseList } from "./detect";
import { DEFAULT_MY_ADDRESSES, harvestMailNames } from "./mailnames";

export const stateSchema = z.object({
  enabled: z.boolean(),
  updatedAt: z.number(),
  source: z.string(),
});
export type ScreenShareState = z.infer<typeof stateSchema>;

export const mailNamesSchema = z.object({
  names: z.array(z.string()),
  parts: z.array(z.string()),
  updatedAt: z.number(),
  source: z.string(),
  error: z.string().optional(),
});
export type MailNames = z.infer<typeof mailNamesSchema>;
const EMPTY_MAIL: MailNames = { names: [], parts: [], updatedAt: 0, source: "none" };
/** Realtime channel for the people learned from Mail. */
export const MAIL_CHANNEL = "mail-names";
const MAIL_KEY = "mailNames";
const DAY = 24 * 60 * 60 * 1000;
/** Returned, without reading Mail, while "Hide everyone I email" is off. */
export const MAIL_OFF = '"Hide everyone I email" is off, so Apple Mail was not read. Switch it on first.';

export const rpcContract = defineRpcContract({
  mail_names_get: { input: z.null(), output: mailNamesSchema },
  mail_names_refresh: { input: z.null(), output: mailNamesSchema },
  state_get: { input: z.null(), output: stateSchema },
  state_set: {
    input: z.object({ enabled: z.boolean(), source: z.string().max(40).optional() }),
    output: stateSchema,
  },
  open_panel: {
    input: z.object({ threadId: z.string().regex(/^thr_[a-zA-Z0-9_-]+$/), windowId: z.string().min(4).max(64) }),
    output: z.object({ ok: z.boolean() }),
  },
});

/** Realtime channel every client listens on; payload is the full state. */
export const STATE_CHANNEL = "state";
const KEY = "state";

/** Parse "/screenshare", "/screen-share on", "/screen share off" typed into any composer. */
export function parseSlash(text: string): "toggle" | "on" | "off" | null {
  const m = /^\s*\/screen[\s-]?share(?:\s+(on|off))?\s*$/i.exec(text);
  if (!m) return null;
  const arg = m[1]?.toLowerCase();
  return arg === "on" ? "on" : arg === "off" ? "off" : "toggle";
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    knownNames: {
      type: "string",
      label: "Always hide these people",
      description: "One per line or comma separated. Full names or first names.",
      experimental_multiline: true,
      default: DEFAULT_KNOWN_NAMES.join("\n"),
    },
    companies: {
      type: "string",
      label: "Company names",
      description: "Never treated as people. Hidden only when 'Hide company names' is on.",
      experimental_multiline: true,
      default: DEFAULT_COMPANIES.join("\n"),
    },
    maskCompanies: {
      type: "boolean",
      label: "Hide company names",
      description: "Off by default: companies stay readable, people do not.",
      default: false,
    },
    aggressiveNames: {
      type: "boolean",
      label: "Hide any capitalised pair of words",
      description:
        "Catches names not in the first-name list. Headings and buttons are spared. Over-masking is safer than under-masking on a shared screen.",
      default: true,
    },
    hideMailContacts: {
      type: "boolean",
      label: "Hide everyone I email",
      description:
        "Learns the names of everyone you have written to, or replied to, from Apple Mail on this Mac and hides them. Refreshed daily. Newsletters and notifications are left out because you never write back to them. Off until you switch it on; it needs Full Disk Access for bb.",
      default: false,
    },
    myAddresses: {
      type: "string",
      label: "My email addresses",
      description:
        "Optional. Your own addresses, so Mail can tell what you sent. One per line. Left empty, the address that receives the most mail is taken as yours.",
      experimental_multiline: true,
      default: DEFAULT_MY_ADDRESSES.join("\n"),
    },
    myName: {
      type: "string",
      label: "My name",
      description: "Optional. Your own name as Mail shows it, so it is not added to the people learned from Mail. One per line for several spellings.",
      experimental_multiline: true,
      default: "",
    },
    maskPercentages: {
      type: "boolean",
      label: "Hide percentages",
      description: "Equity splits, commission, margins and discounts (20%, 2.5 per cent). Also hides harmless ones such as benchmark figures.",
      default: true,
    },
  });

  async function read(): Promise<ScreenShareState> {
    const stored = await bb.storage.kv.get<ScreenShareState>(KEY);
    const parsed = stateSchema.safeParse(stored);
    return parsed.success ? parsed.data : { enabled: false, updatedAt: 0, source: "default" };
  }
  async function write(enabled: boolean, source: string): Promise<ScreenShareState> {
    const next: ScreenShareState = { enabled, updatedAt: Date.now(), source };
    await bb.storage.kv.set(KEY, next);
    bb.realtime.publish(STATE_CHANNEL, next);
    bb.log.info(`screen-share mode ${enabled ? "on" : "off"} (${source})`);
    return next;
  }

  async function readMail(): Promise<MailNames> {
    const parsed = mailNamesSchema.safeParse(await bb.storage.kv.get<MailNames>(MAIL_KEY));
    return parsed.success ? parsed.data : EMPTY_MAIL;
  }
  let refreshing: Promise<MailNames> | null = null;
  /**
   * The only way Apple Mail is ever read. Every caller (schedule, panel button, RPC, CLI) goes
   * through here, and Mail stays closed unless "Hide everyone I email" is switched on. Settings
   * that fail to load count as off.
   */
  async function refreshMail(): Promise<MailNames> {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const values = await settings.get().catch(() => null);
      if (values?.hideMailContacts !== true) {
        const previous = await readMail();
        return { ...previous, error: MAIL_OFF };
      }
      const mine = parseList(values?.myAddresses);
      const result = await harvestMailNames(mine.length > 0 ? mine : DEFAULT_MY_ADDRESSES, parseList(values?.myName));
      if (result.error) {
        // Keep the last good list; record the error so the panel can show it.
        const previous = await readMail();
        const kept = { ...previous, error: result.error, updatedAt: previous.updatedAt };
        await bb.storage.kv.set(MAIL_KEY, kept);
        bb.log.warn(`mail names: ${result.error}`);
        bb.realtime.publish(MAIL_CHANNEL, kept);
        return kept;
      }
      await bb.storage.kv.set(MAIL_KEY, result);
      bb.realtime.publish(MAIL_CHANNEL, result);
      bb.log.info(`mail names: learned ${result.names.length} people (${result.parts.length} distinctive names)`);
      return result;
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }
  async function refreshIfStale() {
    // Mail is only read on a schedule while "Hide everyone I email" is on.
    const values = await settings.get().catch(() => null);
    if (values?.hideMailContacts !== true) return;
    const current = await readMail();
    if (Date.now() - current.updatedAt > DAY - 60_000) await refreshMail();
  }
  setTimeout(() => void refreshIfStale().catch(() => undefined), 5_000);
  const timer = setInterval(() => void refreshIfStale().catch(() => undefined), 60 * 60 * 1000);
  (timer as { unref?: () => void }).unref?.();

  bb.rpc.register(rpcContract, {
    mail_names_get: () => readMail(),
    mail_names_refresh: () => refreshMail(),
    open_panel: async ({ threadId, windowId }) => {
      bb.realtime.publish("open-panel", { threadId, windowId });
      return { ok: true };
    },
    state_get: () => read(),
    state_set: ({ enabled, source }) => write(enabled, source ?? "app"),
  });

  // "/screenshare" typed as a message toggles the mode and never reaches the model.
  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    if (ctx.initiator !== "user") return { action: "proceed" };
    const command = parseSlash(ctx.input.text);
    if (command === null) return { action: "proceed" };
    const current = await read();
    const enabled = command === "toggle" ? !current.enabled : command === "on";
    await write(enabled, "slash");
    return {
      action: "reject",
      message: enabled
        ? "Screen-share mode is on. Names, emails, phone numbers and amounts are hidden on every screen. Nothing was sent to the agent."
        : "Screen-share mode is off. Nothing was sent to the agent.",
    };
  });

  const usage = [
    "Usage:",
    "  bb screen-share on",
    "  bb screen-share off",
    "  bb screen-share status [--json]",
    "  bb screen-share learn [--json]   re-read Apple Mail now",
    "  bb screen-share people [--json]  list the people learned from Mail",
  ].join("\n");
  bb.cli.register({
    name: "screen-share",
    summary: "Hide names, contact details, money, account numbers, keys and addresses on every bb screen",
    commands: [
      { name: "on", summary: "Turn screen-share mode on", usage: "bb screen-share on" },
      { name: "off", summary: "Turn screen-share mode off", usage: "bb screen-share off" },
      { name: "status", summary: "Show whether screen-share mode is on", usage: "bb screen-share status [--json]" },
      { name: "learn", summary: "Re-read Apple Mail now and hide everyone you correspond with", usage: "bb screen-share learn [--json]" },
      { name: "people", summary: "List the people learned from Mail", usage: "bb screen-share people [--json]" },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command] = argv.filter((a) => a !== "--json");
      const say = (s: ScreenShareState) => ({
        exitCode: 0,
        stdout: json ? JSON.stringify(s) : `Screen-share mode is ${s.enabled ? "on" : "off"}.`,
      });
      switch (command) {
        case "on":
          return say(await write(true, "cli"));
        case "off":
          return say(await write(false, "cli"));
        case "status":
          return say(await read());
        case "learn":
        case "people": {
          const m = command === "learn" ? await refreshMail() : await readMail();
          if (json) return { exitCode: m.error && m.names.length === 0 ? 1 : 0, stdout: JSON.stringify(m) };
          const when = m.updatedAt ? new Date(m.updatedAt).toISOString().slice(0, 16).replace("T", " ") : "never";
          const head = `${m.names.length} people learned from Apple Mail (updated ${when})${m.error ? `\nLast refresh failed: ${m.error}` : ""}`;
          return { exitCode: 0, stdout: command === "people" ? `${head}\n${m.names.join("\n")}` : head };
        }
        case undefined:
        case "help":
        case "--help":
          return { exitCode: 0, stdout: usage };
      }
      return { exitCode: 1, stderr: usage };
    },
  });
}
