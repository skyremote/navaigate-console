// @vitest-environment jsdom
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";

const toasts = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { useTodos } from "../src/todo";
import { writeSnap } from "../src/snapshot";
import type { TodoItem } from "../server-todo";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const item = (id: string, title: string): TodoItem => ({ id, key: id, title, status: "todo", position: 1, priority: "none", projectName: "Atlas", bbProjectId: "p", folderId: null, threads: [] } as unknown as TodoItem);

let api: ReturnType<typeof useTodos> | null = null;
function Probe() {
  api = useTodos();
  return <div data-testid="probe">{api.fresh ? "fresh" : "saved"}:{api.items.map((x) => x.title).join(",")}</div>;
}

describe("Board saved list", () => {
  it("shows the saved list but refuses every change until the latest list arrives", async () => {
    writeSnap("todo_list", { items: [item("t1", "Old title")], available: true });
    let answer!: (v: unknown) => void;
    const calls: string[] = [];
    renderSlot({ component: Probe }, {}, {
      rpc: {
        todo_list: () => new Promise((r) => { answer = r; }),
        todo_rename: () => { calls.push("rename"); return {}; },
        todo_delete: () => { calls.push("delete"); return {}; },
        todo_move: () => { calls.push("move"); return {}; },
      } as never,
    });
    expect(screen.getByTestId("probe").textContent).toBe("saved:Old title");

    await act(async () => {
      await api!.rename("t1", "New");
      await api!.remove("t1");
      await api!.move("t1", "done", null, null);
      await expect(api!.add({ titles: ["x"], bbProjectId: "p", bbProjectName: "Atlas", folderId: null, threadId: null })).rejects.toThrow(/still updating/);
    });
    expect(calls).toEqual([]);
    expect(screen.getByTestId("probe").textContent).toBe("saved:Old title");

    await act(async () => { answer({ items: [item("t1", "Server title")], available: true }); });
    await waitFor(() => expect(screen.getByTestId("probe").textContent).toBe("fresh:Server title"));
    await act(async () => { await api!.rename("t1", "New"); });
    expect(calls).toEqual(["rename"]);
  });

  it("allows changes at once when nothing was saved", async () => {
    const calls: string[] = [];
    renderSlot({ component: Probe }, {}, { rpc: { todo_list: () => ({ items: [], available: true }), todo_delete: () => { calls.push("delete"); return {}; } } as never });
    expect(api!.fresh).toBe(true);
    await act(async () => { await api!.remove("t9"); });
    expect(calls).toEqual(["delete"]);
  });
});
