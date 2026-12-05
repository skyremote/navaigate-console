import { expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin, { MAX_DOCKED } from "../server";

async function host() {
  const { bb, harness } = createFakePluginHost({ pluginId: "dock" });
  await plugin(bb);
  return harness;
}

it("docks, reorders and undocks chats, keeping each id once", async () => {
  const harness = await host();
  await harness.behavior.callRpc("dock_add", { threadIds: ["thr_a", "thr_b"] });
  await harness.behavior.callRpc("dock_add", { threadIds: ["thr_b", "thr_c"] });
  expect(await harness.behavior.callRpc("dock_get", null)).toEqual({ threadIds: ["thr_a", "thr_b", "thr_c"] });
  // Reorder keeps exactly the docked ids: unknown ids are dropped, missing ones kept at the end.
  expect(await harness.behavior.callRpc("dock_set_order", { threadIds: ["thr_c", "thr_x", "thr_a"] })).toEqual({
    threadIds: ["thr_c", "thr_a", "thr_b"],
  });
  expect(await harness.behavior.callRpc("dock_remove", { threadIds: ["thr_a"] })).toEqual({ threadIds: ["thr_c", "thr_b"] });
  expect(await harness.behavior.callRpc("dock_clear", null)).toEqual({ threadIds: [] });
  await harness.lifecycle.dispose();
});

it("refuses to dock more than the cap", async () => {
  const harness = await host();
  const ids = Array.from({ length: MAX_DOCKED }, (_, i) => `thr_${i}`);
  await harness.behavior.callRpc("dock_add", { threadIds: ids });
  await expect(harness.behavior.callRpc("dock_add", { threadIds: ["thr_more"] })).rejects.toThrow(/at most/);
  await harness.lifecycle.dispose();
});

it("drives the same list from the bb dock command", async () => {
  const harness = await host();
  expect((await harness.behavior.runCli(["add", "thr_a,thr_b"])).stdout).toBe("1. thr_a\n2. thr_b");
  expect(JSON.parse((await harness.behavior.runCli(["list", "--json"])).stdout ?? "")).toEqual({ threadIds: ["thr_a", "thr_b"] });
  expect((await harness.behavior.runCli(["remove", "../etc"])).exitCode).toBe(1);
  expect((await harness.behavior.runCli(["clear"])).stdout).toBe("Dock is empty.");
  await harness.lifecycle.dispose();
});
