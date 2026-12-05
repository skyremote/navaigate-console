// Checks for what the wide rebuild added (2026-11-28): links from an item to its records,
// proof that moves an item to Check once, reading by day and by week, week fills, and the
// parsing of each source's own format.
//   npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { STEPS, briefDays, checkBrief, createDailyBrief, deriveRefs, readLatest, readRange, reportProgress, saveBrief, briefFileSchema } from "../server-daily-brief.ts";
import { createWhatsapp, isMe, orderOpen, parseTranscript, parseWaLine, tidyMail, toClickupTask } from "../server-sources.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "brief-wide-"));
const option = (label: string) => ({ label, text: `${label} from the thread.` });
const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, group: "Today", kind: "reply", title: `Item ${id}`, why: "Someone is waiting.", source: "Email", who: null, when: null, link: null, options: [option("Draft"), option("Gather"), option("Check")], ...extra });
const brief = (date: string, items: unknown[], extra: Record<string, unknown> = {}) => ({ date, generatedAt: `${date}T08:00:00+01:00`, coversFrom: null, headline: "A day.", sources: [], items, fyi: [], meetings: [], ...extra });
const put = (dir: string, name: string, body: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(body));

function fakeTodo() {
  const tasks: Array<{ id: string; key: string; status: "todo" | "in_progress" | "in_review" | "done"; threads: [] }> = [];
  const moves: Array<[string, string]> = [];
  return {
    tasks,
    moves,
    list: async () => tasks,
    add: async (input: { titles: string[] }) => input.titles.map(() => {
      const n = tasks.length + 1;
      tasks.push({ id: `id${n}`, key: `T-${n}`, status: "todo", threads: [] });
      return `T-${n}`;
    }),
    status: async (taskId: string, status: string) => {
      moves.push([taskId, status]);
      const t = tasks.find((x) => x.id === taskId);
      if (t) t.status = status as "in_review";
    },
  };
}
function fakeKv() {
  const store = new Map<string, unknown>();
  return { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v) };
}
const project = { id: "p1", name: "Work" };

test("an item's links are checked: a known kind, an id, and an inbox for email", () => {
  const ok = brief("2026-11-28", [item("a", { refs: [{ kind: "email", id: "1a1f", account: "alex@example.com" }, { kind: "clickup", id: "123abc" }], evidence: { text: "He replied on 27 Nov.", source: "Email" } })]);
  assert.deepEqual(checkBrief(ok), []);
  const bad = brief("2026-11-28", [item("a", { refs: [{ kind: "fax", id: "1" }, { kind: "email", id: "2" }, { kind: "clickup" }], evidence: { source: "Email" } })]);
  const problems = checkBrief(bad).join("\n");
  assert.match(problems, /refs\[0\]\.kind must be one of/);
  assert.match(problems, /refs\[1\]\.account must be the inbox/);
  assert.match(problems, /refs\[2\]\.id must be non-empty text/);
  assert.match(problems, /evidence\.text must be non-empty text/);
});

test("a 'Read, no action' line's link is checked like an item's: web addresses only", async () => {
  const { webLink } = await import("../src/safe-link.ts");
  const fyi = (link: unknown) => brief("2026-11-28", [], { fyi: [{ title: "Invoice paid", source: "Email", link }] });
  assert.deepEqual(checkBrief(fyi("https://example.com/invoice/1")), []);
  assert.deepEqual(checkBrief(fyi("http://example.com/")), []);
  assert.deepEqual(checkBrief(fyi(null)), []);
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>hi</b>", "example.com", " https://example.com"]) {
    assert.match(checkBrief(fyi(bad)).join("\n"), /fyi\[0\]\.link must start with http:\/\/ or https:\/\/, or be null/, bad);
    assert.equal(saveBrief(tmp(), fyi(bad)).ok, false, `${bad} is not saved`);
    assert.equal(webLink(bad), null, `${bad} is shown as plain text on the page`);
  }
  assert.match(checkBrief(fyi(42)).join("\n"), /fyi\[0\]\.link must be text/);
  assert.equal(webLink("https://example.com/a"), "https://example.com/a");
  assert.equal(webLink("HTTPS://example.com/a"), "HTTPS://example.com/a");
  assert.equal(webLink(null), null);
});

