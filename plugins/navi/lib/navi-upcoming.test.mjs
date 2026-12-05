// Run with: node --test lib/navi-upcoming.test.mjs
// (Node 24 or later reads the TypeScript module directly.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeUpcoming, planUpcoming, pruneDismissed } from "./navi-upcoming.ts";

const MIN = 60_000;
const NOW = Date.UTC(2026, 0, 12, 10, 0, 0);

function event(key, startMin, lengthMin, extra = {}) {
  return {
    key,
    title: `Meeting ${key}`,
    startMs: NOW + startMin * MIN,
    endMs: NOW + (startMin + lengthMin) * MIN,
    allDay: false,
    attendees: ["Alex Example"],
    declined: false,
    calendar: "Work",
    ...extra,
  };
}

test("lists meetings soonest first with their phase", () => {
  const plan = planUpcoming([event("c", 120, 30), event("a", -5, 30), event("b", 4, 30)], NOW);
  assert.deepEqual(plan.list.map((item) => [item.key, item.phase]), [["a", "now"], ["b", "soon"], ["c", "later"]]);
});

test("never lists all-day events, declined invites or meetings that have ended", () => {
  const plan = planUpcoming(
    [event("allday", -60, 24 * 60, { allDay: true }), event("declined", 5, 30, { declined: true }), event("over", -90, 30)],
    NOW,
  );
  assert.deepEqual(plan.list, []);
  assert.equal(plan.prompt, null);
});

test("offers a recording from one minute before the start", () => {
  assert.equal(planUpcoming([event("a", 2, 30)], NOW).prompt, null);
  assert.equal(planUpcoming([event("a", 1, 30)], NOW).prompt?.key, "a");
  assert.equal(planUpcoming([event("a", 0, 30)], NOW).prompt?.key, "a");
});

test("stops offering ten minutes in, or when a short meeting ends", () => {
  assert.equal(planUpcoming([event("a", -9, 30)], NOW).prompt?.key, "a");
  assert.equal(planUpcoming([event("a", -10, 30)], NOW).prompt, null);
  assert.equal(planUpcoming([event("short", -5, 5)], NOW).prompt, null);
});

test("no offer while Navi records", () => {
  const plan = planUpcoming([event("a", 0, 30)], NOW, { recording: true });
  assert.equal(plan.prompt, null);
  assert.equal(plan.list.length, 1);
});

test("a dismissed meeting stays listed but is not offered again", () => {
  const plan = planUpcoming([event("a", 0, 30)], NOW, { dismissed: new Set(["a"]) });
  assert.equal(plan.prompt, null);
  assert.equal(plan.list[0].key, "a");
});

test("each occurrence of a repeating meeting has its own key", () => {
  const today = event("standup|1", 0, 15);
  const tomorrow = event("standup|2", 24 * 60, 15);
  const plan = planUpcoming([today, tomorrow], NOW, { dismissed: new Set(["standup|1"]) });
  assert.equal(plan.prompt, null);
  assert.equal(planUpcoming([today, tomorrow], NOW + 24 * 60 * MIN, { dismissed: new Set(["standup|1"]) }).prompt?.key, "standup|2");
});

test("back-to-back meetings: the one that started last is offered", () => {
  const plan = planUpcoming([event("first", -30, 30.5), event("second", 0, 30)], NOW);
  assert.equal(plan.prompt?.key, "second");
});

test("a block with no other attendee is listed but never offered", () => {
  const plan = planUpcoming([event("lunch", 0, 60, { attendees: [] })], NOW);
  assert.equal(plan.prompt, null);
  assert.equal(plan.list[0].key, "lunch");
});

test("lists at most five meetings", () => {
  const many = Array.from({ length: 9 }, (_, index) => event(`m${index}`, 20 + index * 40, 30));
  assert.equal(planUpcoming(many, NOW).list.length, 5);
});

test("describes when a meeting is and who it is with", () => {
  const [now, soon, later] = planUpcoming(
    [event("a", -5, 30), event("b", 4, 30, { attendees: ["Alex Example", "Sam Sample", "Third Person"] }), event("c", 120, 45, { attendees: [] })],
    NOW,
  ).list;
  assert.match(describeUpcoming(now, NOW), /^Now · ends \d\d:\d\d · Alex Example$/);
  assert.equal(describeUpcoming(soon, NOW), "Starts in 4 min · Alex Example, Sam Sample");
  assert.match(describeUpcoming(later, NOW), /^\d\d:\d\d · 45 min$/);
});

test("forgets dismissals for meetings that are no longer reported", () => {
  assert.deepEqual(pruneDismissed(["gone", "a"], [event("a", 0, 30)]), ["a"]);
});
