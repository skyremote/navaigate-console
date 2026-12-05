// Checks for server-daily-brief.ts. The first 14 come from the Home card this plugin grew out
// of; the rest cover what moved into the plugin (checking and saving a brief,
// and the progress reports the skill sends through `bb daily-brief`).
//   npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createDailyBrief, readLatest, withTasks } from "../server-daily-brief.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "brief-"));
const brief = (date: string, ids: string[]) => ({
  date,
  generatedAt: `${date}T08:00:00-08:00`,
  items: ids.map((id) => ({ id, group: "Today", title: `Item ${id}`, options: [{ label: "Draft", text: "Draft a reply." }] })),
});
const put = (dir: string, date: string, body: unknown) => fs.writeFileSync(path.join(dir, `${date}.json`), typeof body === "string" ? body : JSON.stringify(body));

/** A stand-in for the to-do engine: keys T-1, T-2, ... in the order added. */
function fakeTodo() {
  const tasks: Array<{ id: string; key: string; status: "todo" | "done"; threads: [] }> = [];
  return {
    tasks,
    list: async () => tasks,
    add: async (input: { titles: string[] }) => input.titles.map(() => {
      const n = tasks.length + 1;
      tasks.push({ id: `id${n}`, key: `T-${n}`, status: "todo", threads: [] });
      return `T-${n}`;
    }),
  };
}
function fakeKv() {
  const store = new Map<string, unknown>();
  return { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v) };
}

test("a missing folder or an empty one is no brief, not an error", () => {
  assert.deepEqual(readLatest(path.join(tmp(), "nope")), { brief: null, error: null });
  assert.deepEqual(readLatest(tmp()), { brief: null, error: null });
});

test("reads the newest dated file and fills the optional fields", () => {
  const dir = tmp();
  put(dir, "2026-11-23", brief("2026-11-23", ["a"]));
  put(dir, "2026-11-24", brief("2026-11-24", ["b"]));
  fs.writeFileSync(path.join(dir, "notes.json"), "{}");
  const { brief: b, error } = readLatest(dir);
  assert.equal(error, null);
  assert.equal(b?.date, "2026-11-24");
  assert.equal(b?.items[0]?.kind, "do");
  assert.equal(b?.items[0]?.link, null);
  assert.deepEqual(b?.meetings, []);
});

test("a file in the wrong shape is reported, not shown", () => {
  const dir = tmp();
  put(dir, "2026-11-24", { date: "2026-11-24", generatedAt: "x", items: [{ id: "a", group: "Later", title: "t" }] });
  const got = readLatest(dir);
  assert.equal(got.brief, null);
  assert.match(got.error ?? "", /2026-11-24\.json is not in the brief's shape: items\.0\.group/);
  put(dir, "2026-11-25", "{not json");
  assert.match(readLatest(dir).error ?? "", /could not be read/);
});

test("makes one to-do item per brief item, once", async () => {
  const dir = tmp();
  put(dir, "2026-11-24", brief("2026-11-24", ["a", "b"]));
  const todo = fakeTodo();
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir);
  const project = { id: "proj_1", name: "work" };
  const first = await engine.today(project);
  assert.deepEqual(first.brief?.items.map((i) => i.task?.key), ["T-1", "T-2"]);
  await engine.today(project);
  assert.equal(todo.tasks.length, 2);
  // The next day carries "b" forward and adds "c": only "c" is new.
  put(dir, "2026-11-25", brief("2026-11-25", ["b", "c"]));
  const next = await engine.today(project);
  assert.deepEqual(next.brief?.items.map((i) => i.task?.key), ["T-2", "T-3"]);
  assert.equal(todo.tasks.length, 3);
});

test("two reads at once do not add the same items twice", async () => {
  const dir = tmp();
  put(dir, "2026-11-24", brief("2026-11-24", ["a"]));
  const todo = fakeTodo();
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir);
  await Promise.all([engine.today({ id: "p", name: "work" }), engine.today({ id: "p", name: "work" })]);
  assert.equal(todo.tasks.length, 1);
});

