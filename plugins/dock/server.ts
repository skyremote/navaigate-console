// bb-plugin-dock — backend.
//
// One store in bb.storage.kv holds the ordered list of docked thread ids.
// Three surfaces share it: the Dock page and thread menus (app.tsx, over RPC),
// and the `bb dock` CLI that agents use. Every write publishes "dock-changed"
// so every open bb window refetches.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** Hard cap so a runaway script cannot mount hundreds of live chats. */
export const MAX_DOCKED = 24;

const threadId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,100}$/, "A thread id has only letters, digits, _ and -");
const dockSchema = z.object({ threadIds: z.array(z.string()) });
export type DockState = z.infer<typeof dockSchema>;

export const rpcContract = defineRpcContract({
  dock_get: { input: z.null(), output: dockSchema },
  dock_add: {
    input: z.object({ threadIds: z.array(threadId).min(1).max(MAX_DOCKED) }),
    output: dockSchema,
  },
  dock_remove: {
    input: z.object({ threadIds: z.array(threadId).min(1).max(200) }),
    output: dockSchema,
  },
  dock_set_order: {
    input: z.object({ threadIds: z.array(threadId).max(MAX_DOCKED) }),
    output: dockSchema,
  },
  dock_clear: { input: z.null(), output: dockSchema },
});

export const DOCK_CHANGED = "dock-changed";
const KEY = "dock";

export default async function plugin(bb: BbPluginApi) {
  async function read(): Promise<DockState> {
    const parsed = dockSchema.safeParse(await bb.storage.kv.get(KEY));
    if (!parsed.success) return { threadIds: [] };
    return {
      threadIds: parsed.data.threadIds.filter((id) => /^[A-Za-z0-9_-]{1,100}$/.test(id)),
    };
  }
  async function write(threadIds: string[]): Promise<DockState> {
    const state = { threadIds: [...new Set(threadIds)].slice(0, MAX_DOCKED) };
    await bb.storage.kv.set(KEY, state);
    bb.realtime.publish(DOCK_CHANGED, { count: state.threadIds.length });
    return state;
  }
  async function add(ids: string[]): Promise<DockState> {
    const current = (await read()).threadIds;
    const next = [...current, ...ids.filter((id) => !current.includes(id))];
    if (next.length > MAX_DOCKED) {
      throw new Error(
        `The Dock holds at most ${MAX_DOCKED} chats. Undock some first.`,
      );
    }
    return write(next);
  }
  async function remove(ids: string[]): Promise<DockState> {
    const current = (await read()).threadIds;
    return write(current.filter((id) => !ids.includes(id)));
  }
  async function setOrder(ids: string[]): Promise<DockState> {
    // Reorder only: keep exactly the ids already docked.
    const current = new Set((await read()).threadIds);
    const ordered = ids.filter((id) => current.has(id));
    const missing = [...current].filter((id) => !ordered.includes(id));
    return write([...ordered, ...missing]);
  }

  bb.rpc.register(rpcContract, {
    dock_get: () => read(),
    dock_add: ({ threadIds }) => add(threadIds),
    dock_remove: ({ threadIds }) => remove(threadIds),
    dock_set_order: ({ threadIds }) => setOrder(threadIds),
    dock_clear: () => write([]),
  });

  const usage = [
    "Usage:",
    "  bb dock list [--json]",
    "  bb dock add <thread-id>... [--json]",
    "  bb dock remove <thread-id>... [--json]",
    "  bb dock clear [--json]",
  ].join("\n");

  bb.cli.register({
    name: "dock",
    summary: "Dock chats side by side in the Dock page",
    commands: [
      { name: "list", summary: "List docked thread ids in order", usage: "bb dock list [--json]" },
      { name: "add", summary: "Dock one or more threads", usage: "bb dock add <thread-id>... [--json]" },
      { name: "remove", summary: "Undock one or more threads", usage: "bb dock remove <thread-id>... [--json]" },
      { name: "clear", summary: "Undock every thread", usage: "bb dock clear [--json]" },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command, ...rest] = argv.filter((arg) => arg !== "--json");
      // Accept "a b", "a,b" or separate args: shells differ on word splitting.
      const ids = rest.flatMap((arg) => arg.split(/[\s,]+/)).filter((id) => id !== "");
      const invalid = ids.find((id) => !/^[A-Za-z0-9_-]{1,100}$/.test(id));
      if (invalid !== undefined) {
        return { exitCode: 1, stderr: `Not a thread id: ${invalid}` };
      }
      const reply = (state: DockState) => ({
        exitCode: 0,
        stdout: json
          ? JSON.stringify(state)
          : state.threadIds.length === 0
            ? "Dock is empty."
            : state.threadIds.map((id, i) => `${i + 1}. ${id}`).join("\n"),
      });
      try {
        switch (command) {
          case undefined:
          case "help":
          case "--help":
            return { exitCode: 0, stdout: usage };
          case "list":
            return reply(await read());
          case "add":
            if (ids.length === 0) break;
            return reply(await add(ids));
          case "remove":
            if (ids.length === 0) break;
            return reply(await remove(ids));
          case "clear":
            return reply(await write([]));
        }
      } catch (error) {
        return {
          exitCode: 1,
          stderr: error instanceof Error ? error.message : String(error),
        };
      }
      return { exitCode: 1, stderr: usage };
    },
  });
}
