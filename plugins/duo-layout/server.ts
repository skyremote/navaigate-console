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
// The phone token lives in ~/.navaigate/health-ingest.token (made by the
// Console's phone upload, or by hand: 32 random bytes as hex, owner-only). This
// plugin only reads that file. It never writes, returns or logs the token.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildFeed, type FeedThread, type NowFeed } from "./feed";
import { PORTAL_PORT, runPortal } from "./portal";

const TOKEN_FILE = path.join(os.homedir(), ".navaigate", "health-ingest.token");
const PAGE = 200;
const MAX_THREADS = 2000;
const CACHE_MS = 20_000;

const TOKEN_CACHE_MS = 60_000;
let tokenCache: { at: number; token: string | null } | null = null;

/** The phone token, or null. Kept in memory for a minute so a flood of requests does not read the disk each time. */
function readToken(): string | null {
  if (tokenCache !== null && Date.now() - tokenCache.at < TOKEN_CACHE_MS) return tokenCache.token;
  let token: string | null = null;
  try {
    const text = fs.readFileSync(TOKEN_FILE, "utf8").trim();
    token = text.length >= 32 ? text : null;
  } catch {
    token = null;
  }
  tokenCache = { at: Date.now(), token };
  return token;
}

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
    summary: "Show what the iPhone widget feed says right now",
    commands: [{ name: "now", summary: "Print the widget feed", usage: "bb duo-layout now [--json]" }],
    async run(argv) {
      const [command] = argv.filter((arg) => arg !== "--json");
      if (command !== "now")
        return { exitCode: command === undefined || command === "help" ? 0 : 1, stdout: "Usage: bb duo-layout now [--json]" };
      const feed = await now();
      if (argv.includes("--json")) return { exitCode: 0, stdout: JSON.stringify(feed) };
      const top = feed.top === null ? "none" : `${feed.top.title} (${feed.top.provider}, ${feed.top.state})`;
      return {
        exitCode: 0,
        stdout: [
          `${feed.cooking} cooking, ${feed.needsYou} need you (${feed.host})`,
          `Top chat: ${top}`,
          `Phone token on this Mac: ${readToken() === null ? "missing" : "present"}`,
          widgetPortal ? `Widget portal: http://127.0.0.1:${port}/now` : "Widget portal: off (switch on with: bb plugin config duo-layout set widgetPortal true)",
        ].join("\n"),
      };
    },
  });
}
