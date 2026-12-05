// Daily Brief: one page that answers "what needs me today?".
//
// Two halves that meet only at this plugin:
//   the daily-brief skill (skills/daily-brief) sweeps the sources in a hidden chat and reports
//   through the `bb daily-brief` command below;
//   the page (src/brief-page.tsx) reads the result over RPC.
// Each brief item is also a to-do item in NavAIgate Workspace (the navaigate-skin plugin, or the
// plugin named in the settings), so the page, the to-do panel and the Board show one state. This
// plugin holds no to-do list of its own.
//
// Every source is optional. The sweep reads whatever tools the user's agent has; the readers
// here (ClickUp, chat transcripts, meeting transcripts, Gmail threads) only let the page open a
// record inside bb, and each is set up in the plugin's settings with an empty default.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  BRIEF_DIR,
  PROGRESS_COMMANDS,
  STEPS,
  TODO_STATUSES,
  briefProgressSchema,
  briefRangeInput,
  briefRangeSchema,
  briefTodayInput,
  briefTodaySchema,
  createDailyBrief,
  reportProgress,
  saveBrief,
  type ProgressCommand,
  type Todo,
} from "./server-daily-brief";
import { DEFAULT_RECORD_LISTS, REF_KINDS, clickupTaskSchema, createClickup, createEmail, createGranola, createWhatsapp, recordSchema, type SourceRecord } from "./server-sources";

/** The plugin that owns the to-do list and the calendar, unless the settings name another. */
const WORKSPACE = "navaigate-skin";
/** The models used unless the settings say otherwise. Pinned: a run must never fall back to a project's default model. */
export const DEFAULT_MODELS = { brief: "claude-sonnet-5-5", ask: "claude-sonnet-5-5", work: "claude-opus-5-5" } as const;
const DEFAULT_PROVIDER = "claude-code";
/**
 * Access for the hidden chats that build the brief and find a done item's ClickUp task. Nobody
 * watches them and they read other people's words (emails, chats, transcripts), so a message
 * written to trick an agent lands in them: "auto" keeps a safety check between them and risky
 * actions. "full" is the user's explicit choice.
 */
export const HIDDEN_CHAT_ACCESS = ["auto", "full"] as const;
export type HiddenChatAccess = (typeof HIDDEN_CHAT_ACCESS)[number];
export const hiddenChatAccessOf = (v: unknown): HiddenChatAccess => (v === "full" ? "full" : "auto");

const okSchema = z.object({ ok: z.boolean() });
/** What the page needs from the settings, and which of the plugin's own readers are set up. */
const configSchema = z.object({
  yourName: z.string(),
  /** The bb project chats start in; null: the first project in the sidebar. */
  chatProjectId: z.string().nullable(),
  /** Used instead while away from the home network, when the workspace plugin can tell. */
  awayProjectId: z.string().nullable(),
  provider: z.string(),
  askModel: z.string(),
  workModel: z.string(),
  communityUrl: z.string(),
  closeOnDone: z.boolean(),
  /** The access the hidden run and finder chats are started with. */
  hiddenChatAccess: z.enum(HIDDEN_CHAT_ACCESS),
  readers: z.object({ email: z.boolean(), meetings: z.boolean(), chats: z.number(), clickup: z.boolean() }),
});
export type BriefConfig = z.infer<typeof configSchema>;
const whereSchema = z.object({ mode: z.enum(["home", "away", "unknown"]) });
const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoTime = z.string().datetime({ offset: true });
const eventSchema = z.object({ title: z.string(), start: z.string(), end: z.string().nullable(), allDay: z.boolean(), account: z.string(), location: z.string().nullable(), link: z.string().nullable() });
/** What the other sources hold for a window of time: the WhatsApp chats, ClickUp, and the calendar. */
const sourcesSchema = z.object({
  whatsapp: z.array(z.object({ id: z.string(), name: z.string(), total: z.number(), mine: z.number(), last: z.object({ at: z.string(), who: z.string(), text: z.string(), mine: z.boolean() }).nullable() })),
  /** open is in the order that matters today and capped; openTotal is the full count. */
  clickup: z.object({ connected: z.boolean(), error: z.string().nullable(), openTotal: z.number(), open: z.array(clickupTaskSchema), closed: z.array(clickupTaskSchema) }),
  calendar: z.object({ error: z.string().nullable(), events: z.array(eventSchema) }),
});
export type SourcesWindow = z.infer<typeof sourcesSchema>;

