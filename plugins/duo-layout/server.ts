// bb-plugin-duo-layout: backend entry.
//
// The layout itself is all frontend (duo-layout.ts). The backend can also run
// the widget portal (portal.ts), which is off until the "widgetPortal" setting
// is switched on: a web server of its own, on its own loopback port, that
// answers one request for a phone widget:
//
//   GET http://127.0.0.1:<portalPort>/now
//   Authorization: Bearer <the phone token>
//
// The plugin registers no bb.http route, so nothing new is reachable on bb's
// own port.
//
// The phone token lives in ~/.navaigate/health-ingest.token (32 random bytes as
// hex, owner-only). The Console's phone upload makes the same file, so one token
// serves both. This plugin never logs the token and never sends it anywhere. It
// creates the file only when the owner runs `bb duo-layout token`, and shows or
// copies the token only when the owner asks with --show or --copy.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildFeed, type FeedThread, type NowFeed } from "./feed";
import { PORTAL_PORT, runPortal } from "./portal";
import { ensureTokenFile, folderIsLoose, readTokenFile } from "./token";
import { buildChecklist, otherPathsOf, type WidgetFacts } from "./widget-check";

const TOKEN_FILE = path.join(os.homedir(), ".navaigate", "health-ingest.token");
const PAGE = 200;
const MAX_THREADS = 2000;
const CACHE_MS = 20_000;

const TOKEN_CACHE_MS = 60_000;
let tokenCache: { at: number; token: string | null } | null = null;

/** The phone token, or null. Kept in memory for a minute so a flood of requests does not read the disk each time. */
function readToken(): string | null {
  if (tokenCache !== null && Date.now() - tokenCache.at < TOKEN_CACHE_MS) return tokenCache.token;
  const token = readTokenFile(TOKEN_FILE);
  tokenCache = { at: Date.now(), token };
  return token;
}

/** Put text on this Mac's clipboard without printing it. Resolves false when there is no clipboard tool. */
function copyToClipboard(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.platform !== "darwin") {
      resolve(false);
      return;
    }
    const child = spawn("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.end(text);
  });
}

