// Everything the brief's page and side panel share: the brief and its live state, the run, the
// proof scan, and the actions (tick, move, hand off one or several items to agents). The server
// is the one source of truth, so the page and the panel can both be open and stay in step.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { experimental_useSidebarThreads as useSidebarThreads, useBbNavigate, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { BriefConfig, rpcContract } from "../server";
import type { BriefItemView, BriefProgress, BriefToday, TodoStatus } from "../server-daily-brief";
import { useVisiblePoll } from "./kit";

/**
 * The models and the projects chats start in come from the plugin's settings (brief_config).
 * Until they arrive: Ask is a quick look-up, so it runs on the volume model; a hand-off
 * produces a draft the user will read, so it runs on the strong model.
 */
const FALLBACK = { provider: "claude-code", askModel: "claude-sonnet-5-5", workModel: "claude-opus-5-5" };

export type Brief = NonNullable<BriefToday["brief"]>;
export type Col = "todo" | "doing" | "check" | "done";
export type Row = { it: BriefItemView; col: Col; live: boolean };
type Where = "home" | "away" | "unknown";
export const COLS: ReadonlyArray<{ id: Col; label: string; status: TodoStatus }> = [
  { id: "todo", label: "To do", status: "todo" },
  { id: "doing", label: "Doing", status: "in_progress" },
  { id: "check", label: "Check", status: "in_review" },
  { id: "done", label: "Done", status: "done" },
];
export const GROUPS = ["Do first", "Today", "Can wait"] as const;

export const colOf = (s: TodoStatus | undefined): Col | null =>
  s === "in_progress" ? "doing" : s === "in_review" ? "check" : s === "done" ? "done" : s === "canceled" ? null : "todo";
export const localDay = (d: Date = new Date()) => d.toLocaleDateString("en-CA");
export const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** A call's attendees without the user. */
export const others = (attendees: string[], me: string | null | undefined) => {
  const mine = (me ?? "").trim().toLowerCase();
  return mine ? attendees.filter((a) => a.trim().toLowerCase() !== mine) : attendees;
};

const RULES =
  "Read the source first, then any notes, files or records of the user's that bear on it. Stop at a draft or a recommendation for the user to check. Do not send, post, publish, or write to email, chat, a community, a task tool, the calendar, or any shared system. If the user has a skill for writing in their own voice, use it for anything that goes out in their name. Save any draft in this chat's artifacts folder. End with three lines: what you produced, where it is, and what the user needs to decide.";
export const ASK_RULES =
  "Look things up; change nothing, draft nothing, send nothing. Reply in plain text with no markdown, at most 90 words, leading with the answer. If the item looks out of date, already done, or based on wrong data, say so in the first sentence. Do not propose what to do next unless they ask. No greeting, no sign-off, and do not address the user by name: this is one short answer in a card, and the 90-word limit is firm.";

const refLine = (it: BriefItemView) => {
  const said = it.refs.map((r) =>
    r.kind === "email" ? `the email thread ${r.id} in ${r.account ?? "the user's inbox"}` : r.kind === "clickup" ? `ClickUp task ${r.id}` : r.kind === "meeting" ? `the call ${r.label ? `"${r.label}" ` : ""}(${r.id}) in the meeting notes` : r.kind === "whatsapp" ? `the chat "${r.id}" (read it with \`bb daily-brief whatsapp <since>\`)` : r.kind === "skool" ? `the community post ${r.id}` : `the calendar entry ${r.id}`,
  );
  return said.length ? `Its records: ${said.join("; ")}.` : "";
};
export const itemLines = (brief: Brief, item: BriefItemView) => {
  const from = [item.source, item.who, item.when].filter(Boolean).join(", ");
  return [`The item, from the user's daily brief for ${brief.date}: "${item.title}"`, item.why ? `Why it matters: ${item.why}` : "", from ? `Where it came from: ${from}.` : "", refLine(item), item.link ? `Link: ${item.link}` : ""].filter(Boolean);
};
const numbered = (steps: string[]) => steps.map((x, n) => `${n + 1}. ${x}`);
export const goPrompt = (steps: string[]) => ["The user has decided to act on this item. Now do the work.", "", "Do this:", ...numbered(steps), "", RULES].join("\n");
export const handOffPrompt = (brief: Brief, item: BriefItemView, steps: string[]) => [...itemLines(brief, item), "", "Do this:", ...numbered(steps), "", RULES].join("\n");
/** Several items in one chat: each is worked in turn and reported under its own heading. */
const manyPrompt = (brief: Brief, items: BriefItemView[]) =>
  [
    `The user handed you ${items.length} items from their daily brief for ${brief.date} together. Work through them in order. Keep each one separate: its own draft, its own heading in your final reply.`,
    "",
    ...items.flatMap((it, n) => [`## Item ${n + 1}`, ...itemLines(brief, it), `Do this: ${firstStep(it)}`, ""]),
    RULES,
    "In the final reply, give those three lines once per item.",
  ].join("\n");
