import assert from "node:assert/strict";
import { test } from "node:test";
import { OTHER_PATHS, buildChecklist, otherPathsOf } from "../widget-check.ts";

const all404 = OTHER_PATHS.map(() => 404);
const ready = { portalOn: true, tokenPresent: true, localStatus: 200, address: "https://w.example.com/now", publicNowStatus: 401, publicOtherStatuses: all404, publicUrlSet: true };
const next = (facts: Parameters<typeof buildChecklist>[0]): string => buildChecklist(facts).lines.at(-1) ?? "";
const withPath = (path: string, status: number | null) => ({ ...ready, publicOtherStatuses: OTHER_PATHS.map((p) => (p === path ? status : 404)) });

test("everything right says the Mac side is ready, and says what it cannot see", () => {
  const list = buildChecklist(ready);
  assert.equal(list.ok, true);
  assert.match(next(ready), /^Mac side ready: among the paths checked, only \/now reached the portal/);
  assert.match(next(ready), /cannot see other hostnames/);
  assert.equal(list.lines.filter((line) => line.startsWith("[x]")).length, 6);
});

test("the first thing wrong is the next step", () => {
  assert.match(next({ ...ready, portalOn: false }), /widgetPortal true/);
  assert.match(next({ ...ready, tokenPresent: false }), /bb duo-layout token --copy/);
  assert.match(next({ ...ready, localStatus: null }), /bb plugin reload duo-layout/);
  assert.match(next({ ...ready, address: undefined }), /--address/);
});

test("a public address that answers without a token is a stop", () => {
  const list = buildChecklist({ ...ready, publicNowStatus: 200 });
  assert.equal(list.ok, false);
  assert.match(next({ ...ready, publicNowStatus: 200 }), /^Next: STOP/);
});

test("the paths bb itself answers are among the paths checked", () => {
  for (const path of ["/", "/api/v1/threads", "/api/v1/plugins", "/api/v1/projects", "/not-the-widget", "/now/x"]) assert.ok((OTHER_PATHS as readonly string[]).includes(path), path);
});

test("a tunnel with /now to the portal and /api to bb is a stop, even when the rest is 404", () => {
  const facts = withPath("/api/v1/threads", 200);
  const list = buildChecklist(facts);
  assert.equal(list.ok, false);
  assert.match(next(facts), /^Next: STOP: \/api\/v1\/threads answers/);
  assert.ok(list.lines.some((line) => line.includes("REACHABLE: /api/v1/threads")));
});

test("any other path that answers with a page, data or a redirect is a stop", () => {
  for (const path of OTHER_PATHS) {
    for (const status of [200, 204, 301, 302]) {
      const facts = withPath(path, status);
      assert.equal(buildChecklist(facts).ok, false, `${path} ${status}`);
      assert.match(next(facts), /^Next: STOP/, `${path} ${status}`);
    }
  }
});

test("a whole host pointed at bb is a stop on every count", () => {
  const facts = { ...ready, publicNowStatus: 200, publicOtherStatuses: OTHER_PATHS.map(() => 200) };
  assert.match(next(facts), /^Next: STOP: \/, \/not-the-widget/);
});

test("other paths that answer something else than 404 are not ready, but are not called reachable", () => {
  const facts = withPath("/", 401);
  assert.equal(buildChecklist(facts).ok, false);
  assert.match(next(facts), /must all answer 404/);
  assert.equal(buildChecklist(withPath("/", null)).ok, false);
  assert.equal(buildChecklist({ ...ready, publicOtherStatuses: [] }).ok, false);
});

test("a 502 points at the portal, and no answer at the address", () => {
  assert.match(next({ ...ready, publicNowStatus: 502 }), /portal is off or unreachable/);
  assert.match(next({ ...ready, publicNowStatus: null }), /127\.0\.0\.1:38990/);
});

test("only an https address that ends in /now is checked", () => {
  assert.deepEqual(otherPathsOf("https://w.example.com/now"), OTHER_PATHS.map((path) => `https://w.example.com${path}`));
  assert.equal(otherPathsOf("http://w.example.com/now"), null);
  assert.equal(otherPathsOf("https://w.example.com/"), null);
  assert.equal(otherPathsOf("https://w.example.com/api/now"), null);
  assert.equal(otherPathsOf("nonsense"), null);
  assert.match(next({ ...ready, address: "http://w.example.com/now" }), /https:\/\/your-address\/now/);
});

test("a missing publicUrl is noted and does not block", () => {
  assert.equal(buildChecklist({ ...ready, publicUrlSet: false }).ok, true);
});