/** An address's HTTP status, or null when it does not answer in time. Sends the token only when given one. */
async function statusOf(address: string, token?: string): Promise<number | null> {
  try {
    const response = await fetch(address, {
      method: "GET",
      redirect: "manual",
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return null;
  }
}

const USAGE = [
  "Usage:",
  "  bb duo-layout widget [--address https://your-address/now]   the phone widget's setup as a checklist, with the next step",
  "  bb duo-layout now [--json]          what the phone widget feed says",
  "  bb duo-layout token                 make the phone token if there is none; says where it is, never shows it",
  "  bb duo-layout token --copy          the same, and puts the token on this Mac's clipboard",
  "  bb duo-layout token --show          the same, and prints the token; anything that records this output, including an agent's chat, keeps it",
].join("\n");

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    publicUrl: {
      type: "string",
      label: "Public bb address",
      description: "Where a tap on the widget opens a chat, for example https://bb.example.com. Empty leaves the links out.",
      default: "",
    },
    hostLabel: {
      type: "string",
      label: "Name of this Mac on the widget",
      description: "Empty uses the Mac's own name.",
      default: "",
    },
    widgetPortal: {
      type: "boolean",
      label: "Run the widget portal",
      description: "Off by default. On: a small web server on 127.0.0.1:38990 answers one request, GET /now with the phone token, for a phone widget.",
      default: false,
    },
  });
  const { publicUrl, hostLabel, widgetPortal } = await settings.get();
  const host = hostLabel.trim() || os.hostname().split(".")[0] || "bb";

  let cached: { at: number; feed: NowFeed } | null = null;

  async function allThreads(): Promise<FeedThread[]> {
    const threads: FeedThread[] = [];
    for (let offset = 0; offset < MAX_THREADS; offset += PAGE) {
      const page = await bb.sdk.threads.list({ archived: false, limit: PAGE, offset });
      threads.push(...page);
      if (page.length < PAGE) break;
    }
    return threads;
  }

  async function now(): Promise<NowFeed> {
    if (cached !== null && Date.now() - cached.at < CACHE_MS) return cached.feed;
    const feed = buildFeed(await allThreads(), { base: publicUrl, host, now: new Date() });
    cached = { at: Date.now(), feed };
    return feed;
  }

  const port = PORTAL_PORT;
  if (widgetPortal) bb.background.service("widget-portal", {
    start: (signal) =>
      runPortal(
        {
          port,
          token: readToken,
          feed: now,
          onError: (message) => bb.log.warn(`now feed failed: ${message}`),
        },
        signal,
      ),
  });

  bb.cli.register({
    name: "duo-layout",
    summary: "The phone widget: what its feed says, and its token",
    commands: [
      { name: "widget", summary: "The phone widget's setup as a checklist", usage: "bb duo-layout widget [--address https://your-address/now]" },
      { name: "now", summary: "Print the widget feed", usage: "bb duo-layout now [--json]" },
      { name: "token", summary: "Make the phone token if missing; copy or show it on request", usage: "bb duo-layout token [--copy|--show]" },
    ],
    async run(argv) {
      const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
      const [command] = argv.filter((arg, index) => !arg.startsWith("--") && argv[index - 1] !== "--address");
      if (command === "widget") {
        const at = argv.indexOf("--address");
        const address = at === -1 ? undefined : (argv[at + 1] ?? "");
        const token = readTokenFile(TOKEN_FILE);
        const facts: WidgetFacts = { portalOn: widgetPortal, tokenPresent: token !== null, address, publicUrlSet: publicUrl.trim() !== "" };
        // The token is sent only to the portal on this Mac, never to the public address.
        if (widgetPortal && token !== null) facts.localStatus = await statusOf(`http://127.0.0.1:${port}/now`, token);
        const others = address === undefined ? null : otherPathsOf(address);
        if (address !== undefined && others !== null) {
          const [now, ...rest] = await Promise.all([statusOf(address.trim()), ...others.map((url) => statusOf(url))]);
          facts.publicNowStatus = now;
          facts.publicOtherStatuses = rest;
        }
        const list = buildChecklist(facts);
        return { exitCode: list.ok ? 0 : 1, stdout: ["The phone widget: setup", "", ...list.lines].join("\n") };
      }
      if (command === "token") {
        let state: string;
        try {
          state = ensureTokenFile(TOKEN_FILE);
        } catch (error) {
          return { exitCode: 1, stderr: `Could not make the phone token: ${error instanceof Error ? error.message : String(error)}` };
        }
        tokenCache = null;
        if (state === "unusable")
          return { exitCode: 1, stderr: `${TOKEN_FILE} is there but holds no usable token (or is a link). Move it away, then run this again.` };
        const token = readTokenFile(TOKEN_FILE);
        const lines = [`Phone token: ${state === "created" ? "made just now" : "already there"}, in ${TOKEN_FILE}`];
        if (folderIsLoose(TOKEN_FILE))
          lines.push(`Warning: other users of this computer can write in ${path.dirname(TOKEN_FILE)}. Run: chmod 700 "${path.dirname(TOKEN_FILE)}"`);
        if (token !== null && flags.has("--copy")) {
          lines.push(
            (await copyToClipboard(token))
              ? "Copied to this Mac's clipboard. Paste it into the phone app. It is not shown here."
              : "This computer has no clipboard tool this command knows. Use --show instead.",
          );
        } else if (token !== null && flags.has("--show")) lines.push(token);
        else lines.push("Add --copy to put it on this Mac's clipboard, or --show to print it.");
        return { exitCode: 0, stdout: lines.join("\n") };
      }
      if (command !== "now")
        return { exitCode: command === undefined || command === "help" ? 0 : 1, stdout: USAGE };
      const feed = await now();
      if (flags.has("--json")) return { exitCode: 0, stdout: JSON.stringify(feed) };
      const top = feed.top === null ? "none" : `${feed.top.title} (${feed.top.provider}, ${feed.top.state})`;
      return {
        exitCode: 0,
        stdout: [
          `${feed.cooking} cooking, ${feed.needsYou} need you (${feed.host})`,
          `Top chat: ${top}`,
          `Phone token on this Mac: ${readToken() === null ? "missing (make one with: bb duo-layout token)" : "present"}`,
          widgetPortal ? `Widget portal: http://127.0.0.1:${port}/now` : "Widget portal: off (switch on with: bb plugin config duo-layout set widgetPortal true)",
        ].join("\n"),
      };
    },
  });
}
