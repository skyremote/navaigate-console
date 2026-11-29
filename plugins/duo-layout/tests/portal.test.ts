import assert from "node:assert/strict";
import { test } from "node:test";
import { answer, runPortal, sameToken } from "../portal.ts";

const TOKEN = "a".repeat(64);
const options = { token: () => TOKEN as string | null, feed: async () => ({ ok: true, cooking: 1 }) };
const ask = (over: Partial<{ method: string; url: string; authorization: string }>) =>
  answer({ method: "GET", url: "/now", authorization: `Bearer ${TOKEN}`, ...over }, options);

test("the right token gets the feed", async () => {
  assert.deepEqual(await ask({}), { status: 200, body: { ok: true, cooking: 1 } });
  assert.equal((await ask({ url: "/now?x=1" })).status, 200);
});

test("no token, a wrong token or a near miss gets 401", async () => {
  assert.equal((await ask({ authorization: undefined })).status, 401);
  assert.equal((await ask({ authorization: "Bearer nope" })).status, 401);
  assert.equal((await ask({ authorization: `Bearer ${"a".repeat(63)}b` })).status, 401);
  assert.equal((await ask({ authorization: `Basic ${TOKEN}` })).status, 401);
});

test("every other path is 404, even with the token", async () => {
  for (const url of ["/", "/now/", "/now/x", "/api/v1/threads", "//now", "/NOW", "/now%2f..", ""])
    assert.equal((await ask({ url })).status, 404, url);
});

test("only GET is allowed", async () => {
  for (const method of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS"])
    assert.equal((await ask({ method })).status, 405, method);
});

test("a Mac without a token answers like a wrong token and never builds the feed", async () => {
  let built = 0;
  const reply = await answer(
    { method: "GET", url: "/now", authorization: `Bearer ${TOKEN}` },
    { token: () => null, feed: async () => { built += 1; return {}; } },
  );
  assert.equal(reply.status, 401);
  assert.equal(built, 0);
});

test("a refused request never builds the feed", async () => {
  let built = 0;
  const spy = { token: () => TOKEN as string | null, feed: async () => { built += 1; return {}; } };
  for (const authorization of [undefined, "Bearer nope", "Bearer ", `Basic ${TOKEN}`])
    assert.equal((await answer({ method: "GET", url: "/now", authorization }, spy)).status, 401);
  assert.equal((await answer({ method: "GET", url: "/other", authorization: `Bearer ${TOKEN}` }, spy)).status, 404);
  assert.equal((await answer({ method: "POST", url: "/now", authorization: `Bearer ${TOKEN}` }, spy)).status, 405);
  assert.equal(built, 0);
});

test("a feed failure answers 500 without the reason", async () => {
  const seen: string[] = [];
  const reply = await answer(
    { method: "GET", url: "/now", authorization: `Bearer ${TOKEN}` },
    { token: () => TOKEN, feed: async () => { throw new Error("secret detail"); }, onError: (m) => seen.push(m) },
  );
  assert.equal(reply.status, 500);
  assert.ok(!JSON.stringify(reply.body).includes("secret detail"));
  assert.deepEqual(seen, ["secret detail"]);
});

test("tokens compare by value and length", () => {
  assert.equal(sameToken("abc", "abc"), true);
  assert.equal(sameToken("abc", "abd"), false);
  assert.equal(sameToken("abc", "abcd"), false);
});

test("the real server binds loopback, answers and stops on abort", async () => {
  const stop = new AbortController();
  const port = 38000 + Math.floor(Math.random() * 900);
  const running = runPortal({ port, ...options }, stop.signal);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const good = await fetch(`http://127.0.0.1:${port}/now`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.deepEqual(await good.json(), { ok: true, cooking: 1 });
  assert.equal((await fetch(`http://127.0.0.1:${port}/now`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${port}/anything`, { method: "POST", body: "x" })).status, 404);
  for (const path of ["/%6eow", "/now%3F", "/now/..", "//now", "/now/"])
    assert.equal((await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 404, path);
  stop.abort();
  await running;
  await assert.rejects(fetch(`http://127.0.0.1:${port}/now`));
});