test("a ClickUp address and the call an item came from become links without changing the file", () => {
  const parsed = briefFileSchema.parse(brief("2026-11-24", [
    item("a", { source: "Meeting notes", who: "Sam Lee (Acme Ltd)", when: "2026-11-23" }),
    item("b", { source: "Tasks", link: "https://app.clickup.com/t/123nafj7k3m" }),
    item("c", { source: "Meeting notes", who: "Nobody known", when: "2026-11-23" }),
  ], {
    meetings: [
      { title: "Onboarding training", date: "2026-11-23", start: "15:30", attendees: ["Alex Rivera", "Sam Lee", "Jo"] },
      { id: "not_abc", title: "Casey catch-up", date: "2026-11-23", start: "16:14", attendees: ["Alex Rivera", "Casey Doe"] },
    ],
  }));
  const [a, b, c] = deriveRefs(parsed, "Alex Rivera").items;
  assert.deepEqual(a.refs.map((r) => [r.kind, r.id]), [["meeting", "2026-11-23T15:30"]]);
  assert.deepEqual(b.refs.map((r) => [r.kind, r.id]), [["clickup", "123nafj7k3m"]]);
  assert.deepEqual(c.refs, [], "two calls that day and no name in common: no guess is made");
  assert.deepEqual(parsed.items[0].refs, [], "the brief itself is untouched");
});

test("a week fill is kept under its own name and never becomes the latest brief", () => {
  const dir = tmp();
  assert.equal(saveBrief(dir, brief("2026-11-24", [item("2026-11-24-01")])).ok, true);
  const fill = saveBrief(dir, brief("2026-11-15", [], { fill: true, meetings: [{ title: "Old call", date: "2026-11-12", attendees: [] }] }));
  assert.equal(fill.ok && path.basename(fill.file), "2026-11-15.week.json");
  assert.equal(readLatest(dir).brief?.date, "2026-11-24");
  assert.deepEqual(briefDays(dir), ["2026-11-24"]);
  assert.match(checkBrief(brief("2026-11-15", [item("x")], { fill: true })).join("\n"), /a week fill has no items/);
});

test("a range holds every brief whose window reaches into it, fills included", () => {
  const dir = tmp();
  put(dir, "2026-11-10.json", brief("2026-11-10", []));
  put(dir, "2026-11-15.week.json", brief("2026-11-15", [], { fill: true }));
  put(dir, "2026-11-24.json", brief("2026-11-24", [], { coversFrom: "2026-11-17T17:00:00+01:00" }));
  put(dir, "2026-11-30.json", brief("2026-11-30", [], { coversFrom: "2026-11-27T17:00:00+01:00" }));
  // Week 47 (16 to 22 November): the brief of the 24th reaches back into it; the one of the 30th does not.
  assert.deepEqual(readRange(dir, "2026-11-16", "2026-11-22").map((b) => b.date), ["2026-11-24"]);
  assert.deepEqual(readRange(dir, "2026-11-09", "2026-11-15").map((b) => `${b.date}${b.fill ? " fill" : ""}`), ["2026-11-10", "2026-11-15 fill"]);
});

test("an earlier day can be read, and only the newest brief makes to-do items", async () => {
  const dir = tmp();
  put(dir, "2026-11-20.json", brief("2026-11-20", [item("old-1")]));
  put(dir, "2026-11-24.json", brief("2026-11-24", [item("new-1")]));
  const todo = fakeTodo();
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir);
  const old = await engine.today(project, "2026-11-20");
  assert.equal(old.brief?.date, "2026-11-20");
  assert.equal(old.latest, false);
  assert.equal(todo.tasks.length, 0, "an earlier day's items are not added to the to-do list");
  const now = await engine.today(project, null);
  assert.equal(now.latest, true);
  assert.equal(todo.tasks.length, 1);
  assert.equal((await engine.today(project, "2026-11-01")).brief, null, "a day with no brief is no brief");
});

