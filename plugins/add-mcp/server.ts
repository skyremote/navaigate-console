// bb-plugin-add-mcp: an "Add MCP" page in bb's sidebar.
// The page sends either the simple form or a pasted setup. The server parses
// it (parse.ts) and saves it for Claude Code and Codex at user scope
// (install.ts), so every new chat on this Mac can use it.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { fromForm, fromPaste, ParseError, type McpEntry } from "./parse.ts";
import { install, type StepResult } from "./install.ts";

const sourceSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("form"),
    name: z.string().max(64),
    target: z.string().max(4000),
    extra: z.string().max(8000),
  }),
  z.object({
    mode: z.literal("paste"),
    name: z.string().max(64),
    text: z.string().max(20000),
  }),
]);

const targetsSchema = z.array(z.enum(["claude", "codex"])).min(1);

const summarySchema = z.object({
  name: z.string(),
  kind: z.enum(["http", "sse", "stdio"]),
  /**
   * For a link: the host only (some links carry a key in the path). For a command: the
   * program and every argument, shell-quoted, so what will run is visible before saving.
   */
  where: z.string(),
  /** Command entries: the program and its arguments exactly as they will be saved. */
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  /** Names of the env variables or headers. Their values are never sent to the page. */
  secretKeys: z.array(z.string()).optional(),
  secretCount: z.number(),
});

const stepSchema = z.object({
  target: z.enum(["claude", "codex"]),
  state: z.enum(["added", "skipped", "failed"]),
  message: z.string(),
  status: z.string().optional(),
});

const historySchema = z.object({
  at: z.string(),
  entry: summarySchema,
  steps: z.array(stepSchema),
});
export type HistoryItem = z.infer<typeof historySchema>;
export type Summary = z.infer<typeof summarySchema>;

export const rpcContract = defineRpcContract({
  preview: {
    input: z.object({ source: sourceSchema }),
    output: z.object({ entries: z.array(summarySchema), error: z.string().nullable() }),
  },
  add: {
    input: z.object({ source: sourceSchema, targets: targetsSchema }),
    output: z.object({ results: z.array(historySchema), error: z.string().nullable() }),
  },
  history: {
    input: z.null(),
    output: z.object({ items: z.array(historySchema) }),
  },
  clear_history: {
    input: z.null(),
    output: z.object({ items: z.array(historySchema) }),
  },
});

function parse(source: z.infer<typeof sourceSchema>): McpEntry[] {
  return source.mode === "form"
    ? [fromForm({ name: source.name, target: source.target, extra: source.extra })]
    : fromPaste(source.text, source.name);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "(link)";
  }
}

/** One word as a shell would need it typed, so spaces, pipes and quotes in an argument stay visible. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function summarise(entry: McpEntry): Summary {
  const secretKeys = Object.keys(entry.headers ?? entry.env ?? {});
  if (entry.kind === "stdio") {
    const command = entry.command ?? "";
    const args = entry.args ?? [];
    return {
      name: entry.name,
      kind: entry.kind,
      where: [command, ...args].map(shellQuote).join(" "),
      command,
      args,
      secretKeys,
      secretCount: secretKeys.length,
    };
  }
  return {
    name: entry.name,
    kind: entry.kind,
    // Host only: some MCP links (Composio, Zapier) carry a key in the path.
    where: hostOf(entry.url ?? ""),
    secretKeys,
    secretCount: secretKeys.length,
  };
}

function message(cause: unknown): string {
  return cause instanceof ParseError ? cause.message : cause instanceof Error ? cause.message : String(cause);
}

export default async function plugin(bb: BbPluginApi) {
  async function readHistory(): Promise<HistoryItem[]> {
    return (await bb.storage.kv.get<HistoryItem[]>("history")) ?? [];
  }

  let busy = false;

  bb.rpc.register(rpcContract, {
    preview: async ({ source }) => {
      try {
        return { entries: parse(source).map(summarise), error: null };
      } catch (cause) {
        return { entries: [], error: message(cause) };
      }
    },
    add: async ({ source, targets }) => {
      if (busy) return { results: [], error: "Another MCP is being added. Try again in a moment." };
      let entries: McpEntry[];
      try {
        entries = parse(source);
      } catch (cause) {
        return { results: [], error: message(cause) };
      }
      busy = true;
      try {
        const results: HistoryItem[] = [];
        const toStore: HistoryItem[] = [];
        for (const entry of entries) {
          const steps: StepResult[] = await install(entry, targets);
          results.push({ at: new Date().toISOString(), entry: summarise(entry), steps });
          // Saved history keeps the program name only: arguments can carry keys.
          const stored: Summary = { ...summarise(entry) };
          if (stored.kind === "stdio") {
            delete stored.args;
            stored.where = stored.command ?? stored.where.split(/\s+/)[0] ?? "";
          }
          toStore.push({ ...results[results.length - 1]!, entry: stored });
          bb.log.info(`mcp added ${entry.name} (${entry.kind}): ${steps.map((s) => `${s.target}:${s.state}`).join(",")}`);
        }
        const history = [...toStore, ...(await readHistory())].slice(0, 20);
        await bb.storage.kv.set("history", history);
        bb.realtime.publish("history-changed", { count: history.length });
        return { results, error: null };
      } finally {
        busy = false;
      }
    },
    history: async () => ({ items: await readHistory() }),
    clear_history: async () => {
      await bb.storage.kv.set("history", []);
      bb.realtime.publish("history-changed", { count: 0 });
      return { items: [] };
    },
  });
}