export const rpcContract = defineRpcContract({
  brief_today: { input: briefTodayInput, output: briefTodaySchema },
  brief_progress: { input: z.null(), output: briefProgressSchema },
  /** Start the sweep in a hidden chat in this project. Refused while a run is already going. */
  brief_run: {
    input: z.object({ projectId: z.string().min(1), day: dayText, /** Fill a past week (Monday to Sunday) instead of building today's brief. */ week: z.object({ from: dayText, to: dayText }).nullable().optional() }),
    output: z.object({ threadId: z.string() }),
  },
  /** Every brief that covers part of a range of days, for the week views. */
  brief_range: { input: briefRangeInput, output: briefRangeSchema },
  /** Look for proof that open items are settled and move those to Check. Never moves anything to Done. */
  brief_scan: { input: z.null(), output: z.object({ moved: z.array(z.object({ id: z.string(), title: z.string(), text: z.string() })) }) },
  /** One record, read from its source and shown inside the page: a call, a thread, a chat, a task. */
  source_read: {
    input: z.object({ kind: z.enum(REF_KINDS), id: z.string().min(1).max(400), account: z.string().max(200).nullable(), title: z.string().max(300).nullable(), from: isoTime.nullable(), to: isoTime.nullable() }),
    output: recordSchema,
  },
  sources_window: { input: z.object({ from: isoTime, to: isoTime }), output: sourcesSchema },
  brief_run_clear: { input: z.object({ deleteChat: z.boolean() }), output: okSchema },
  /** Home or away, from NavAIgate Workspace: with an away project set, it decides which project new chats start in. */
  brief_where: { input: z.null(), output: whereSchema },
  /** The settings the page uses, and which readers are connected, so it can say plainly what is not. */
  brief_config: { input: z.null(), output: configSchema },
  todo_status: { input: z.object({ taskId: z.string().min(1), status: z.enum(TODO_STATUSES) }), output: okSchema },
  todo_link_thread: { input: z.object({ taskId: z.string().min(1), threadId: z.string().min(1), on: z.boolean() }), output: okSchema },
});

/** The skill's own file, for a chat whose skill list was built before this plugin loaded. */
const SKILL_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "daily-brief", "SKILL.md");

