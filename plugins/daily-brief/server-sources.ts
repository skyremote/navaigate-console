// Direct, read-only reads of the records behind a brief: a ClickUp task, a chat transcript
// (WhatsApp, in whatscribe's format), a Granola call, a Gmail thread. The page shows them in its
// own reader, so nothing has to open in another app. No bb imports, so the parsing is tested on
// its own.
//
// Every reader is optional. Each is set up from the plugin's settings (server.ts passes them in
// as getters, so a change applies at once) and says plainly when it is not connected. Nothing
// here writes anywhere, except the one ClickUp write described below, which is off unless the
// user turns it on. Each read has a short timeout and returns a record with a note when the
// source cannot be reached, so the page can say why instead of showing nothing.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export const REF_KINDS = ["email", "whatsapp", "clickup", "meeting", "skool", "calendar"] as const;
export type RefKind = (typeof REF_KINDS)[number];

const partSchema = z.object({ who: z.string(), at: z.string().nullable(), text: z.string(), mine: z.boolean() });
export const recordSchema = z.object({
  kind: z.enum(REF_KINDS),
  title: z.string(),
  subtitle: z.string().nullable(),
  link: z.string().nullable(),
  /** Short labelled facts shown under the title: status, list, due date. */
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
  /** The record itself, in order: messages in a chat or thread, turns in a call, comments on a task. */
  parts: z.array(partSchema),
  /** Why something is missing, in plain words; null when the read was complete. */
  note: z.string().nullable(),
});
export type SourceRecord = z.infer<typeof recordSchema>;
type Part = z.infer<typeof partSchema>;

const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);
const blank = (kind: RefKind, title: string, note: string): SourceRecord => ({ kind, title, subtitle: null, link: null, facts: [], parts: [], note });
const MAX_TEXT = 6_000;
const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s);
const getJson = async (url: string, headers: Record<string, string>, init?: RequestInit) => {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...headers }, signal: AbortSignal.timeout(25_000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
};

/** A value kept for a while, so a page that polls does not hammer the source. */
function cached<T>(ms: number, now: () => number = Date.now) {
  const store = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string, make: () => Promise<T>): Promise<T> => {
    const hit = store.get(key);
    if (hit && now() - hit.at < ms) return hit.value;
    const value = make();
    store.set(key, { at: now(), value });
    value.catch(() => store.delete(key));
    return value;
  };
}

/* ---------- ClickUp ----------
 * Read-only, with one exception at the end of this section: closing a task the user has marked
 * done in their brief, and reopening it if they undo that (only when the "close on done"
 * setting is on; server.ts decides). The token comes from the plugin's settings, else the
 * environment (CLICKUP_API_TOKEN, CLICKUP_TEAM_ID), else the ClickUp MCP server's entry in
 * ~/.claude.json. It is never logged and never leaves this file.
 */
export const clickupTaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  /** ClickUp's own class for the status: open, custom, done or closed. */
  statusType: z.string(),
  list: z.string(),
  space: z.string().nullable(),
  /** YYYY-MM-DD, local. */
  due: z.string().nullable(),
  closedAt: z.string().nullable(),
  url: z.string(),
  assignees: z.array(z.string()),
});
export type ClickupTask = z.infer<typeof clickupTaskSchema>;
export const isClosed = (t: Pick<ClickupTask, "statusType">) => t.statusType === "done" || t.statusType === "closed";

/** What the ClickUp reader is given from the plugin's settings. Empty values fall back as described above. */
export type ClickupSettings = { token: string; team: string; me: string; recordLists: string };
const noClickupSettings = (): ClickupSettings => ({ token: "", team: "", me: "", recordLists: "" });

