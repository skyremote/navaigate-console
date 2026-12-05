import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { install } from "../install.ts";
import type { McpEntry } from "../parse.ts";

// A stand-in `codex` on a private PATH: `codex mcp get NAME` succeeds only when FAKE_CODEX_MODE
// is "ok" and the settings file holds the [mcp_servers.NAME] block. Nothing touches the real ~/.codex.
const FAKE_CODEX = `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "get" ]; then
  if [ "$FAKE_CODEX_MODE" = "ok" ] && grep -q "^\\[mcp_servers\\.$3\\]" "$FAKE_CODEX_CONFIG" 2>/dev/null; then exit 0; fi
  exit 1
fi
exit 1
`;

const entry: McpEntry = { name: "sentry", kind: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer s3cret-value" } };
const ORIGINAL = '[mcp_servers.other]\nurl = "https://other.example.com"\n[mcp_servers.other.http_headers]\n"X-Key" = "older-secret"\n';

let dir = "";
let bin = "";
let config = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "add-mcp-test-"));
  bin = join(dir, "bin");
  const codexDir = join(dir, "codex");
  for (const d of [bin, codexDir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bin, "codex"), FAKE_CODEX);
  chmodSync(join(bin, "codex"), 0o755);
  config = join(codexDir, "config.toml");
  process.env.FAKE_CODEX_CONFIG = config;
});

afterEach(() => {
  delete process.env.FAKE_CODEX_CONFIG;
  delete process.env.FAKE_CODEX_MODE;
  rmSync(dir, { recursive: true, force: true });
});

const backups = () => readdirSync(join(dir, "codex")).filter((f) => f.includes(".bak-add-mcp-"));
// The fake needs grep, so the system folders follow the fake bin folder.
const run = () => install(entry, ["codex"], { path: [bin, "/usr/bin", "/bin"].join(delimiter), codexConfig: config });

test("codex headers: no settings file before and the check fails, so the file we created is deleted", async () => {
  process.env.FAKE_CODEX_MODE = "fail";
  const [step] = await run();
  assert.equal(step!.state, "failed");
  assert.equal(existsSync(config), false);
  assert.deepEqual(backups(), []);
});

test("codex headers: settings file existed and the check fails, so it is restored exactly and no backup is left", async () => {
  writeFileSync(config, ORIGINAL);
  process.env.FAKE_CODEX_MODE = "fail";
  const [step] = await run();
  assert.equal(step!.state, "failed");
  assert.equal(readFileSync(config, "utf8"), ORIGINAL);
  assert.deepEqual(backups(), []);
});

test("codex headers: after a successful check the backup (which may hold header secrets) is deleted", async () => {
  writeFileSync(config, ORIGINAL);
  process.env.FAKE_CODEX_MODE = "ok";
  const [step] = await run();
  assert.equal(step!.state, "added", step!.message);
  const text = readFileSync(config, "utf8");
  assert.ok(text.startsWith(ORIGINAL));
  assert.match(text, /\[mcp_servers\.sentry\]/);
  assert.deepEqual(backups(), []);
});

test("codex headers: a new settings file is created readable only by the user", async () => {
  process.env.FAKE_CODEX_MODE = "ok";
  const [step] = await run();
  assert.equal(step!.state, "added", step!.message);
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.deepEqual(backups(), []);
});