test("proof moves an item to Check once, and never to Done", async () => {
  const dir = tmp();
  put(dir, "2026-11-24.json", brief("2026-11-24", [
    item("a", { link: "https://app.clickup.com/t/task1" }),
    item("b", { evidence: { text: "He replied on 27 Nov.", source: "Email" } }),
    item("c", { link: "https://app.clickup.com/t/task2" }),
  ]));
  const todo = fakeTodo();
  const asked: string[] = [];
  const probe = { clickupTask: async (id: string) => (asked.push(id), { name: "Choose the name", status: id === "task1" ? "done" : "to do", statusType: id === "task1" ? "done" : "open" }) };
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir, null, Date.now, probe);
  await engine.today(project);

  const first = await engine.scan();
  assert.deepEqual(first.moved.map((m) => m.id).sort(), ["a", "b"]);
  assert.deepEqual(todo.moves.map(([, s]) => s), ["in_review", "in_review"], "to Check, never to Done");
  const view = (await engine.today(project)).brief?.items ?? [];
  assert.match(view[0].evidence?.text ?? "", /ClickUp shows it as done/);
  assert.equal(view[0].moved, true);
  assert.equal(view[2].moved, false, "an open ClickUp task moves nothing");

  // The user drags it back to To do: the same proof does not move it again.
  todo.tasks[0].status = "todo";
  const second = await engine.scan();
  assert.deepEqual(second.moved, []);
  assert.equal(todo.moves.length, 2);
  assert.equal(asked.filter((id) => id === "task1").length, 1, "a task with proof on record is not asked about again");
});

test("an item already under way is left where it is", async () => {
  const dir = tmp();
  put(dir, "2026-11-24.json", brief("2026-11-24", [item("a", { evidence: { text: "Sent.", source: "Email" } })]));
  const todo = fakeTodo();
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir);
  await engine.today(project);
  todo.tasks[0].status = "in_progress";
  assert.deepEqual((await engine.scan()).moved, []);
  assert.equal(todo.moves.length, 0);
});

test("a chat transcript line becomes a message; voice notes say so; noise is dropped", () => {
  assert.deepEqual(parseWaLine('{"id":1,"at":"2026-11-27T13:52:54+01:00","who":"Sam","type":"text","text":"hello"}', "Alex"), { at: "2026-11-27T13:52:54+01:00", who: "Sam", text: "hello", mine: false });
  assert.equal(parseWaLine('{"id":2,"at":"2026-11-27T13:53:00+01:00","who":"Alex","type":"voice","text":"on my way"}', "Alex")?.text, "Voice note: on my way");
  assert.equal(parseWaLine('{"id":3,"at":"2026-11-27T13:54:00+01:00","who":"Sam","type":"media","text":"","label":"[image]"}', "Alex")?.text, "[image]");
  assert.equal(parseWaLine("not json", "Alex"), null);
  assert.equal(parseWaLine('{"id":4,"at":"x","who":"Sam","type":"text","text":""}', "Alex"), null);
  assert.equal(parseWaLine('{"id":5,"at":"2026-11-27T13:55:00+01:00","who":"Alex","type":"text","text":"mine"}', "")?.mine, false, "with no name set, nothing is marked as the user's");
});

test("a followed chat is read for a window of time, and a chat under a skipped folder is not", () => {
  const config = tmp();
  const out = tmp();
  fs.writeFileSync(path.join(config, "sam.json"), JSON.stringify({ id: "sam", chat_name: "Sam chat", their_name: "Sam", output_dir: out }));
  fs.writeFileSync(path.join(config, "share.json"), JSON.stringify({ id: "share", their_name: "Casey", output_dir: "/Volumes/Share/chats/casey" }));
  fs.writeFileSync(path.join(out, "transcript.jsonl"), [
    { id: 1, at: "2026-11-20T10:00:00+01:00", who: "Sam", type: "text", text: "last week" },
    { id: 2, at: "2026-11-24T10:00:00+01:00", who: "Sam", type: "text", text: "this week" },
    { id: 3, at: "2026-11-24T10:05:00+01:00", who: "Alex", type: "text", text: "yes" },
  ].map((m) => JSON.stringify(m)).join("\n"));
  assert.deepEqual(createWhatsapp(config).chats().map((c) => c.id), ["sam", "share"], "nothing is skipped unless the setting says so");
  const wa = createWhatsapp(() => ({ dir: config, me: "Alex Rivera", skip: "/Volumes/Share" }));
  assert.deepEqual(wa.chats().map((c) => c.id), ["sam"]);
  const [sum] = wa.summary("2026-11-23T00:00:00+01:00", "2026-11-30T00:00:00+01:00");
  assert.deepEqual([sum.total, sum.mine, sum.last?.text], [2, 1, "yes"]);
  const rec = wa.record("sam", "2026-11-23T00:00:00+01:00", "2026-11-30T00:00:00+01:00");
  assert.deepEqual(rec.parts.map((p) => [p.who, p.mine]), [["Sam", false], ["Alex", true]]);
  assert.match(wa.record("gone", "2026-11-23T00:00:00+01:00", "2026-11-30T00:00:00+01:00").note ?? "", /not one of the chat transcripts/);
  assert.deepEqual(createWhatsapp(() => ({ dir: path.join(config, "missing"), me: "", skip: "" })).chats(), [], "no folder: no chats, no error");
});

