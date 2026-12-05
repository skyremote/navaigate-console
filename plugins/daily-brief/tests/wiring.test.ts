// Checks for the wiring in server.ts, through the SDK's fake host: the access the hidden chats
// start with, and that `bb daily-brief close-task` / `no-task` answer only from the finder's chat.
//   npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";

// server.ts imports its siblings without an extension, as bb's bundler allows; let node find the .ts file.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !path.extname(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
// BRIEF_DIR is read when server-daily-brief.ts loads, so point it at a scratch folder first.
process.env.DAILY_BRIEF_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "brief-wiring-"));
const { default: plugin } = await import("../server.ts");

async function load() {
  const host = createFakePluginHost({
    pluginId: "daily-brief",
    sdk: {
      threads: {
        spawn: async () => ({ id: `chat-${Math.random().toString(36).slice(2, 8)}` }),
        delete: async () => ({ ok: true }),
      },
    },
  });
  await plugin(host.bb);
  return host;
}
const spawnModes = (host: Awaited<ReturnType<typeof load>>) =>
  host.harness.sdk.callsTo("threads.spawn").map(([args]) => {
    const a = args as { permissionMode: string; executionInputSources: { permissionMode: string } };
    return [a.permissionMode, a.executionInputSources.permissionMode];
  });

test("the hidden run chat starts with auto access unless the settings say full", async () => {
  const host = await load();
  const config = (await host.harness.behavior.callRpc("brief_config", null)) as { hiddenChatAccess: string };
  assert.equal(config.hiddenChatAccess, "auto", "auto is the default");
  await host.harness.behavior.callRpc("brief_run", { projectId: "p1", day: "2026-12-02" });
  assert.deepEqual(spawnModes(host), [["auto", "explicit"]]);

  await host.harness.behavior.setSettings({ hiddenChatAccess: "full" });
  await host.harness.behavior.callRpc("brief_run_clear", { deleteChat: true });
  await host.harness.behavior.callRpc("brief_run", { projectId: "p1", day: "2026-12-02" });
  assert.deepEqual(spawnModes(host).at(-1), ["full", "explicit"]);
  assert.equal(((await host.harness.behavior.callRpc("brief_config", null)) as { hiddenChatAccess: string }).hiddenChatAccess, "full");
  await host.harness.lifecycle.dispose();
});

test("close-task and no-task are refused from any chat but the item's finder", async () => {
  const host = await load();
  // An item marked done whose ClickUp task a finder chat is looking for.
  await host.bb.storage.kv.set("daily-brief:v1:done", {
    a: { at: "2026-12-02T09:00:00.000Z", title: "Item a", clickup: { state: "pending", taskId: null, prev: null, name: null, note: null, chat: "chat-finder", since: Date.now() } },
  });
  const cli = host.harness.behavior.runCli;

  const other = await cli(["close-task", "a", "task9"], { threadId: "chat-other" });
  assert.equal(other.exitCode, 1);
  assert.match(other.stderr, /Only the hidden chat that was started to find this item's ClickUp task can answer for it/);
  const outside = await cli(["no-task", "a", "Nothing matches."], {});
  assert.equal(outside.exitCode, 1);
  assert.match(outside.stderr, /did not come from a bb chat/);

  const own = await cli(["no-task", "a", "Nothing matches."], { threadId: "chat-finder" });
  assert.deepEqual([own.exitCode, own.stdout], [0, "Recorded: no task closed."]);
  await host.harness.lifecycle.dispose();
});