test("without a project it reads the brief and makes nothing", async () => {
  const dir = tmp();
  put(dir, "2026-11-24", brief("2026-11-24", ["a"]));
  const todo = fakeTodo();
  const got = await createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir).today(null);
  assert.equal(todo.tasks.length, 0);
  assert.equal(got.brief?.items[0]?.task, null);
  assert.equal(got.brief?.items[0]?.gone, false);
});

test("an item whose to-do was deleted is marked gone", () => {
  const b = readLatestOf(brief("2026-11-24", ["a", "b"]));
  const view = withTasks(b, { a: "T-1", b: "T-2" }, [{ id: "id2", key: "T-2", status: "in_review", threads: [] }]);
  assert.equal(view.items[0]?.gone, true);
  assert.equal(view.items[1]?.task?.status, "in_review");
  // An empty list means the to-do store was unavailable, so nothing is hidden.
  assert.equal(withTasks(b, { a: "T-1" }, []).items[0]?.gone, false);
});

function readLatestOf(body: ReturnType<typeof brief>) {
  const dir = tmp();
  put(dir, body.date, body);
  const got = readLatest(dir);
  assert.ok(got.brief);
  return got.brief;
}

/* ---------- A run in progress ---------- */
import { percentOf } from "../server-daily-brief.ts";

const steps = (states: string[]) => states.map((state, n) => ({ id: `s${n}`, label: `Step ${n}`, state, note: null }));
const putProgress = (dir: string, startedAt: number, state: string, states: string[]) =>
  fs.writeFileSync(path.join(dir, "progress.json"), JSON.stringify({ startedAt: new Date(startedAt).toISOString(), state, note: state === "failed" ? "Email and calendar both failed." : null, steps: steps(states) }));
function fakeThreads(status: string) {
  const deleted: string[] = [];
  return { deleted, get: async () => ({ status }), delete: async (i: { threadId: string }) => void deleted.push(i.threadId) };
}
const T0 = 1_800_000_000_000;
function runEngine(status = "active") {
  const dir = tmp();
  const threads = fakeThreads(status);
  let clock = T0;
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, fakeTodo(), dir, threads, () => clock);
  return { dir, threads, engine, at: (ms: number) => void (clock = T0 + ms) };
}

test("a step under way counts as half", () => {
  assert.equal(percentOf(steps(["done", "failed", "working", "waiting"]) as never), 63);
  assert.equal(percentOf([]), 0);
});

test("with no run there is nothing to show", async () => {
  assert.equal((await runEngine().engine.progress()).phase, "idle");
});

test("shows the skill's steps while it runs, and ignores an earlier run's file", async () => {
  const r = runEngine();
  putProgress(r.dir, T0 - 3_600_000, "running", ["done", "done"]);
  await r.engine.runStart("thr_1");
  assert.equal(fs.existsSync(path.join(r.dir, "progress.json")), false);
  assert.deepEqual(await r.engine.progress(), { phase: "running", threadId: "thr_1", percent: 0, steps: [], note: null });
  putProgress(r.dir, T0 + 5_000, "running", ["done", "working", "waiting", "waiting"]);
  const p = await r.engine.progress();
  assert.equal(p.phase, "running");
  assert.equal(p.percent, 38);
  assert.equal(p.steps[1]?.state, "working");
});

test("when the skill reports done, the run ends and its chat is deleted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = runEngine();
  await r.engine.runStart("thr_1");
  putProgress(r.dir, T0 + 5_000, "done", ["done", "done"]);
  const p = await r.engine.progress();
  assert.equal(p.phase, "done");
  assert.equal(p.percent, 100);
  assert.deepEqual(r.threads.deleted, []);
  t.mock.timers.tick(20_000);
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(r.threads.deleted, ["thr_1"]);
  assert.equal((await r.engine.progress()).phase, "idle");
});

