// Run with: node --test lib/navi-headless.test.mjs
// A stand-in program plays Claude Code, so the test calls no model.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runHeadless } from "./navi-headless.ts";

let folder;
const program = (name, body) => {
  const path = join(folder, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
const base = { configDir: "", model: "sonnet", effort: "high", system: "Be brief.", input: "MEETING TEXT\n\n## Request\nList decisions." };

before(() => {
  folder = mkdtempSync(join(tmpdir(), "navi-headless-test-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

test("sends the meeting on standard input with no tools, settings or saved session", { skip: process.platform === "win32" }, async () => {
  const echo = program("echo.js", `
    let input = "";
    process.stdin.on("data", (c) => (input += c)).on("end", () => {
      const seen = { args: process.argv.slice(2), input, env: Object.keys(process.env).sort(), cwd: process.cwd(), profile: process.env.CLAUDE_CONFIG_DIR ?? null };
      console.log(JSON.stringify({ is_error: false, result: JSON.stringify(seen), modelUsage: { "test-model-1": {} } }));
    });`);
  const out = await runHeadless({ ...base, binary: echo, configDir: join(folder, "profile") });
  const seen = JSON.parse(out.text);
  assert.equal(out.model, "test-model-1");
  assert.equal(seen.input, base.input);
  const arg = (name) => seen.args[seen.args.indexOf(name) + 1];
  assert.equal(arg("--tools"), "");
  assert.equal(arg("--setting-sources"), "");
  assert.equal(arg("--model"), "sonnet");
  assert.equal(arg("--effort"), "high");
  assert.equal(arg("--system-prompt"), "Be brief.");
  for (const flag of ["-p", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]) assert.ok(seen.args.includes(flag), flag);
  // Only what the program needs to run and sign in: nothing from the caller's environment.
  assert.deepEqual(seen.env.filter((name) => !name.startsWith("__")), ["CLAUDE_CONFIG_DIR", "HOME", "PATH", "USER"]);
  assert.equal(seen.profile, join(folder, "profile"));
  assert.ok(/navi-run-/.test(seen.cwd));
});

test("a sign-in failure gives a plain message with no paths", async () => {
  const signedOut = program("signed-out.js", `console.log(JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" }));`);
  await assert.rejects(runHeadless({ ...base, binary: signedOut }), /not signed in for this profile/);
});

test("a missing program, a crash and silence each give a plain message", async () => {
  await assert.rejects(runHeadless({ ...base, binary: join(folder, "nowhere") }), /was not found/);
  const crash = program("crash.js", `console.error("boom at /some/private/path"); process.exit(2);`);
  await assert.rejects(runHeadless({ ...base, binary: crash }), (error) => !/private/.test(error.message) && /could not answer/.test(error.message));
  const slow = program("slow.js", `setTimeout(() => {}, 60000);`);
  await assert.rejects(runHeadless({ ...base, binary: slow, timeoutMs: 400 }), /took too long/);
});

test("the private working folder is removed afterwards", async () => {
  const ok = program("ok.js", `console.log(JSON.stringify({ is_error: false, result: "done" }));`);
  assert.equal((await runHeadless({ ...base, binary: ok })).text, "done");
  assert.deepEqual(readdirSync(tmpdir()).filter((name) => name.startsWith("navi-run-")), []);
});
