import assert from "node:assert/strict";
import { test } from "node:test";
import { bearerOf, buildFeed, stateOf, threadUrl, type FeedThread } from "../feed.ts";

const thread = (over: Partial<FeedThread>): FeedThread => ({
  id: "thr_a",
  projectId: "proj_1",
  providerId: "claude-code",
  title: "A chat",
  titleFallback: null,
  status: "idle",
  hasPendingInteraction: false,
  queuedWork: "none",
  activity: { activeBackgroundAgentCount: 0, activeWorkflowCount: 0 },
  visibility: "visible",
  archivedAt: null,
  deletedAt: null,
  updatedAt: 1,
  latestAttentionAt: 1,
  ...over,
});
const options = { base: "https://bb.example.com/", host: "Studio", now: new Date("2026-11-29T01:10:00.000Z") };

test("states follow the sidebar's rule", () => {
  assert.equal(stateOf(thread({ status: "active" })), "cooking");
  assert.equal(stateOf(thread({ activity: { activeWorkflowCount: 1 } })), "cooking");
  assert.equal(stateOf(thread({ hasPendingInteraction: true })), "needs-you");
  assert.equal(stateOf(thread({ status: "error" })), "needs-you");
  assert.equal(stateOf(thread({ queuedWork: "failed" })), "needs-you");
  assert.equal(stateOf(thread({ status: "active", hasPendingInteraction: true })), "cooking");
  assert.equal(stateOf(thread({})), "idle");
});

test("the feed counts, picks the top chat and bounds the list", () => {
  const feed = buildFeed(
    [
      thread({ id: "run_old", status: "active", updatedAt: 5, title: "Older run" }),
      thread({ id: "run_new", status: "active", updatedAt: 9, title: "Newer run", providerId: "codex" }),
      ...[1, 2, 3, 4, 5].map((n) => thread({ id: `need_${n}`, status: "error", latestAttentionAt: n, title: `Need ${n}` })),
      thread({ id: "hidden", status: "active", visibility: "hidden" }),
      thread({ id: "gone", status: "error", archivedAt: 3 }),
      thread({ id: "quiet" }),
    ],
    options,
  );
  assert.equal(feed.cooking, 2);
  assert.equal(feed.needsYou, 5);
  assert.deepEqual(feed.top, {
    title: "Newer run",
    url: "https://bb.example.com/projects/proj_1/threads/run_new",
    provider: "Codex",
    state: "cooking",
  });
  assert.deepEqual(feed.needs.map((item) => item.title), ["Need 5", "Need 4", "Need 3", "Need 2"]);
  assert.equal(feed.updatedAt, "2026-11-29T01:10:00.000Z");
  assert.equal(feed.host, "Studio");
  assert.equal(feed.home, "https://bb.example.com");
});

test("a quiet bb gives zeros and no top chat", () => {
  const feed = buildFeed([thread({})], options);
  assert.deepEqual([feed.cooking, feed.needsYou, feed.top, feed.needs], [0, 0, null, []]);
});

test("titles are one bounded line and never empty", () => {
  const feed = buildFeed(
    [thread({ status: "error", title: null, titleFallback: null }), thread({ id: "b", status: "active", title: `Line one\n${"x".repeat(300)}` })],
    options,
  );
  assert.equal(feed.needs[0]?.title, "Untitled chat");
  assert.equal(feed.top?.title.length, 120);
  assert.ok(!feed.top?.title.includes("\n"));
});

test("no public address means no links", () => {
  assert.equal(threadUrl("", thread({})), "");
  assert.equal(buildFeed([thread({ status: "active" })], { ...options, base: "  " }).top?.url, "");
  assert.equal(buildFeed([], { ...options, base: "  " }).home, "");
});

test("urls and bearer tokens parse safely", () => {
  assert.equal(threadUrl("https://x.dev//", thread({ id: "a/b", projectId: "p q" })), "https://x.dev/projects/p%20q/threads/a%2Fb");
  assert.equal(bearerOf("Bearer abc123"), "abc123");
  assert.equal(bearerOf("bearer   abc123  "), "abc123");
  assert.equal(bearerOf("Basic abc"), null);
  assert.equal(bearerOf(null), null);
});