test("the user's own name is told apart from other people's", () => {
  assert.equal(isMe("Alex", "Alex Rivera"), true);
  assert.equal(isMe("Alex Rivera", "alex rivera"), true);
  assert.equal(isMe("Alexandra", "Alex Rivera"), false);
  assert.equal(isMe("Alex", ""), false);
});

test("a transcript becomes turns, and a line with no speaker joins the turn before it", () => {
  const turns = parseTranscript("Others: Hey, mate.\nAlex: Hey buddy.\nstill me\nOthers: Good.", "Alex");
  assert.deepEqual(turns.map((t) => [t.who, t.mine, t.text]), [["Others", false, "Hey, mate."], ["Alex", true, "Hey buddy.\nstill me"], ["Others", false, "Good."]]);
});

test("mail text loses its markup and the quoted history under a reply", () => {
  assert.equal(tidyMail("<div>Hello <b>Alex</b>,<br>all good.</div>"), "Hello Alex,\nall good.");
  assert.equal(tidyMail("Thanks, that works for me and the team here.\n\nOn Tue, 24 Nov 2026 at 10:00, Alex Rivera wrote:\n> the old text"), "Thanks, that works for me and the team here.");
});

test("the old step names for chat and community are still understood", () => {
  const dir = tmp();
  reportProgress(dir, "start", []);
  assert.equal(reportProgress(dir, "step", ["whatsapp", "3 chats"]).ok, true);
  assert.equal(reportProgress(dir, "step", ["skool", "not set up"]).ok, true);
  assert.deepEqual(STEPS.map(([id]) => id).filter((id) => id === "chat" || id === "community"), ["chat", "community"]);
});

test("a ClickUp task is read from the API's shape, and open tasks are put in today's order", () => {
  const t = toClickupTask({ id: "abc", name: "Choose the name", status: { status: "done", type: "done" }, list: { name: "Launch" }, due_date: String(new Date("2026-11-22T12:00:00").getTime()), date_done: "1795599478824", assignees: [{ username: "Alex Rivera" }], url: "https://app.clickup.com/t/abc" });
  assert.deepEqual([t.status, t.statusType, t.list, t.due, t.assignees], ["done", "done", "Launch", "2026-11-22", ["Alex Rivera"]]);
  assert.ok(t.closedAt);
  const mk = (id: string, due: string | null) => ({ ...t, id, due });
  const order = orderOpen([mk("ancient", "2025-11-09"), mk("nodate", null), mk("soon", "2026-12-02"), mk("lastweek", "2026-11-20"), mk("old", "2026-09-01")], "2026-11-28").map((x) => x.id);
  assert.deepEqual(order, ["lastweek", "soon", "nodate", "old", "ancient"]);
});

/* ---------- Done: the dated log and the ClickUp task ---------- */
function fakeCloser() {
  const calls: string[] = [];
  return {
    calls,
    connected: () => true,
    close: async (taskId: string, note: string, recordNote: string) => {
      calls.push(taskId === "deal" ? `note deal | ${recordNote}` : `close ${taskId} | ${note}`);
      if (taskId === "deal") return { state: "noted" as const, prev: null, name: "Onboarding training deal" };
      return taskId === "shut" ? { state: "already" as const, prev: null, name: "Old task" } : { state: "closed" as const, prev: "in progress", name: `Task ${taskId}` };
    },
    note: async (taskId: string, text: string) => void calls.push(`comment ${taskId} | ${text}`),
    reopen: async (taskId: string, prev: string) => void calls.push(`reopen ${taskId} to ${prev}`),
    find: async (it: { id: string }, projectId: string) => (calls.push(`find ${it.id} in ${projectId}`), `chat-${it.id}`),
    drop: (chatId: string) => void calls.push(`drop ${chatId}`),
  };
}
const doneSetup = async (items: unknown[], now: () => number = Date.now) => {
  const dir = tmp();
  put(dir, "2026-11-24.json", brief("2026-11-24", items));
  const todo = fakeTodo();
  const closer = fakeCloser();
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir, null, now, null, closer);
  await engine.today(project, null, "chat-project");
  return { todo, closer, engine, read: async () => (await engine.today(project, null, "chat-project")).brief?.items ?? [] };
};

