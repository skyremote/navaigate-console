// Run with: node --test lib/navi-recording.test.mjs   (macOS, Node 24 or later)
// A stand-in for the Navi app answers on a private socket in a temp folder,
// so nothing here touches the real recorder or a real calendar.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { recordingControl, upcomingMeetings } from "./navi-recording.ts";

const idle = { recording: false, finishing: false, id: "", title: "", elapsedMs: 0, warning: "" };
const meeting = {
  key: "event-1|1768212000000",
  title: "Planning with Alex",
  startMs: 1768212000000,
  endMs: 1768213800000,
  allDay: false,
  attendees: ["Alex Example"],
  declined: false,
  calendar: "Work",
};

let folder;
let db;
let server;
let answer;
const seen = [];

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "navi-test-"));
  mkdirSync(join(folder, "bb-meeting"));
  db = join(folder, "navi.db");
  server = createServer((socket) => {
    let input = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      input += chunk;
      if (!input.includes("\n")) return;
      const request = JSON.parse(input);
      seen.push(request);
      socket.end(JSON.stringify(answer(request)) + "\n");
    });
  });
  await new Promise((resolve) => server.listen(join(folder, "bb-meeting", "control.sock"), resolve));
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

const skip = process.platform !== "darwin";

test("reads upcoming meetings from a Navi that knows the calendar", { skip }, async () => {
  answer = () => ({ ok: true, status: idle, calendar: { access: "granted", events: [meeting] } });
  const state = await upcomingMeetings(db);
  assert.equal(state.access, "granted");
  assert.deepEqual(state.events, [meeting]);
  assert.equal(state.recording, false);
  assert.deepEqual(seen.at(-1), { action: "upcoming" });
});

test("asks Navi to show the permission prompt", { skip }, async () => {
  answer = () => ({ ok: true, status: idle, calendar: { access: "needed", events: [] } });
  const state = await upcomingMeetings(db, true);
  assert.equal(state.access, "needed");
  assert.deepEqual(seen.at(-1), { action: "calendar-access" });
});

test("reports a recording in progress, including one that is finishing", { skip }, async () => {
  answer = () => ({
    ok: true,
    status: { ...idle, finishing: true, id: "x" },
    calendar: { access: "granted", events: [] },
  });
  assert.equal((await upcomingMeetings(db)).recording, true);
});

test("sends the meeting title once Navi has answered a calendar request", { skip }, async () => {
  answer = (request) =>
    request.action === "upcoming"
      ? { ok: true, status: idle, calendar: { access: "granted", events: [] } }
      : { ok: true, status: { ...idle, recording: true, id: "x", title: request.title ?? "" } };
  await upcomingMeetings(db);
  const state = await recordingControl(db, { action: "start", title: "Planning with Alex" });
  assert.deepEqual(seen.at(-1), { action: "start", title: "Planning with Alex" });
  assert.equal(state.title, "Planning with Alex");
});

test("an older Navi is reported as needing an update, and still records", { skip }, async () => {
  answer = (request) =>
    request.action === "start" && !("title" in request)
      ? { ok: true, status: { ...idle, recording: true, id: "x" } }
      : { ok: false, error: "Invalid Navi control request." };
  const state = await upcomingMeetings(db);
  assert.equal(state.access, "update-needed");
  assert.deepEqual(state.events, []);
  // The title is left out, because an older Navi rejects a request it does not know.
  const started = await recordingControl(db, { action: "start", title: "Planning with Alex" });
  assert.deepEqual(seen.at(-1), { action: "start" });
  assert.equal(started.recording, true);
});

test("an unreadable calendar reply does not break the dropdown", { skip }, async () => {
  answer = () => ({ ok: true, status: idle, calendar: { access: "sideways", events: "many" } });
  assert.equal((await upcomingMeetings(db)).access, "offline");
});

test("a closed Navi is reported as offline", { skip }, async () => {
  const state = await upcomingMeetings(join(folder, "elsewhere", "navi.db"));
  assert.equal(state.access, "offline");
});