/** The step an item is handed off with when the user has not edited one: the brief's first suggestion. */
export const firstStep = (it: BriefItemView) => it.options[0]?.text?.trim() || "Work out the next step, gather what the user needs to decide, and draft it for them to check.";

/** Which hidden chat is checking which item, kept so a reload can pick it up or clean it up. */
const ASK_KEY = "daily-brief:ask";
export const readAsks = (): Record<string, string> => {
  try {
    const got: unknown = JSON.parse(localStorage.getItem(ASK_KEY) ?? "{}");
    return got && typeof got === "object" ? (got as Record<string, string>) : {};
  } catch {
    return {};
  }
};
export const writeAsk = (itemId: string, threadId: string | null) => {
  const all = readAsks();
  if (threadId) all[itemId] = threadId;
  else delete all[itemId];
  localStorage.setItem(ASK_KEY, JSON.stringify(all));
};

/** `active` is false while the surface is out of sight (a Brief tab that is not the selected tab): it then stops polling. */
export function useBrief(active = true) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const nav = useBbNavigate();
  const { projects } = useSidebarThreads();

  // The settings: the projects chats start in, the models, the user's name, and which readers are set up.
  const [config, setConfig] = useState<BriefConfig | null>(null);
  const readConfig = useCallback(() => {
    rpc.call("brief_config").then(setConfig, () => {});
  }, [rpc]);
  useEffect(readConfig, [readConfig]);
  useVisiblePoll(readConfig, 60_000);

  // Where chats start: the chosen project, or the away project while NavAIgate Workspace says the user is away.
  const [where, setWhere] = useState<Where>("unknown");
  const awayId = config?.awayProjectId ?? null;
  const readWhere = useCallback(() => {
    if (!awayId) return setWhere("unknown");
    rpc.call("brief_where").then((w) => setWhere(w.mode), () => setWhere("unknown"));
  }, [rpc, awayId]);
  useEffect(readWhere, [readWhere]);
  useVisiblePoll(readWhere, 120_000);
  const { chatProject, todoProject } = useMemo(() => {
    // Until the settings are read, no project: a read then makes no to-do items in the wrong place.
    if (!config) return { chatProject: null, todoProject: null };
    const chosen = config?.chatProjectId ? projects.find((p) => p.id === config.chatProjectId) ?? null : null;
    const home = chosen ?? projects[0] ?? null;
    const away = awayId ? projects.find((p) => p.id === awayId) ?? null : null;
    const chat = where === "away" && away ? away : home ?? away;
    // To-do items always go on the one list, wherever the user is.
    return { chatProject: chat, todoProject: home ?? chat };
  }, [projects, where, config, awayId]);
  const provider = config?.provider ?? FALLBACK.provider;
  const askModel = config?.askModel ?? FALLBACK.askModel;
  const workModel = config?.workModel ?? FALLBACK.workModel;
  const projectId = chatProject?.id ?? null;
  const todoId = todoProject?.id ?? null;
  const todoName = todoProject?.name ?? null;

  /** The day being looked at; null is the newest brief. */
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<BriefToday | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [moved, setMoved] = useState<Record<string, TodoStatus>>({});
  const [prog, setProg] = useState<BriefProgress | null>(null);

  const load = useCallback(() => {
    rpc.call("brief_today", { project: todoId && todoName ? { id: todoId, name: todoName.slice(0, 80) } : null, day, chatProjectId: projectId }).then(
      (v) => {
        setData(v);
        setMoved({});
      },
      () => {},
    );
  }, [rpc, todoId, todoName, day, projectId]);

  /** Proof found since the last look moves its item to Check, and says so. */
  const scan = useCallback(() => {
    rpc.call("brief_scan").then(
      (got) => {
        if (got.moved.length === 0) return;
        load();
        for (const m of got.moved.slice(0, 3)) toast.message("Moved to Check", { description: `${m.title}. ${m.text}` });
      },
      () => {},
    );
  }, [rpc, load]);

  // The run's state lives on the server, so every window shows the same progress.
  const poll = useCallback(() => {
    rpc.call("brief_progress").then(
      (next) => {
        setProg(next);
        if (next.phase === "done") {
          setDay(null);
          load();
          scan();
          toast.success("Your brief is ready");
        }
      },
      () => {},
    );
  }, [rpc, load, scan]);

  const brief = data?.brief ?? null;
  const running = prog?.phase === "running";
  useEffect(load, [load]);
  useEffect(poll, [poll]);
  useEffect(scan, [scan]);
  // Workspace's to-do sync runs every 20 seconds; this keeps Doing and Check in step with it.
  useVisiblePoll(() => { if (active) load(); }, 20_000);
  useVisiblePoll(() => { if (active) poll(); }, running ? 2_500 : 30_000);
  useVisiblePoll(() => { if (active) scan(); }, 5 * 60_000);
  // Coming back into sight catches up at once.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      load();
      poll();
    }
    wasActive.current = active;
  }, [active, load, poll]);

  const rows: Row[] = useMemo(
    () =>
      (brief?.items ?? []).flatMap((it) => {
        if (it.gone) return [];
        const col = colOf(it.task ? moved[it.task.id] ?? it.task.status : undefined);
        return col ? [{ it, col, live: !!it.task?.threads.some((t) => t.live === "working" || t.live === "starting") }] : [];
      }),
    [brief, moved],
  );

  /** Start a chat on a pinned model. A visible chat gets Full access; a hidden one (Ask, the week summary) gets the "hidden chats" setting, Auto unless changed, because nobody watches it while it reads other people's messages. No fallback: a refused model is an error, never a silent switch to the project's default. */
  const spawn = useCallback(
    async (title: string, prompt: string, model: string, visibility: "visible" | "hidden") => {
      if (!projectId) throw new Error("No project to start the chat in.");
      const made = await sdk.threads.spawn({
        projectId,
        environment: { type: "project-default" },
        providerId: provider,
        model,
        permissionMode: visibility === "hidden" ? (config?.hiddenChatAccess === "full" ? "full" : "auto") : "full",
        executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" },
        title: title.slice(0, 80),
        visibility,
        prompt,
      });
      return made.id;
    },
    [projectId, sdk, provider, config],
  );

  const runBrief = useCallback(
    async (week: { from: string; to: string } | null = null) => {
      if (!projectId) return;
      setBusy("run");
      try {
        const { threadId } = await rpc.call("brief_run", { projectId, day: localDay(), week });
        setProg({ phase: "running", threadId, percent: 0, steps: [], note: null });
      } catch (e) {
        toast.error(week ? "Could not start the week fill" : "Could not start the brief", { description: said(e) });
        poll();
      } finally {
        setBusy(null);
      }
    },
    [projectId, rpc, poll],
  );

  const dismissRun = useCallback(() => {
    setProg(null);
    rpc.call("brief_run_clear", { deleteChat: true }).then(poll, poll);
  }, [rpc, poll]);

  const setStatus = useCallback(
    (taskId: string, status: TodoStatus) => {
      setMoved((m) => ({ ...m, [taskId]: status }));
      rpc.call("todo_status", { taskId, status }).then(load, () => {
        toast.error("Could not move the item");
        load();
      });
    },
    [rpc, load],
  );

  /** Delete an item's checking chat, if it has one. */
  const dropAsk = useCallback(
    (itemId: string) => {
      const threadId = readAsks()[itemId];
      if (!threadId) return;
      writeAsk(itemId, null);
      sdk.threads.delete({ threadId, childThreadsConfirmed: true }).catch(() => {});
    },
    [sdk],
  );

  const link = useCallback(
    async (it: BriefItemView, threadId: string) => {
      if (!it.task) return;
      await rpc.call("todo_status", { taskId: it.task.id, status: "in_progress" });
      await rpc.call("todo_link_thread", { taskId: it.task.id, threadId, on: true });
    },
    [rpc],
  );

  /** One item to one agent. A chat that already checked the item does the work: it knows what was settled. */
  const handOff = useCallback(
    async (it: BriefItemView, steps: string[], askThreadId: string | null): Promise<boolean> => {
      if (!brief || !it.task || steps.length === 0) return false;
      setBusy(it.id);
      try {
        let threadId = askThreadId;
        if (threadId) {
          await sdk.threads.update({ threadId, visibility: "visible", title: it.title.slice(0, 80) });
          await sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text: goPrompt(steps), mentions: [] }] });
          writeAsk(it.id, null);
        } else {
          threadId = await spawn(it.title, handOffPrompt(brief, it, steps), workModel, "visible");
        }
        const started = threadId;
        await link(it, started);
        load();
        toast.success("Handed off", { description: "It moves to Check when the agent finishes.", action: { label: "Open chat", onClick: () => nav.toThread(started) } });
        return true;
      } catch (e) {
        toast.error("Could not hand this off", { description: said(e) });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [brief, sdk, spawn, link, load, nav, workModel],
  );

  /** Several items at once: a chat each, or one chat that works through them all. Each uses its first suggested step. */
  const handOffMany = useCallback(
    async (items: BriefItemView[], mode: "each" | "one"): Promise<boolean> => {
      const ready = items.filter((it) => it.task);
      if (!brief || ready.length === 0) return false;
      setBusy("many");
      let ok = 0;
      let last: string | null = null;
      try {
        if (mode === "one") {
          const threadId = await spawn(`${ready.length} brief items, ${brief.date}`, manyPrompt(brief, ready), workModel, "visible");
          for (const it of ready) await link(it, threadId);
          ok = ready.length;
          last = threadId;
        } else {
          for (const it of ready) {
            try {
              dropAsk(it.id);
              const threadId = await spawn(it.title, handOffPrompt(brief, it, [firstStep(it)]), workModel, "visible");
              await link(it, threadId);
              ok += 1;
              last = threadId;
            } catch (e) {
              toast.error("Could not hand this off", { description: `${it.title}. ${said(e)}` });
            }
          }
        }
      } catch (e) {
        toast.error("Could not hand these off", { description: said(e) });
      } finally {
        setBusy(null);
        load();
      }
      if (ok) {
        const opened = last;
        toast.success(`Handed off ${ok} item${ok === 1 ? "" : "s"}`, { description: mode === "one" ? "One chat works through them all." : "A chat each. They move to Check as the agents finish.", action: opened && (mode === "one" || ok === 1) ? { label: "Open chat", onClick: () => nav.toThread(opened) } : undefined });
      }
      return ok > 0;
    },
    [brief, spawn, link, dropAsk, load, nav, workModel],
  );

  return { rpc, sdk, nav, projects, projectId, projectName: chatProject?.name ?? null, config, askModel, where, data, brief, latest: data?.latest ?? true, day, setDay, rows, prog, running, failed: prog?.phase === "failed", busy, load, runBrief, dismissRun, setStatus, spawn, handOff, handOffMany, dropAsk };
}
export type BriefApi = ReturnType<typeof useBrief>;

type Sdk = ReturnType<typeof useSdk>;
export const lastReply = async (sdk: Sdk, threadId: string) => ((await sdk.threads.output({ threadId })).output ?? "").trim();

/** Wait for a chat's next reply: until it has worked and gone quiet, or its reply has changed. */
export async function waitReply(sdk: Sdk, threadId: string, before: string, what = "check"): Promise<string> {
  const started = Date.now();
  let worked = false;
  while (Date.now() - started < 5 * 60_000) {
    await new Promise((r) => window.setTimeout(r, 2_000));
    const status = String((await sdk.threads.get({ threadId })).status ?? "");
    const quiet = status === "idle" || status === "error";
    if (!quiet) worked = true;
    if (quiet && (worked || Date.now() - started > 8_000)) {
      const out = await lastReply(sdk, threadId);
      if (out && (worked || out !== before)) return out;
      if (status === "error") throw new Error(`The ${what} stopped with an error.`);
    }
  }
  throw new Error(`The ${what} took more than five minutes.`);
}