test("a run the skill reports as failed keeps its chat until dismissed", async () => {
  const r = runEngine();
  await r.engine.runStart("thr_1");
  putProgress(r.dir, T0 + 5_000, "failed", ["done", "failed"]);
  const p = await r.engine.progress();
  assert.equal(p.phase, "failed");
  assert.equal(p.note, "Email and calendar both failed.");
  assert.deepEqual(r.threads.deleted, []);
  await r.engine.runClear(true);
  assert.deepEqual(r.threads.deleted, ["thr_1"]);
  assert.equal((await r.engine.progress()).phase, "idle");
});

test("a chat that went quiet is done if it wrote a brief, failed if it did not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const wrote = runEngine("idle");
  await wrote.engine.runStart("thr_1");
  wrote.at(30_000);
  assert.equal((await wrote.engine.progress()).phase, "running"); // still inside the settling time
  put(wrote.dir, "2026-11-24", brief("2026-11-24", ["a"]));
  fs.utimesSync(path.join(wrote.dir, "2026-11-24.json"), new Date(T0 + 60_000), new Date(T0 + 60_000));
  wrote.at(120_000);
  assert.equal((await wrote.engine.progress()).phase, "done");

  const silent = runEngine("idle");
  await silent.engine.runStart("thr_2");
  silent.at(120_000);
  const p = await silent.engine.progress();
  assert.equal(p.phase, "failed");
  assert.equal(p.note, "The brief stopped before it finished.");
});

test("a run still going after 45 minutes is reported, not left spinning", async () => {
  const r = runEngine("active");
  await r.engine.runStart("thr_1");
  r.at(46 * 60_000);
  assert.equal((await r.engine.progress()).phase, "failed");
});

/* ---------- Checking and saving a brief ---------- */
import { STEPS, checkBrief, readProgress, reportProgress, saveBrief } from "../server-daily-brief.ts";

const option = (label: string) => ({ label, text: `${label} from the thread.` });
const good = () => ({
  date: "2026-11-24",
  generatedAt: "2026-11-24T08:00:00+01:00",
  coversFrom: "2026-11-21T17:00:00+01:00",
  headline: "Two replies are waiting.",
  sources: [{ name: "Email", read: "41 threads", ok: true, note: null }, { name: "Community", read: "", ok: false, note: "needs sign-in" }],
  items: [{ id: "2026-11-24-01", group: "Do first", kind: "reply", title: "Reply to Sam on the video brief", why: "He is waiting to start.", source: "Email", who: "Sam Lee", when: "2026-11-23", link: null, options: [option("Draft reply"), option("Gather history"), option("Check the board")] }],
  fyi: [{ title: "Invoice paid", source: "Email", link: null }],
  meetings: [{ title: "Weekly", date: "2026-11-23", start: "10:00", attendees: ["Sam Lee"], summary: "Agreed the plan.", decisions: [], actions: [], path: null }],
});

test("a well-formed brief passes the check", () => {
  assert.deepEqual(checkBrief(good()), []);
});

test("the check names every problem at once", () => {
  const b = good();
  b.items[0]!.options.pop();
  b.items[0]!.group = "Later";
  b.items[0]!.link = "see the thread" as never;
  b.sources[0]!.read = "forty-one threads across three inboxes";
  b.sources[1]!.note = null as never;
  b.headline = "Two replies \u2014 both late.";
  const problems = checkBrief(b).join("\n");
  for (const want of [/options must be exactly three/, /group must be one of/, /link must start with http/, /28 characters or fewer/, /needs a note saying why/, /em dash/]) assert.match(problems, want);
  assert.deepEqual(checkBrief([]), ["the file must hold one object"]);
});

test("the check enforces the caps and unique ids", () => {
  const b = good();
  const item = b.items[0]!;
  b.items = Array.from({ length: 13 }, () => ({ ...item }));
  const problems = checkBrief(b).join("\n");
  assert.match(problems, /13 items; the cap is 12/);
  assert.match(problems, /is used twice/);
});