function clickupAuth(set: ClickupSettings): { token: string; team: string } | null {
  let token = set.token.trim() || process.env.CLICKUP_API_TOKEN?.trim() || "";
  let team = set.team.trim() || process.env.CLICKUP_TEAM_ID?.trim() || "";
  if (!token || !team) {
    try {
      const env = (JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8")) as { mcpServers?: Record<string, { env?: Record<string, string> }> }).mcpServers?.clickup?.env ?? {};
      token ||= env.CLICKUP_API_TOKEN ?? "";
      team ||= env.CLICKUP_TEAM_ID ?? "";
    } catch {
      /* no file: handled below */
    }
  }
  return token && team ? { token, team } : null;
}

const localDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA");
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** One ClickUp task from the API's shape. Exported for the tests. */
export function toClickupTask(raw: Record<string, unknown>): ClickupTask {
  const status = (raw.status ?? {}) as { status?: string; type?: string };
  const due = num(raw.due_date);
  const closed = num(raw.date_closed) ?? num(raw.date_done);
  const id = String(raw.id ?? "");
  return {
    id,
    name: String(raw.name ?? "").slice(0, 300),
    status: String(status.status ?? ""),
    statusType: String(status.type ?? ""),
    list: String((raw.list as { name?: string } | undefined)?.name ?? ""),
    space: null,
    due: due && Number.isFinite(due) ? localDay(due) : null,
    closedAt: closed && Number.isFinite(closed) ? new Date(closed).toISOString() : null,
    url: String(raw.url ?? `https://app.clickup.com/t/${id}`),
    assignees: ((raw.assignees as Array<{ username?: string }> | undefined) ?? []).map((a) => String(a.username ?? "")).filter(Boolean),
  };
}

/**
 * Open tasks in the order that matters today: due in the last 30 days or ahead, soonest first;
 * then tasks with no date; then the long-overdue ones, newest first. Exported for the tests.
 */
export function orderOpen(tasks: ClickupTask[], today: string = localDay(Date.now())): ClickupTask[] {
  const floor = localDay(new Date(`${today}T12:00:00`).getTime() - 30 * 86_400_000);
  const rank = (t: ClickupTask) => (t.due === null ? 1 : t.due >= floor ? 0 : 2);
  return [...tasks].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? (b.due ?? "").localeCompare(a.due ?? "") : (a.due ?? "").localeCompare(b.due ?? "")));
}