test("Done on an item linked to a ClickUp task closes that task and logs the time", async () => {
  const { todo, closer, read } = await doneSetup([item("a", { link: "https://app.clickup.com/t/task1" }), item("b")]);
  assert.deepEqual(closer.calls, [], "nothing happens while nothing is done");
  todo.tasks[0].status = "done";
  const [a, b] = await read();
  assert.equal(a.closed?.clickup.state, "closed");
  assert.equal(a.closed?.clickup.prev, "in progress");
  assert.match(closer.calls[0], /^close task1 \| Closed from the Daily brief on .+Item: "Item a"\.$/);
  assert.equal(b.closed, null);
  await read();
  assert.equal(closer.calls.length, 1, "a later read does not close it again");
});

test("Undo takes the item off the log and reopens only a task this plugin closed", async () => {
  const { todo, closer, engine, read } = await doneSetup([item("a", { link: "https://app.clickup.com/t/task1" }), item("b", { link: "https://app.clickup.com/t/shut" })]);
  todo.tasks[0].status = "done";
  todo.tasks[1].status = "done";
  const done = await read();
  assert.deepEqual(done.map((it) => it.closed?.clickup.state), ["closed", "already"]);
  assert.equal((await engine.doneLog()).length, 2);
  todo.tasks[0].status = "todo";
  todo.tasks[1].status = "todo";
  const undone = await read();
  assert.deepEqual(undone.map((it) => it.closed), [null, null]);
  assert.deepEqual(closer.calls.filter((c) => c.startsWith("reopen")), ["reopen task1 to in progress"], "a task that was already closed is not touched");
  assert.deepEqual(await engine.doneLog(), []);
});

test("with no linked task a hidden agent looks, and its one answer settles it", async () => {
  const { todo, closer, engine, read } = await doneSetup([item("a"), item("b")]);
  todo.tasks[0].status = "done";
  todo.tasks[1].status = "done";
  const waiting = await read();
  assert.deepEqual(waiting.map((it) => it.closed?.clickup.state), ["pending", "pending"]);
  assert.deepEqual(closer.calls, ["find a in chat-project", "find b in chat-project"]);

  assert.deepEqual(await engine.answer("a", "task9", null, "chat-a"), { ok: true, line: "Closed in ClickUp: Task task9" });
  assert.deepEqual(await engine.answer("b", null, "Two tasks could be it.", "chat-b"), { ok: true, line: "Recorded: no task closed." });
  const settled = await read();
  assert.deepEqual(settled.map((it) => [it.closed?.clickup.state, it.closed?.clickup.note]), [["closed", null], ["none", "Two tasks could be it."]]);

  // The command cannot be used a second time, or for an item that is not waiting.
  assert.equal((await engine.answer("a", "other-task", null, "chat-a")).ok, false);
  assert.equal((await engine.answer("nope", "task1", null, "chat-a")).ok, false);
  assert.equal(closer.calls.filter((c) => c.startsWith("close")).length, 1);
});