test("saving keeps a good brief as the day's file and refuses a bad one", () => {
  const dir = path.join(tmp(), "made-on-first-save");
  const saved = saveBrief(dir, good(), () => T0);
  assert.equal(saved.ok, true);
  // The time written is this machine's, not the chat's: the next window starts from it.
  assert.equal(readLatest(dir).brief?.generatedAt, new Date(T0).toISOString());
  assert.equal(readLatest(dir).brief?.items[0]?.title, "Reply to Sam on the video brief");
  const bad = saveBrief(dir, { ...good(), date: "2026-11-25", items: [{ id: "x" }] });
  assert.equal(bad.ok, false);
  assert.equal(fs.existsSync(path.join(dir, "2026-11-25.json")), false);
});

/* ---------- Progress reports from the skill ---------- */
test("start, step and fail move one working step along the list", () => {
  const dir = tmp();
  assert.deepEqual(reportProgress(dir, "start", []), { ok: true, line: `running: 0 of ${STEPS.length} steps` });
  assert.equal(readProgress(dir)?.steps[0]?.state, "working");
  assert.equal(reportProgress(dir, "step", ["window", "since", "Friday", "17:00"]).line, `running: 1 of ${STEPS.length} steps`);
  reportProgress(dir, "fail", ["email", "needs sign-in"]);
  const p = readProgress(dir);
  assert.deepEqual(p?.steps.slice(0, 3).map((s) => [s.state, s.note]), [["done", "since Friday 17:00"], ["failed", "needs sign-in"], ["working", null]]);
  assert.equal(p?.steps.filter((s) => s.state === "working").length, 1);
});

test("a report that cannot be understood is refused, not written", () => {
  const dir = tmp();
  assert.equal(reportProgress(dir, "step", ["slack", "41 threads"]).ok, false);
  assert.equal(reportProgress(dir, "fail", ["email"]).ok, false);
  assert.equal(readProgress(dir), null);
});

test("finish closes every step, and abort keeps the reason", () => {
  const dir = tmp();
  reportProgress(dir, "start", []);
  assert.equal(reportProgress(dir, "finish", []).line, `done: ${STEPS.length} of ${STEPS.length} steps`);
  assert.equal(readProgress(dir)?.state, "done");
  reportProgress(dir, "start", []);
  reportProgress(dir, "abort", ["Every", "source", "failed."]);
  assert.deepEqual([readProgress(dir)?.state, readProgress(dir)?.note], ["failed", "Every source failed."]);
});

test("the page reads the skill's own reports end to end", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = runEngine();
  await r.engine.runStart("thr_1");
  assert.equal(await r.engine.running(), true);
  reportProgress(r.dir, "start", [], () => T0 + 1_000);
  reportProgress(r.dir, "step", ["window", "since Friday"], () => T0 + 2_000);
  const mid = await r.engine.progress();
  assert.equal(mid.phase, "running");
  assert.equal(mid.percent, Math.round((1.5 / STEPS.length) * 100));
  saveBrief(r.dir, good());
  reportProgress(r.dir, "finish", [], () => T0 + 3_000);
  assert.equal((await r.engine.progress()).phase, "done");
  assert.equal(await r.engine.running(), false);
});

test("a run that failed or timed out does not block the next one", async () => {
  const failed = runEngine();
  await failed.engine.runStart("thr_1");
  assert.equal(await failed.engine.running(), true);
  reportProgress(failed.dir, "start", [], () => T0 + 1_000);
  reportProgress(failed.dir, "abort", ["Every source failed."], () => T0 + 2_000);
  assert.equal(await failed.engine.running(), false);
  await failed.engine.runClear(true);
  assert.deepEqual(failed.threads.deleted, ["thr_1"]);

  const stuck = runEngine("active");
  await stuck.engine.runStart("thr_2");
  stuck.at(46 * 60_000);
  assert.equal(await stuck.engine.running(), false);
});