/** The record lists used when the setting is left empty. */
export const DEFAULT_RECORD_LISTS = "Deals, Contacts, Prospects, Pipeline";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Lists that hold records (a CRM's deals, contacts and prospects), not work to finish. A list is
 * one when its name contains a word from the comma-separated setting, ignoring a leading number
 * ("1. Deals"). Exported for the tests.
 */
export const isRecordList = (list: string, names: string = DEFAULT_RECORD_LISTS) => {
  const words = (names.trim() || DEFAULT_RECORD_LISTS).split(/[,\n]/).map((w) => w.trim()).filter(Boolean);
  const name = list.replace(/^\s*\d+\.?\s*/, "");
  return words.some((w) => new RegExp(`(^|[^a-z0-9])${escapeRe(w)}`, "i").test(name));
};
/** Whether a person's name (a chat sender, a task commenter) is the user's own. Exported for the tests. */
export const isMe = (who: string, me: string) => {
  const mine = me.trim().toLowerCase();
  const them = who.trim().toLowerCase();
  if (!mine || !them) return false;
  return them === mine || them === mine.split(/\s+/)[0] || them.startsWith(`${mine} `) || mine.startsWith(`${them} `);
};

const STOP = new Set(["the", "and", "for", "with", "his", "her", "from", "that", "this", "send", "into", "today", "todays", "about", "them", "they", "have", "will", "was", "are", "ask", "how", "when", "whether", "tell", "what", "who"]);
/** The words of a title worth matching on. Exported for the tests. */
export const wordsOf = (text: string): string[] => Array.from(new Set(text.toLowerCase().replace(/['’]s\b/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w))));
/** How many of those words a task's name holds. Exported for the tests. */
export const matchScore = (words: string[], name: string): number => {
  const hay = new Set(wordsOf(name));
  return words.filter((w) => hay.has(w)).length;
};

export function createClickup(settings: () => ClickupSettings = noClickupSettings) {
  let hold = cached<unknown>(3 * 60_000);
  const api = async (p: string, write?: { method: "PUT" | "POST"; body: unknown }) => {
    const auth = clickupAuth(settings());
    if (!auth) throw new Error("ClickUp is not connected: set its token and team id in the plugin's settings");
    return getJson(`https://api.clickup.com/api/v2${p.replace("{team}", auth.team)}`, { Authorization: auth.token }, write ? { method: write.method, body: JSON.stringify(write.body) } : undefined);
  };
  const comment = (id: string, text: string) => api(`/task/${encodeURIComponent(id)}/comment`, { method: "POST", body: { comment_text: text, notify_all: false } }).catch(() => undefined);
  const me = () => hold("me", async () => String(((await api("/user")).user as { id?: unknown }).id ?? "")) as Promise<string>;
  const pages = async (query: string, max = 3) => {
    const out: ClickupTask[] = [];
    for (let page = 0; page < max; page++) {
      const got = await api(`/team/{team}/task?${query}&subtasks=true&page=${page}`);
      const rows = (got.tasks as Array<Record<string, unknown>> | undefined) ?? [];
      out.push(...rows.map(toClickupTask));
      if (got.last_page !== false || rows.length === 0) break;
    }
    return out;
  };

  return {
    connected: () => clickupAuth(settings()) !== null,
    /** Open tasks of the user's whose name shares words with the query, best match first. For finding the task behind a brief item. */
    find: async (query: string, max = 25): Promise<ClickupTask[]> => {
      const words = wordsOf(query);
      const all = (await hold("mine", async () => orderOpen((await pages(`assignees[]=${await me()}&include_closed=false&order_by=due_date&reverse=true`, 6)).filter((t) => !isClosed(t))))) as ClickupTask[];
      return all
        .map((t) => ({ t, n: matchScore(words, `${t.name} ${t.list}`) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .slice(0, max)
        .map((x) => x.t);
    },
    /**
     * The one write: close a task because the user marked its item done. It is set to its list's
     * own "done" status and gets a comment saying where the change came from. A task that is
     * already closed is left alone. Returns the status it had, so an undo can put it back.
     */
    close: async (id: string, note: string, recordNote: string): Promise<{ state: "closed" | "already" | "noted"; prev: string | null; name: string }> => {
      const raw = await api(`/task/${encodeURIComponent(id)}`);
      const task = toClickupTask(raw);
      if (isClosed(task)) return { state: "already", prev: null, name: task.name };
      // A deal, a contact or a prospect is a record of a relationship, not a piece of work. Finishing one item does not
      // end the deal, so the record keeps its stage and gets a dated note of what was done.
      if (isRecordList(task.list, settings().recordLists)) {
        await api(`/task/${encodeURIComponent(id)}/comment`, { method: "POST", body: { comment_text: recordNote, notify_all: false } });
        return { state: "noted", prev: null, name: task.name };
      }
      const listId = String((raw.list as { id?: unknown } | undefined)?.id ?? "");
      const statuses = ((await api(`/list/${encodeURIComponent(listId)}`)).statuses as Array<{ status?: string; type?: string }> | undefined) ?? [];
      const done = statuses.find((s) => s.type === "done") ?? statuses.find((s) => s.type === "closed");
      if (!done?.status) throw new Error(`the list "${task.list}" has no done status`);
      await api(`/task/${encodeURIComponent(id)}`, { method: "PUT", body: { status: done.status } });
      await comment(id, note);
      hold = cached<unknown>(3 * 60_000);
      return { state: "closed", prev: task.status, name: task.name };
    },
    /** A plain comment, for telling a record that an item was put back. */
    note: async (id: string, text: string): Promise<void> => void (await comment(id, text)),
    /** Put a task this plugin closed back to the status it had. */
    reopen: async (id: string, prev: string, note: string): Promise<void> => {
      await api(`/task/${encodeURIComponent(id)}`, { method: "PUT", body: { status: prev } });
      await comment(id, note);
      hold = cached<unknown>(3 * 60_000);
    },
    task: (id: string) => hold(`task:${id}`, async () => toClickupTask(await api(`/task/${encodeURIComponent(id)}`))) as Promise<ClickupTask>,
    /** Open tasks assigned to the user (the token's owner), soonest due first. */
    mine: () =>
      hold("mine", async () =>
        // ClickUp's "not closed" still returns tasks whose status is of the done kind (complete, shipped), so those are dropped here.
        orderOpen((await pages(`assignees[]=${await me()}&include_closed=false&order_by=due_date&reverse=true`, 6)).filter((t) => !isClosed(t))),
      ) as Promise<ClickupTask[]>,
    /** Tasks of the user's that were closed between two times. */
    closed: (fromMs: number, toMs: number) =>
      hold(`closed:${fromMs}:${toMs}`, async () => (await pages(`assignees[]=${await me()}&include_closed=true&date_done_gt=${fromMs}&date_done_lt=${toMs}`)).filter(isClosed)) as Promise<ClickupTask[]>,
    /** A task with its description and latest comments, for the reader. */
    record: async (id: string): Promise<SourceRecord> => {
      try {
        const raw = await api(`/task/${encodeURIComponent(id)}`);
        const t = toClickupTask(raw);
        const parts: Part[] = [];
        const body = String(raw.text_content ?? raw.description ?? "").trim();
        if (body) parts.push({ who: "Description", at: null, text: clip(body), mine: false });
        const comments = ((await api(`/task/${encodeURIComponent(id)}/comment`).catch((): Record<string, unknown> => ({}))).comments as Array<{ comment_text?: string; user?: { username?: string }; date?: string }> | undefined) ?? [];
        for (const c of comments.slice(0, 12).reverse()) {
          const at = num(c.date);
          parts.push({ who: String(c.user?.username ?? "Comment"), at: at ? new Date(at).toISOString() : null, text: clip(String(c.comment_text ?? "").trim(), 2_000), mine: isMe(String(c.user?.username ?? ""), settings().me) });
        }
        return {
          kind: "clickup",
          title: t.name,
          subtitle: t.list || null,
          link: t.url,
          facts: [
            { label: "Status", value: t.status || "unknown" },
            ...(t.due ? [{ label: "Due", value: t.due }] : []),
            ...(t.assignees.length ? [{ label: "With", value: t.assignees.join(", ") }] : []),
            ...(t.closedAt ? [{ label: "Closed", value: localDay(new Date(t.closedAt).getTime()) }] : []),
          ],
          parts,
          note: null,
        };
      } catch (e) {
        return blank("clickup", "ClickUp task", `ClickUp could not be read: ${said(e)}`);
      }
    },
  };
}
export type Clickup = ReturnType<typeof createClickup>;

/* ---------- WhatsApp (chat transcripts) ----------
 * A chat-export tool such as whatscribe keeps each chat it follows as a transcript.jsonl on this
 * Mac. Its folder of chat configs holds one JSON file per chat:
 *   { "id": "...", "their_name": "...", "my_name": "...", "output_dir": "/path/to/chat" }
 * and output_dir/transcript.jsonl holds one message per line:
 *   { "at": "ISO time", "who": "...", "type": "text" | "voice" | "media", "text": "...", "label": "..." }
 * Any tool that writes this shape works. Reading the files needs no extra macOS permission.
 */
const waLine = z.object({ at: z.string(), who: z.string(), type: z.string().default("text"), text: z.string().default(""), label: z.string().optional() });
export type WaMessage = { at: string; who: string; text: string; mine: boolean };
export type WaChat = { id: string; name: string; dir: string; me: string };

/** One line of a chat transcript, or null when it is not a message. Exported for the tests. */
export function parseWaLine(line: string, me: string): WaMessage | null {
  if (!line.trim()) return null;
  try {
    const m = waLine.safeParse(JSON.parse(line));
    if (!m.success) return null;
    const text = (m.data.text || m.data.label || "").trim();
    if (!text) return null;
    return { at: m.data.at, who: m.data.who, text: m.data.type === "voice" ? `Voice note: ${text}` : text, mine: isMe(m.data.who, me) };
  } catch {
    return null;
  }
}

/** Where chat configs are looked for when the setting is left empty. */
export const DEFAULT_CHAT_DIR = path.join(os.homedir(), ".config", "whatscribe");
const expand = (p: string) => (p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
/** The folders, one per line or comma, whose chats are never read (a slow network share, say). Exported for the tests. */
export const skipList = (text: string) => text.split(/[\n,]/).map((s) => expand(s.trim())).filter(Boolean);

export type ChatSettings = { dir: string; me: string; skip: string };

export function createWhatsapp(settings: string | (() => ChatSettings) = DEFAULT_CHAT_DIR) {
  const files = new Map<string, { stamp: string; messages: WaMessage[] }>();
  const set = (): ChatSettings => (typeof settings === "string" ? { dir: settings, me: "", skip: "" } : settings());

  function chats(): WaChat[] {
    const { dir, me, skip } = set();
    const configDir = expand(dir.trim()) || DEFAULT_CHAT_DIR;
    const skipped = skipList(skip);
    let names: string[];
    try {
      names = fs.readdirSync(configDir).filter((f) => f.endsWith(".json")).sort();
    } catch {
      return [];
    }
    const out: WaChat[] = [];
    for (const name of names) {
      try {
        const c = JSON.parse(fs.readFileSync(path.join(configDir, name), "utf8")) as { id?: string; chat_name?: string; their_name?: string; output_dir?: string; my_name?: string };
        if (!c.output_dir || skipped.some((p) => c.output_dir === p || c.output_dir?.startsWith(p.endsWith("/") ? p : `${p}/`))) continue;
        out.push({ id: String(c.id ?? name.replace(/\.json$/, "")), name: String(c.their_name || c.chat_name || name), dir: c.output_dir, me: String(c.my_name || me) });
      } catch {
        /* a broken config is skipped */
      }
    }
    return out;
  }

  function read(chat: WaChat): WaMessage[] {
    const file = path.join(chat.dir, "transcript.jsonl");
    let stamp: string;
    try {
      const st = fs.statSync(file);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      return [];
    }
    const hit = files.get(file);
    if (hit && hit.stamp === stamp) return hit.messages;
    const messages = fs.readFileSync(file, "utf8").split("\n").flatMap((l) => parseWaLine(l, chat.me) ?? []);
    files.set(file, { stamp, messages });
    return messages;
  }

  const between = (chat: WaChat, fromIso: string, toIso: string) => {
    const from = new Date(fromIso).getTime();
    const to = new Date(toIso).getTime();
    return read(chat).filter((m) => {
      const t = new Date(m.at).getTime();
      return t >= from && t < to;
    });
  };

  return {
    chats,
    /** Each followed chat with what was said in the window: counts and the last line. */
    summary: (fromIso: string, toIso: string) =>
      chats().map((c) => {
        const ms = between(c, fromIso, toIso);
        return { id: c.id, name: c.name, total: ms.length, mine: ms.filter((m) => m.mine).length, last: ms.at(-1) ?? null };
      }),
    messages: (chatId: string, fromIso: string, toIso: string, max = 400): WaMessage[] => {
      const chat = chats().find((c) => c.id === chatId);
      return chat ? between(chat, fromIso, toIso).slice(-max) : [];
    },
    record: (chatId: string, fromIso: string, toIso: string): SourceRecord => {
      const chat = chats().find((c) => c.id === chatId);
      if (!chat) return blank("whatsapp", "WhatsApp", "This chat is not one of the chat transcripts set up on this Mac.");
      const ms = between(chat, fromIso, toIso);
      const shown = ms.slice(-300);
      return {
        kind: "whatsapp",
        title: chat.name,
        subtitle: `${ms.length} message${ms.length === 1 ? "" : "s"} in this window`,
        link: null,
        facts: [],
        parts: shown.map((m) => ({ who: m.who, at: m.at, text: clip(m.text, 2_000), mine: m.mine })),
        note: ms.length === 0 ? "Nothing was said in this chat in the window." : ms.length > shown.length ? `Showing the last ${shown.length} of ${ms.length} messages.` : null,
      };
    },
  };
}
export type Whatsapp = ReturnType<typeof createWhatsapp>;

/* ---------- Granola (meeting transcripts) ----------
 * A local Granola script, run read-only with python3. It must answer
 *   <script> recent <n> --json                  [{ "id", "title", "date" }]
 *   <script> transcript <id> [--me <name>] --json   { "title", "date", "transcript": "Name: text\n..." }
 * It holds its own API key; the key never passes through this plugin. The script's path is a
 * setting; left empty, a granola-transcripts skill in ~/.claude/skills is used if one is there.
 */
export const DEFAULT_GRANOLA = path.join(os.homedir(), ".claude", "skills", "granola-transcripts", "scripts", "granola.py");

/** "Alex: hello\nOthers: hi" into turns. Exported for the tests. */
export function parseTranscript(text: string, me: string): Part[] {
  const parts: Part[] = [];
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z][\w .'-]{0,30}):\s+(.*)$/.exec(line);
    if (m) parts.push({ who: m[1], at: null, text: m[2], mine: isMe(m[1], me) });
    else if (line.trim() && parts.length) parts[parts.length - 1].text += `\n${line}`;
    else if (line.trim()) parts.push({ who: "", at: null, text: line, mine: false });
  }
  return parts;
}

export type MeetingSettings = { script: string; me: string };

export function createGranola(settings: string | (() => MeetingSettings) = DEFAULT_GRANOLA) {
  const hold = cached<unknown>(10 * 60_000);
  const set = (): MeetingSettings => (typeof settings === "string" ? { script: settings, me: "" } : settings());
  const scriptPath = () => expand(set().script.trim()) || DEFAULT_GRANOLA;
  const run = (args: string[]) =>
    new Promise<unknown>((resolve, reject) => {
      const script = scriptPath();
      if (!fs.existsSync(script)) return reject(new Error("no meeting-notes script is set up on this Mac (see the plugin's settings)"));
      execFile("python3", [script, ...args, "--json"], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).trim().split("\n").at(-1) ?? "Granola failed"));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("Granola gave an answer that could not be read"));
        }
      });
    });
  const recent = () => hold("recent", () => run(["recent", "80"])) as Promise<Array<{ id: string; title: string; date: string }>>;

  return {
    connected: () => fs.existsSync(scriptPath()),
    /** The Granola id of a call the brief only knows by day and start time ("2026-11-23", "15:30"). */
    find: async (date: string, start: string | null, title: string): Promise<string | null> => {
      const rows = await recent();
      const sameDay = rows.filter((r) => r.date.startsWith(date));
      const byTime = start ? sameDay.filter((r) => r.date.slice(11, 16) === start) : [];
      if (byTime.length === 1) return byTime[0].id;
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      return (byTime.length ? byTime : sameDay).find((r) => norm(r.title).slice(0, 24) === norm(title).slice(0, 24))?.id ?? null;
    },
    record: async (id: string): Promise<SourceRecord> => {
      try {
        const me = set().me.trim();
        const got = (await hold(`t:${id}:${me}`, () => run(["transcript", id, ...(me ? ["--me", me] : [])]))) as { title?: string; date?: string; transcript?: string };
        const parts = parseTranscript(String(got.transcript ?? ""), me);
        return { kind: "meeting", title: String(got.title ?? "Call"), subtitle: got.date ?? null, link: null, facts: [], parts, note: parts.length ? null : "Granola holds no transcript for this call." };
      } catch (e) {
        return blank("meeting", "Call transcript", `The transcript could not be read: ${said(e)}`);
      }
    },
  };
}
export type Granola = ReturnType<typeof createGranola>;

/* ---------- Email ----------
 * One Gmail thread through a Composio connection: the key from the plugin's settings, else
 * COMPOSIO_API_KEY in the environment. Without one, email items still show; their threads open
 * at the source instead of in the reader.
 */
const composioKey = (fromSettings: string): string | null => fromSettings.trim() || process.env.COMPOSIO_API_KEY?.trim() || null;

/** Mail text without markup or the quoted history under a reply. Exported for the tests. */
export function tidyMail(text: string): string {
  let t = /<\w+[^>]*>/.test(text) ? text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"') : text;
  const cut = t.search(/\n(On .{5,80} wrote:|From: .+\n(Sent|Date): |-{2,} ?Original Message ?-{2,}|_{10,})/);
  if (cut > 40) t = t.slice(0, cut);
  return t.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function createEmail(key: () => string = () => "") {
  const hold = cached<unknown>(5 * 60_000);
  const api = (key: string, p: string, body?: unknown) => getJson(`https://backend.composio.dev/api/v3${p}`, { "x-api-key": key }, body ? { method: "POST", body: JSON.stringify(body) } : undefined);
  return {
    connected: () => composioKey(key()) !== null,
    record: async (account: string, threadId: string): Promise<SourceRecord> => {
      try {
        const apiKey = composioKey(key());
        if (!apiKey) throw new Error("no mail reader is set up (add a Composio key in the plugin's settings)");
        const conns = (await hold("conns", () => api(apiKey, "/connected_accounts?toolkit_slugs=gmail&limit=50"))) as { items?: Array<{ id: string; status: string; user_id: string }> };
        const conn = (conns.items ?? []).find((c) => c.status === "ACTIVE" && c.user_id === account);
        if (!conn) throw new Error(`${account} is not connected`);
        const got = (await hold(`th:${account}:${threadId}`, () => api(apiKey, "/tools/execute/GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { connected_account_id: conn.id, user_id: conn.user_id, arguments: { thread_id: threadId } }))) as {
          successful?: boolean;
          error?: string | null;
          data?: { messages?: Array<{ sender?: string; subject?: string; messageText?: string; messageTimestamp?: string; preview?: { body?: string } }> };
        };
        if (got.successful === false) throw new Error(String(got.error ?? "Gmail refused the read"));
        const messages = got.data?.messages ?? [];
        return {
          kind: "email",
          title: String(messages[0]?.subject ?? "Email thread"),
          subtitle: account,
          link: `https://mail.google.com/mail/u/${account}/#all/${threadId}`,
          facts: [],
          parts: messages.map((m) => {
            const who = String(m.sender ?? "").replace(/\s*<[^>]+>/, "") || String(m.sender ?? "");
            return { who, at: m.messageTimestamp ?? null, text: clip(tidyMail(String(m.messageText ?? m.preview?.body ?? ""))), mine: String(m.sender ?? "").toLowerCase().includes(account.toLowerCase()) };
          }),
          note: messages.length ? null : "The thread came back empty.",
        };
      } catch (e) {
        return blank("email", "Email thread", `The thread could not be read: ${said(e)}`);
      }
    },
  };
}
export type Email = ReturnType<typeof createEmail>;
