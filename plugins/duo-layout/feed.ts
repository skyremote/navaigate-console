// The "now" feed for a phone widget: how many chats work, how many need you,
// and the top chat. Pure, so it can be tested without bb.

export interface FeedThread {
  id: string;
  projectId: string;
  providerId: string;
  title: string | null;
  titleFallback: string | null;
  status: string;
  hasPendingInteraction: boolean;
  queuedWork?: string;
  activity?: Record<string, number>;
  visibility?: string;
  archivedAt?: number | null;
  deletedAt?: number | null;
  updatedAt: number;
  latestAttentionAt?: number;
}

export type FeedState = "cooking" | "needs-you" | "idle";

export interface FeedItem {
  title: string;
  url: string;
}

export interface NowFeed {
  ok: true;
  updatedAt: string;
  host: string;
  cooking: number;
  needsYou: number;
  top: (FeedItem & { provider: string; state: FeedState }) | null;
  needs: FeedItem[];
  /** bb's own public address, or "" when none is set. A tap on the widget opens it when there is no chat to open. */
  home: string;
}

const BUSY = new Set(["active", "starting", "stopping"]);
const PROVIDERS: Record<string, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  pi: "Pi",
  acp: "Agent",
};

/** The same rule the Console sidebar uses for its "cooking" and "need you" counts. */
export function stateOf(thread: FeedThread): FeedState {
  const background = Object.values(thread.activity ?? {}).reduce(
    (sum, count) => sum + (Number.isFinite(count) ? count : 0),
    0,
  );
  if (BUSY.has(thread.status) || background > 0) return "cooking";
  if (thread.hasPendingInteraction || thread.status === "error" || thread.queuedWork === "failed")
    return "needs-you";
  return "idle";
}

export function providerName(providerId: string): string {
  return PROVIDERS[providerId] ?? providerId;
}

function titleOf(thread: FeedThread): string {
  const title = (thread.title ?? thread.titleFallback ?? "").trim();
  // Titles go to a lock screen: one line, bounded.
  return (title === "" ? "Untitled chat" : title).replace(/\s+/g, " ").slice(0, 120);
}

/** A link to the chat on the public bb address, or "" when no address is set. */
export function threadUrl(base: string, thread: FeedThread): string {
  if (base.trim() === "") return "";
  return `${base.replace(/\/+$/, "")}/projects/${encodeURIComponent(thread.projectId)}/threads/${encodeURIComponent(thread.id)}`;
}

export function buildFeed(
  threads: readonly FeedThread[],
  options: { base: string; host: string; now: Date },
): NowFeed {
  const live = threads.filter(
    (thread) => thread.visibility !== "hidden" && !thread.archivedAt && !thread.deletedAt,
  );
  const cooking = live
    .filter((thread) => stateOf(thread) === "cooking")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const needs = live
    .filter((thread) => stateOf(thread) === "needs-you")
    .sort((a, b) => (b.latestAttentionAt ?? b.updatedAt) - (a.latestAttentionAt ?? a.updatedAt));
  const first = cooking[0] ?? needs[0] ?? null;
  const item = (thread: FeedThread): FeedItem => ({
    title: titleOf(thread),
    url: threadUrl(options.base, thread),
  });
  return {
    ok: true,
    updatedAt: options.now.toISOString(),
    host: options.host,
    cooking: cooking.length,
    needsYou: needs.length,
    top:
      first === null
        ? null
        : { ...item(first), provider: providerName(first.providerId), state: stateOf(first) },
    needs: needs.slice(0, 4).map(item),
    home: options.base.trim().replace(/\/+$/, ""),
  };
}

/** Read the bearer token out of an Authorization header, or null. */
export function bearerOf(header: string | null | undefined): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1] ?? null;
}
