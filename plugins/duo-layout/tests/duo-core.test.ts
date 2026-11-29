import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLabel, distinctNames, isLocked, nextStep, pickChats } from "../duo-core.ts";

test("the button loops Chats, Menu, Hidden", () => {
  // Hidden -> Chats: bb opens the left side.
  assert.deepEqual(nextStep(false, "chats"), { view: "chats", pass: true });
  // Chats -> Menu: bb must not close it.
  assert.deepEqual(nextStep(true, "chats"), { view: "menu", pass: false });
  // Menu -> Hidden: bb closes it and the next open starts on Chats.
  assert.deepEqual(nextStep(true, "menu"), { view: "chats", pass: true });
});

test("a stale Menu view never blocks opening the left side", () => {
  assert.deepEqual(nextStep(false, "menu"), { view: "chats", pass: true });
});

test("labels lose shortcuts and split off badges", () => {
  assert.deepEqual(cleanLabel("Search threads (⌘ K)"), { name: "Search threads", badge: null });
  assert.deepEqual(cleanLabel("Settings (⌘ ,)"), { name: "Settings", badge: null });
  assert.deepEqual(cleanLabel("More, Tasks: 134 open tasks"), { name: "More", badge: "Tasks: 134 open tasks" });
  assert.deepEqual(cleanLabel("Daily brief"), { name: "Daily brief", badge: null });
  assert.deepEqual(cleanLabel(""), { name: "", badge: null });
});

test("two Home items get different titles", () => {
  assert.deepEqual(distinctNames(["Home", "Home", "Board", "Board", "Board"]), [
    "Home",
    "Console home",
    "Board",
    "Board 2",
    "Board 3",
  ]);
});

test("rows start locked and stay locked on any odd saved value", () => {
  assert.equal(isLocked(null), true);
  assert.equal(isLocked("on"), true);
  assert.equal(isLocked("banana"), true);
  assert.equal(isLocked("off"), false);
});

test("the Menu lists real chats once each, in order, with their second line", () => {
  const rows = [
    { href: "/threads/a", title: "Integrate local models", aria: "Integrate local models, Fable · High" },
    { href: "/threads/b", title: "  Security   audit ", aria: "Security audit, Opus · Max, Stopped with an error" },
    { href: "/threads/a", title: "Integrate local models", aria: null },
    { href: "", title: "No link", aria: null },
    { href: "/threads/c", title: "", aria: null },
    { href: "/threads/d", title: "Other", aria: "Something else entirely" },
    { href: "/threads/e", title: "Fifth", aria: null },
  ];
  assert.deepEqual(pickChats(rows, 3), [
    { href: "/threads/a", title: "Integrate local models", detail: "Fable · High" },
    { href: "/threads/b", title: "Security audit", detail: "Opus · Max, Stopped with an error" },
    { href: "/threads/d", title: "Other", detail: "" },
  ]);
  assert.deepEqual(pickChats([], 8), []);
});

test("without an icon column the button stays bb's own", () => {
  assert.deepEqual(nextStep(true, "chats", false), { view: "chats", pass: true });
  assert.deepEqual(nextStep(true, "menu", false), { view: "chats", pass: true });
  assert.deepEqual(nextStep(false, "chats", false), { view: "chats", pass: true });
});