const runPrompt = (day: string, week: { from: string; to: string } | null) =>
  [
    week
      ? `Use the daily-brief skill (it may be listed as bb-global-skills:daily-brief), section "Fill a past week", to fill in the week from ${week.from} to ${week.to}. Do not build today's brief.`
      : `Use the daily-brief skill (it may be listed as bb-global-skills:daily-brief) to build the user's daily brief for ${day}.`,
    fs.existsSync(SKILL_FILE) ? `If no skill of that name is in your list, read ${SKILL_FILE} and follow it exactly instead.` : "",
    "You were started from the Daily brief page in bb: nobody reads this chat and it is deleted when you finish.",
    "So report every step with the `bb daily-brief` command as the skill says, starting with `bb daily-brief start` now.",
    "Do not ask questions; where the skill offers a choice, take the cautious one. Do not send, post or publish anything.",
  ]
    .filter(Boolean)
    .join(" ");

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    yourName: {
      type: "string",
      label: "Your name",
      description: "As it appears in meeting transcripts, chats and task comments, such as 'Alex Rivera'. Used to tell your own messages from other people's. Leave empty and nothing is marked as yours.",
      default: "",
    },
    chatProject: {
      type: "project",
      label: "Project for brief chats",
      description: "The bb project the brief's run, Ask and hand-off chats start in, and where its to-do items are filed. Empty: the first project in the sidebar.",
      default: "",
    },
    awayProject: {
      type: "project",
      label: "Project when away (optional)",
      description: "Only if you keep a second project for working away from your home network. Chats start here when NavAIgate Workspace says you are away. To-do items still go to the main project.",
      default: "",
    },
    workspacePlugin: {
      type: "string",
      label: "To-do and calendar plugin",
      description: "The id of the plugin that keeps the to-do list and the calendar. Leave as navaigate-skin (NavAIgate Workspace) unless you run a fork.",
      default: WORKSPACE,
    },
    communityUrl: {
      type: "string",
      label: "Community address (optional)",
      description: "The address of a community you run, such as a Skool, Circle or Discord group, so the brief checks it for posts waiting on you. Empty: no community is read.",
      default: "",
    },
    collectorCommand: {
      type: "string",
      label: "Collector command (optional)",
      description: "A command that prints a JSON bundle of email, calendar and meetings in one pass, for the brief to read first. Empty: the brief reads each source with your agent's own tools.",
      default: "",
    },
    clickupToken: {
      type: "string",
      label: "ClickUp token (optional)",
      description: "A ClickUp personal API token, so the page can read your tasks. Empty: CLICKUP_API_TOKEN, then the ClickUp MCP server's entry in ~/.claude.json, else ClickUp is not connected.",
      secret: true,
      default: "",
    },
    clickupTeamId: {
      type: "string",
      label: "ClickUp workspace id (optional)",
      description: "The ClickUp workspace (team) id that goes with the token. Empty: CLICKUP_TEAM_ID, then ~/.claude.json.",
      default: "",
    },
    clickupCloseOnDone: {
      type: "boolean",
      label: "Close the ClickUp task when an item is done",
      description: "Off: ClickUp is only read. On: marking an item done closes its ClickUp task with a comment (a hidden agent finds the task when the brief did not name one), and undoing it reopens the task.",
      default: false,
    },
    clickupRecordLists: {
      type: "string",
      label: "ClickUp lists that hold records",
      description: "Comma-separated words. A task in a list whose name contains one of them (a deal, a contact) is never closed: it gets a dated note instead.",
      default: DEFAULT_RECORD_LISTS,
    },
    chatFolder: {
      type: "string",
      label: "Chat transcripts folder (optional)",
      description: "The folder of per-chat config files written by a WhatsApp export tool such as whatscribe (see the README for the format). Empty: ~/.config/whatscribe, if it exists.",
      default: "",
    },
    chatSkipFolders: {
      type: "string",
      label: "Chat folders never to read (optional)",
      description: "One folder per line. Chats kept under these (a slow network share, say) are skipped.",
      experimental_multiline: true,
      default: "",
    },
    meetingsScript: {
      type: "string",
      label: "Meeting transcripts script (optional)",
      description: "Path to a Granola script that answers 'recent' and 'transcript' (see the README). Empty: a granola-transcripts skill in ~/.claude/skills, if there is one.",
      default: "",
    },
    composioApiKey: {
      type: "string",
      label: "Composio key for email threads (optional)",
      description: "Lets the page open a Gmail thread inside bb through your Composio connection. Empty: COMPOSIO_API_KEY, else email threads open at the source.",
      secret: true,
      default: "",
    },
    provider: { type: "string", label: "Agent provider", description: "The provider the brief's chats run on.", default: DEFAULT_PROVIDER },
    briefModel: { type: "string", label: "Model for the sweep", description: "Reads the sources and writes the brief.", default: DEFAULT_MODELS.brief },
    askModel: { type: "string", label: "Model for Ask and the week summary", description: "Quick look-ups.", default: DEFAULT_MODELS.ask },
    workModel: { type: "string", label: "Model for hand-offs", description: "Does the work an item is handed off for, up to a draft.", default: DEFAULT_MODELS.work },
    hiddenChatAccess: {
      type: "select",
      label: "Access for the hidden chats (the brief, Ask, the week summary)",
      description:
        "The brief, Ask, the week summary and the search for a done item's ClickUp task run in chats nobody watches, and those chats read other people's emails, messages and transcripts. Auto (recommended): a safety check stops risky actions, such as deleting files or sending data out, before they run. Full: the chat can run any command with no check, so a message written to trick an agent could make it do real harm on this Mac. Choose Full only if Auto keeps stopping steps the brief needs.",
      options: [...HIDDEN_CHAT_ACCESS],
      experimental_optionLabels: { auto: "Auto: risky actions are stopped (recommended)", full: "Full: any command, no check" },
      default: "auto",
    },
  });
  let cfg = await settings.get();
  settings.onChange((next) => {
    cfg = next;
  });
  const text = (v: unknown, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);
  const yourName = () => text(cfg.yourName);
  const provider = () => text(cfg.provider, DEFAULT_PROVIDER);
  const briefModel = () => text(cfg.briefModel, DEFAULT_MODELS.brief);
  const workspaceId = () => text(cfg.workspacePlugin, WORKSPACE);
  const hiddenAccess = () => hiddenChatAccessOf(cfg.hiddenChatAccess);

  const workspace = <T>(method: string, input: unknown, outputSchema: z.ZodType<T>) =>
    bb.sdk.plugins.callRpc({ pluginId: workspaceId(), method, input: input as never, outputSchema });

  const taskRow = z.object({
    id: z.string(),
    key: z.string(),
    status: z.enum(TODO_STATUSES),
    threads: z.array(z.object({ threadId: z.string(), live: z.string() })),
    updatedAt: z.string().optional(),
  });
  const todo: Todo = {
    // "available: false" means the to-do store could not be read; an empty list hides nothing on the page.
    list: async () => (await workspace("todo_list", null, z.object({ items: z.array(taskRow), available: z.boolean() }))).items,
    add: async (input) => (await workspace("todo_add", input, z.object({ keys: z.array(z.string()) }))).keys,
  };
  const setStatus = (taskId: string, status: (typeof TODO_STATUSES)[number]) => workspace("todo_status", { taskId, status }, okSchema);
  todo.status = setStatus;

  const clickup = createClickup(() => ({ token: text(cfg.clickupToken), team: text(cfg.clickupTeamId), me: yourName(), recordLists: text(cfg.clickupRecordLists, DEFAULT_RECORD_LISTS) }));
  const whatsapp = createWhatsapp(() => ({ dir: text(cfg.chatFolder), me: yourName(), skip: text(cfg.chatSkipFolders) }));
  const granola = createGranola(() => ({ script: text(cfg.meetingsScript), me: yourName() }));
  const email = createEmail(() => text(cfg.composioApiKey));
  const closeOnDone = () => cfg.clickupCloseOnDone === true;
  /**
   * After a Done on an item the brief links to no ClickUp task, a hidden agent looks for the task.
   * It may only search and then answer with one of two commands; the command does the closing,
   * so the change is the same one, logged the same way, whoever asked for it.
   */
  const findPrompt = (item: { id: string; title: string; why: string; who: string | null; when: string | null }) =>
    [
      "The user has just marked an item in their daily brief as done. Find the one ClickUp task that is this same piece of work, so it can be closed too. Nobody reads this chat and it is deleted when you answer.",
      `The item (id ${item.id}): "${item.title}"`,
      item.why ? `Why it mattered: ${item.why}` : "",
      [item.who ? `Who: ${item.who}.` : "", item.when ? `Raised: ${item.when}.` : ""].filter(Boolean).join(" "),
      "",
      `1. Search the user's open tasks: \`bb daily-brief clickup-find "<a few words from the item: the person, the client, the thing>"\`. Try two or three different searches. Each line gives a task id, its due date, status, list and name.`,
      "2. A match is a task that describes this same deliverable for the same person or client. A task that is only related, that is broader, or that is one of several steps is not a match.",
      `   If no such task exists, the CRM record the item plainly acts on is the match: the deal the proposal is for, the contact who was sent the thing. Lists whose names contain ${text(cfg.clickupRecordLists, DEFAULT_RECORD_LISTS)} hold these records. The command leaves a dated note on a record and does not move its stage. The record must be for the same person or client and the same deal, not merely the same company.`,
      `3. If exactly one task or record matches beyond doubt, run \`bb daily-brief close-task ${item.id} <task id>\`. That command closes a task and leaves a comment on it; for a CRM record it only leaves the note.`,
      `4. Otherwise run \`bb daily-brief no-task ${item.id} "<the reason in one sentence>"\`. When in doubt, choose this: a client task closed by mistake is worse than one left open.`,
      "",
      "Run exactly one of those two commands, once, then stop. Do not create, edit, move or comment on any ClickUp task yourself, and do not send, post or write anything anywhere else.",
    ]
      .filter((l, n, all) => l !== "" || all[n - 1] !== "")
      .join("\n");
  const closer = {
    // Closing follows a Done only when the user has switched it on and ClickUp is connected.
    connected: () => closeOnDone() && clickup.connected(),
    offNote: () => (closeOnDone() ? "ClickUp is not connected on this Mac." : "Closing ClickUp tasks on Done is switched off in the settings."),
    close: (taskId: string, note: string, recordNote: string) => clickup.close(taskId, note, recordNote),
    note: (taskId: string, text: string) => clickup.note(taskId, text),
    reopen: (taskId: string, prev: string, note: string) => clickup.reopen(taskId, prev, note),
    find: async (item: Parameters<typeof findPrompt>[0], projectId: string) =>
      (
        await bb.sdk.threads.spawn({
          projectId,
          environment: { type: "project-default" },
          providerId: provider(),
          model: briefModel(),
          // Set explicitly from the settings, so the server keeps it instead of the project's remembered default.
          permissionMode: hiddenAccess(),
          executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" },
          title: `ClickUp task for: ${item.title}`.slice(0, 80),
          visibility: "hidden",
          prompt: findPrompt(item),
        })
      ).id,
    drop: (chatId: string) => void bb.sdk.threads.delete({ threadId: chatId, childThreadsConfirmed: true }).catch(() => undefined),
  };
  const brief = createDailyBrief(bb, todo, BRIEF_DIR, bb.sdk.threads, Date.now, { clickupTask: (id) => clickup.task(id) }, closer, { me: yourName });
  const config = () => ({
    yourName: yourName(),
    chatProjectId: text(cfg.chatProject) || null,
    awayProjectId: text(cfg.awayProject) || null,
    provider: provider(),
    askModel: text(cfg.askModel, DEFAULT_MODELS.ask),
    workModel: text(cfg.workModel, DEFAULT_MODELS.work),
    communityUrl: text(cfg.communityUrl),
    closeOnDone: closeOnDone(),
    hiddenChatAccess: hiddenAccess(),
    readers: { email: email.connected(), meetings: granola.connected(), chats: whatsapp.chats().length, clickup: clickup.connected() },
  });
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

  async function readSource(input: { kind: (typeof REF_KINDS)[number]; id: string; account: string | null; title: string | null; from: string | null; to: string | null }): Promise<SourceRecord> {
    const none = (title: string, note: string): SourceRecord => ({ kind: input.kind, title, subtitle: null, link: null, facts: [], parts: [], note });
    if (input.kind === "clickup") return clickup.record(input.id);
    if (input.kind === "email") return input.account ? email.record(input.account, input.id) : none("Email thread", "The brief did not record which inbox this thread is in.");
    if (input.kind === "whatsapp") {
      const to = input.to ?? new Date().toISOString();
      return whatsapp.record(input.id, input.from ?? new Date(new Date(to).getTime() - 7 * 86_400_000).toISOString(), to);
    }
    if (input.kind === "meeting") {
      // A call the brief knows only by day and start time ("2026-11-23T15:30") is looked up in the meeting notes first.
      let id: string | null = input.id;
      const byTime = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})?$/.exec(input.id);
      if (byTime) id = await granola.find(byTime[1], byTime[2] ?? null, input.title ?? "").catch(() => null);
      if (!granola.connected()) return none(input.title ?? "Call", "No meeting-notes reader is set up on this Mac, so only the brief's notes are shown.");
      return id ? granola.record(id) : none(input.title ?? "Call", "This call was not found in the meeting notes, so only the brief's notes are shown.");
    }
    return none(input.title ?? "Record", "This kind of record opens at its source.");
  }

  async function sourcesWindow(from: string, to: string) {
    const [open, closed, cal] = await Promise.all([
      clickup.connected() ? clickup.mine().then((v) => ({ v, e: null as string | null }), (e) => ({ v: [], e: why(e) })) : { v: [], e: null },
      clickup.connected() ? clickup.closed(new Date(from).getTime(), new Date(to).getTime()).then((v) => ({ v, e: null as string | null }), (e) => ({ v: [], e: why(e) })) : { v: [], e: null },
      workspace("calendar_range", { from, to }, z.object({ error: z.string().nullable(), events: z.array(eventSchema) })).then((v) => v, (e) => ({ error: why(e), events: [] })),
    ]);
    return {
      whatsapp: whatsapp.summary(from, to),
      clickup: { connected: clickup.connected(), error: open.e ?? closed.e, openTotal: open.v.length, open: open.v.slice(0, 200), closed: closed.v.slice(0, 200) },
      calendar: { error: cal.error, events: cal.events.slice(0, 200) },
    };
  }

  bb.rpc.register(rpcContract, {
    brief_today: ({ project, day, chatProjectId }) => brief.today(project, day ?? null, chatProjectId ?? null),
    brief_range: ({ from, to }) => brief.range(from, to),
    brief_scan: () => brief.scan(),
    source_read: (input) => readSource(input),
    sources_window: ({ from, to }) => sourcesWindow(from, to),
    brief_progress: () => brief.progress(),
    brief_run: async ({ projectId, day, week }) => {
      if (await brief.running()) throw new Error("A brief is already running.");
      // A failed or timed-out run may still be on record: starting again replaces it and removes its chat.
      await brief.runClear(true);
      const made = await bb.sdk.threads.spawn({
        projectId,
        environment: { type: "project-default" },
        providerId: provider(),
        model: briefModel(),
        // The access from the settings ("auto" unless the user chose "full"), set explicitly, so the
        // server keeps it instead of the project's remembered default.
        permissionMode: hiddenAccess(),
        executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" },
        title: week ? `Week fill ${week.from}` : `Daily brief ${day}`,
        visibility: "hidden",
        prompt: runPrompt(day, week ?? null),
      });
      await brief.runStart(made.id);
      return { threadId: made.id };
    },
    brief_run_clear: async ({ deleteChat }) => {
      await brief.runClear(deleteChat);
      return { ok: true };
    },
    brief_config: () => config(),
    brief_where: async () => {
      // With no away project there is nothing to decide, so the workspace is not asked.
      if (!text(cfg.awayProject)) return { mode: "unknown" as const };
      try {
        const where = await workspace("nas_where", null, z.object({ mode: z.enum(["home", "away"]) }));
        return { mode: where.mode };
      } catch (e) {
        bb.log.warn(`where: ${String(e)}`);
        return { mode: "unknown" as const };
      }
    },
    todo_status: async ({ taskId, status }) => {
      await setStatus(taskId, status);
      return { ok: true };
    },
    todo_link_thread: async ({ taskId, threadId, on }) => {
      await workspace("todo_link_thread", { taskId, threadId, on }, okSchema);
      return { ok: true };
    },
  });

  /* ---------- `bb daily-brief`: how the skill talks to the page ---------- */
  const stepIds = STEPS.map(([id]) => id).join(" ");
  const usage = [
    "Usage:",
    "  bb daily-brief start                    a run begins; every step is waiting",
    '  bb daily-brief step <id> "<note>"       this step is finished; the note says what was read ("41 threads, 6 need you")',
    '  bb daily-brief fail <id> "<why>"        this step\'s source failed ("needs sign-in"); the run goes on',
    "  bb daily-brief save <file.json>         check the brief and keep it; lists every problem if it does not pass",
    "  bb daily-brief finish                   the brief is saved (the very last action)",
    '  bb daily-brief abort "<reason>"         the run cannot produce a brief',
    "  bb daily-brief open [--json]            the last brief's items and whether each is still open",
    "  bb daily-brief done <item-id>           mark one item done (only when the user says so)",
    "  bb daily-brief sources [--json]         the user's settings for the sweep and which of this plugin's readers are connected",
    "  bb daily-brief whatsapp <since> [until] what was said in the chat transcripts set up on this Mac (ISO times); read-only",
    "  bb daily-brief clickup [since]          the user's open ClickUp tasks, and the ones closed since an ISO time; read-only",
    '  bb daily-brief clickup-find "<words>"   the user\'s open ClickUp tasks whose name shares those words, best match first; read-only',
    "  bb daily-brief log [--json]             what the user marked done, with the time and what became of its ClickUp task",
    "  bb daily-brief close-task <item-id> <task-id>   the finder agent's answer: this ClickUp task is the done item; close it (only from the finder's own chat)",
    '  bb daily-brief no-task <item-id> "<why>"        the finder agent\'s answer: no task matches beyond doubt (only from the finder\'s own chat)',
    "",
    `Step ids, in order: ${stepIds}`,
  ].join("\n");

  bb.cli.register({
    name: "daily-brief",
    summary: "Report a daily brief run, save the brief, and read which items are still open",
    commands: [
      { name: "start", summary: "A run begins", usage: "bb daily-brief start" },
      { name: "step", summary: "A step is finished", usage: 'bb daily-brief step <id> "<note>"' },
      { name: "fail", summary: "A step's source failed", usage: 'bb daily-brief fail <id> "<why>"' },
      { name: "save", summary: "Check the brief file and keep it", usage: "bb daily-brief save <file.json>" },
      { name: "finish", summary: "The brief is saved", usage: "bb daily-brief finish" },
      { name: "abort", summary: "The run cannot finish", usage: 'bb daily-brief abort "<reason>"' },
      { name: "open", summary: "The last brief's items and their state", usage: "bb daily-brief open [--json]" },
      { name: "done", summary: "Mark one item done", usage: "bb daily-brief done <item-id>" },
      { name: "sources", summary: "The sweep's settings and which readers are connected", usage: "bb daily-brief sources [--json]" },
      { name: "whatsapp", summary: "What was said in the chat transcripts set up on this Mac", usage: "bb daily-brief whatsapp <since> [until]" },
      { name: "clickup", summary: "Open ClickUp tasks and the ones closed since a time", usage: "bb daily-brief clickup [since]" },
      { name: "clickup-find", summary: "Open ClickUp tasks that match some words", usage: 'bb daily-brief clickup-find "<words>"' },
      { name: "log", summary: "What was marked done, and what became of its ClickUp task", usage: "bb daily-brief log [--json]" },
      { name: "close-task", summary: "Answer for a done item: close this ClickUp task", usage: "bb daily-brief close-task <item-id> <task-id>" },
      { name: "no-task", summary: "Answer for a done item: no task matches", usage: 'bb daily-brief no-task <item-id> "<why>"' },
    ],
    async run(argv, ctx) {
      const json = argv.includes("--json");
      const [command, ...args] = argv.filter((arg) => arg !== "--json");
      if (command === undefined || command === "help" || command === "--help") return { exitCode: 0, stdout: usage };

      if ((PROGRESS_COMMANDS as readonly string[]).includes(command)) {
        const got = reportProgress(BRIEF_DIR, command as ProgressCommand, args);
        return got.ok ? { exitCode: 0, stdout: got.line } : { exitCode: 1, stderr: got.line };
      }

      if (command === "save") {
        const given = args[0];
        if (!given || args.length !== 1) return { exitCode: 1, stderr: "save needs one file: bb daily-brief save <file.json>" };
        const file = path.isAbsolute(given) ? given : ctx.cwd ? path.resolve(ctx.cwd, given) : null;
        if (!file) return { exitCode: 1, stderr: "Give the full path to the brief file." };
        let data: unknown;
        try {
          const raw = fs.readFileSync(file, "utf8");
          if (raw.length > 512_000) return { exitCode: 1, stderr: "The brief file is larger than 500 KB; a brief is one page." };
          data = JSON.parse(raw);
        } catch (e) {
          return { exitCode: 1, stderr: `Cannot read ${file} as JSON: ${e instanceof Error ? e.message : String(e)}` };
        }
        const saved = saveBrief(BRIEF_DIR, data);
        if (!saved.ok) return { exitCode: 1, stderr: [`${saved.problems.length} problem(s); fix them and save again:`, ...saved.problems.slice(0, 40).map((p) => `  - ${p}`)].join("\n") };
        return { exitCode: 0, stdout: `OK: saved ${saved.items} item(s) to ${saved.file}` };
      }

      if (command === "open") {
        const got = await brief.today(null);
        if (!got.brief) return { exitCode: 0, stdout: json ? JSON.stringify({ date: null, generatedAt: null, items: [], error: got.error }) : got.error ?? "No brief yet." };
        const items = got.brief.items.map((it) => ({ id: it.id, group: it.group, kind: it.kind, title: it.title, source: it.source, status: it.gone ? "gone" : it.task?.status ?? "todo" }));
        if (json) return { exitCode: 0, stdout: JSON.stringify({ date: got.brief.date, generatedAt: got.brief.generatedAt, items, error: got.error }) };
        return { exitCode: 0, stdout: [`Last brief: ${got.brief.date}, written ${got.brief.generatedAt}`, ...items.map((it) => `${it.status.padEnd(11)} ${it.id}  ${it.title}`)].join("\n") };
      }

      if (command === "sources") {
        const c = config();
        const collector = text(cfg.collectorCommand);
        if (json) return { exitCode: 0, stdout: JSON.stringify({ yourName: c.yourName || null, communityUrl: c.communityUrl || null, collectorCommand: collector || null, readers: c.readers, closeOnDone: c.closeOnDone, hiddenChatAccess: c.hiddenChatAccess }) };
        const yes = (on: boolean, what: string, off: string) => (on ? what : `not connected (${off})`);
        return {
          exitCode: 0,
          stdout: [
            `Your name: ${c.yourName || "not set (nothing is marked as the user's own)"}`,
            `Community: ${c.communityUrl || "none set (report the community step as \"not set up\")"}`,
            `Collector: ${collector || "none set (read each source with your own tools)"}`,
            "This plugin's own readers (they let the page open a record; the sweep may use any tool you have):",
            `  Chat transcripts: ${yes(c.readers.chats > 0, `${c.readers.chats} chat(s); read them with bb daily-brief whatsapp <since>`, "no chat folder set up")}`,
            `  ClickUp: ${yes(c.readers.clickup, "connected; read it with bb daily-brief clickup <since>", "no token")}`,
            `  Meeting transcripts: ${yes(c.readers.meetings, "connected (Granola script)", "no script")}`,
            `  Email threads: ${yes(c.readers.email, "connected (Gmail through Composio)", "no Composio key")}`,
            `  Close ClickUp tasks on Done: ${c.closeOnDone ? "on" : "off"}`,
            `Hidden chats (the brief, Ask, the week summary, the ClickUp finder) start with ${c.hiddenChatAccess} access.`,
          ].join("\n"),
        };
      }

      if (command === "whatsapp") {
        const since = new Date(args[0] ?? "");
        const until = args[1] ? new Date(args[1]) : new Date();
        if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) return { exitCode: 1, stderr: "whatsapp needs an ISO start time: bb daily-brief whatsapp 2026-11-24T17:00:00+01:00" };
        const chats = whatsapp.chats();
        if (chats.length === 0) return { exitCode: 1, stderr: "No chat transcripts are set up on this Mac (set the chat transcripts folder in the plugin's settings, or the chats are in a skipped folder)." };
        const out = chats.map((c) => {
          const ms = whatsapp.messages(c.id, since.toISOString(), until.toISOString(), 150);
          return { chat: c.id, name: c.name, messages: ms.map((m) => ({ at: m.at, who: m.who, text: m.text.slice(0, 600) })) };
        });
        if (json) return { exitCode: 0, stdout: JSON.stringify(out) };
        return { exitCode: 0, stdout: out.map((c) => [`## ${c.name} (ref kind whatsapp, id ${c.chat}): ${c.messages.length} message(s)`, ...c.messages.map((m) => `${m.at} ${m.who}: ${m.text.replace(/\n/g, " ")}`)].join("\n")).join("\n\n") };
      }

      if (command === "clickup") {
        if (!clickup.connected()) return { exitCode: 1, stderr: "ClickUp is not connected on this Mac (no token in the plugin's settings, CLICKUP_API_TOKEN or ~/.claude.json)." };
        const since = args[0] ? new Date(args[0]) : new Date(Date.now() - 7 * 86_400_000);
        if (Number.isNaN(since.getTime())) return { exitCode: 1, stderr: "clickup takes an optional ISO start time." };
        try {
          const [open, closed] = await Promise.all([clickup.mine(), clickup.closed(since.getTime(), Date.now())]);
          if (json) return { exitCode: 0, stdout: JSON.stringify({ open: open.slice(0, 80), closed: closed.slice(0, 80) }) };
          const line = (t: (typeof open)[number]) => `${t.id}  ${(t.due ?? "no date").padEnd(10)}  ${t.status.padEnd(12).slice(0, 12)}  ${t.list.slice(0, 28).padEnd(28)}  ${t.name.slice(0, 90)}`;
          return { exitCode: 0, stdout: [`Open and assigned to you (${open.length}), soonest due first:`, ...open.slice(0, 80).map(line), "", `Closed since ${since.toISOString()} (${closed.length}):`, ...closed.slice(0, 80).map(line)].join("\n") };
        } catch (e) {
          return { exitCode: 1, stderr: `ClickUp could not be read: ${why(e)}` };
        }
      }

      if (command === "clickup-find") {
        const query = args.join(" ").trim();
        if (!query) return { exitCode: 1, stderr: 'clickup-find needs some words: bb daily-brief clickup-find "Sam proposal onboarding"' };
        if (!clickup.connected()) return { exitCode: 1, stderr: "ClickUp is not connected on this Mac (no token in the plugin's settings, CLICKUP_API_TOKEN or ~/.claude.json)." };
        try {
          const found = await clickup.find(query);
          if (json) return { exitCode: 0, stdout: JSON.stringify(found) };
          if (found.length === 0) return { exitCode: 0, stdout: "No open task of the user's shares those words." };
          return { exitCode: 0, stdout: found.map((t) => `${t.id}  ${(t.due ?? "no date").padEnd(10)}  ${t.status.padEnd(12).slice(0, 12)}  ${t.list.slice(0, 28).padEnd(28)}  ${t.name.slice(0, 110)}`).join("\n") };
        } catch (e) {
          return { exitCode: 1, stderr: `ClickUp could not be read: ${why(e)}` };
        }
      }

      if (command === "log") {
        const rows = await brief.doneLog();
        // The finder chat's id stays private: the close-task check relies on no other chat knowing it.
        if (json) return { exitCode: 0, stdout: JSON.stringify(rows.slice(0, 100).map((r) => ({ ...r, clickup: { ...r.clickup, chat: undefined } }))) };
        if (rows.length === 0) return { exitCode: 0, stdout: "Nothing has been marked done yet." };
        const said = (c: (typeof rows)[number]["clickup"]) => (c.state === "closed" ? `ClickUp task closed: ${c.name}` : c.state === "noted" ? `noted on the ClickUp record (stage unchanged): ${c.name}` : c.state === "already" ? `ClickUp already closed: ${c.name}` : c.state === "pending" ? "an agent is looking for its ClickUp task" : c.state === "failed" ? `ClickUp not changed: ${c.note}` : `no ClickUp task closed${c.note ? ` (${c.note})` : ""}`);
        return { exitCode: 0, stdout: rows.slice(0, 100).map((r) => `${r.at.slice(0, 16).replace("T", " ")}Z  ${r.id}  ${r.title}\n    ${said(r.clickup)}`).join("\n") };
      }

      if (command === "close-task" || command === "no-task") {
        const [itemId, second, ...rest] = args;
        if (!itemId || !second) return { exitCode: 1, stderr: command === "close-task" ? "close-task needs an item id and a task id." : 'no-task needs an item id and a reason: bb daily-brief no-task <item-id> "<why>"' };
        // Only the finder chat recorded for the item may answer; the bb CLI passes the calling chat as ctx.threadId.
        const caller = ctx.threadId ?? null;
        const got = command === "close-task" ? await brief.answer(itemId, second, null, caller) : await brief.answer(itemId, null, [second, ...rest].join(" "), caller);
        return got.ok ? { exitCode: 0, stdout: got.line } : { exitCode: 1, stderr: got.line };
      }

      if (command === "done") {
        const id = args[0];
        if (!id || args.length !== 1) return { exitCode: 1, stderr: "done needs one item id: bb daily-brief done <item-id>" };
        const got = await brief.today(null);
        const item = got.brief?.items.find((it) => it.id === id);
        if (!item?.task) return { exitCode: 1, stderr: `No open item with id ${id}. Run "bb daily-brief open" to see ids.` };
        await setStatus(item.task.id, "done");
        return { exitCode: 0, stdout: `Done: ${item.title}` };
      }

      return { exitCode: 1, stderr: usage };
    },
  });
}