test("only the finder chat recorded for an item can answer for it", async () => {
  const { todo, closer, engine, read } = await doneSetup([item("a"), item("b")]);
  todo.tasks[0].status = "done";
  todo.tasks[1].status = "done";
  await read();
  // Another chat, the other item's finder, and a command from outside any chat are all refused, for both answers.
  for (const caller of ["chat-someone-else", "chat-b", null]) {
    const closeTry = await engine.answer("a", "task9", null, caller);
    assert.equal(closeTry.ok, false, `close-task from ${caller}`);
    assert.match(closeTry.line, /Only the hidden chat that was started to find this item's ClickUp task can answer for it/);
    assert.match(closeTry.line, /Nothing was changed\.$/);
    assert.equal((await engine.answer("a", null, "No match.", caller)).ok, false, `no-task from ${caller}`);
  }
  assert.match((await engine.answer("a", "task9", null, null)).line, /did not come from a bb chat/);
  assert.match((await engine.answer("a", "task9", null, "chat-x")).line, /came from another chat \(chat-x\)/);
  assert.equal(closer.calls.some((c) => c.startsWith("close")), false, "a refused answer closes nothing");
  assert.deepEqual((await read()).map((it) => it.closed?.clickup.state), ["pending", "pending"], "the item still waits for its own finder");
  // The finder's own chat still settles it.
  assert.deepEqual(await engine.answer("a", "task9", null, "chat-a"), { ok: true, line: "Closed in ClickUp: Task task9" });
});

test("an agent that never answers is given up on, and the header's count starts no agent", async () => {
  let clock = 1_800_000_000_000;
  const { todo, closer, engine, read } = await doneSetup([item("a")], () => clock);
  todo.tasks[0].status = "done";
  await engine.today(null);
  assert.deepEqual(closer.calls, [], "a read with no project follows nothing");
  assert.equal((await read())[0].closed?.clickup.state, "pending");
  clock += 16 * 60_000;
  const late = await read();
  assert.deepEqual([late[0].closed?.clickup.state, late[0].closed?.clickup.note], ["none", "The agent gave no answer."]);
  assert.ok(closer.calls.includes("drop chat-a"));
});

test("a task is matched to an item by the words that matter", async () => {
  const { wordsOf, matchScore } = await import("../server-sources.ts");
  const words = wordsOf("Send Sam Lee the onboarding AI training proposal and two-pager");
  assert.ok(!words.includes("send") && !words.includes("the") && words.includes("sam") && words.includes("proposal"));
  assert.ok(matchScore(words, "Onboarding training proposal for Sam") > matchScore(words, "Write the privacy notice and terms"));
  assert.equal(matchScore(words, "Record the course videos"), 0);
});

test("a CRM record keeps its stage and gets a note; putting the item back says so on the record", async () => {
  const { todo, closer, engine, read } = await doneSetup([item("a")]);
  todo.tasks[0].status = "done";
  await read();
  assert.deepEqual(await engine.answer("a", "deal", null, "chat-a"), { ok: true, line: "Noted on the ClickUp record, which keeps its stage: Onboarding training deal" });
  assert.match(closer.calls.at(-1) ?? "", /^note deal \| Daily brief, .+: done: "Item a"\. This record was not moved\.$/);
  assert.equal((await read())[0].closed?.clickup.state, "noted");
  todo.tasks[0].status = "todo";
  await read();
  assert.match(closer.calls.at(-1) ?? "", /^comment deal \| Daily brief, .+: put back to open: "Item a"\.$/);
  assert.equal(closer.calls.some((c) => c.startsWith("reopen")), false, "a record that was never moved is not moved back");
});

test("a CRM record is told apart from a task to close", async () => {
  const { isRecordList } = await import("../server-sources.ts");
  for (const list of ["1. Deals", "3. Contacts", "5. Prospects", "Sales Pipeline"]) assert.equal(isRecordList(list), true, list);
  for (const list of ["2. Next Actions", "Launch", "40 Client Delivery", "4. To deliver (Services Agreement + promises)"]) assert.equal(isRecordList(list), false, list);
  // The user's own names for record lists, from the settings.
  assert.equal(isRecordList("1. Acme direct", "Acme direct, Partners"), true);
  assert.equal(isRecordList("2. Partners (EMEA)", "Acme direct, Partners"), true);
  assert.equal(isRecordList("1. Deals", "Acme direct, Partners"), false, "a custom list replaces the default");
  assert.equal(isRecordList("1. Deals", ""), true, "an empty setting falls back to the default");
});

test("with closing switched off, Done is logged and ClickUp is not touched", async () => {
  const dir = tmp();
  put(dir, "2026-11-24.json", brief("2026-11-24", [item("a", { link: "https://app.clickup.com/t/task1" })]));
  const todo = fakeTodo();
  const closer = { ...fakeCloser(), connected: () => false, offNote: () => "Closing ClickUp tasks on Done is switched off in the settings." };
  const engine = createDailyBrief({ storage: { kv: fakeKv() } }, todo, dir, null, Date.now, null, closer);
  await engine.today(project, null, "chat-project");
  todo.tasks[0].status = "done";
  const [a] = (await engine.today(project, null, "chat-project")).brief?.items ?? [];
  assert.deepEqual([a.closed?.clickup.state, a.closed?.clickup.note], ["none", "Closing ClickUp tasks on Done is switched off in the settings."]);
  assert.deepEqual(closer.calls, []);
});
