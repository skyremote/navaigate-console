// Server-only: reads Navi's local database and the workspace's filed copies.
// Read-only against Navi. Uses the macOS sqlite3 CLI (always present, no
// native module to match against bb's runtime) and plain fs for the notes.
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const IS_WINDOWS = process.platform === "win32";

/**
 * Navi keeps its database in the app data folder Tauri picks for each system.
 * On Windows, installs from before the identifier changed keep their old
 * com.navaigate.navi folder (Navi's paths.rs, choose_data_dir), so use it when
 * only that one has a database.
 */
function windowsDefaultDb(): string {
  const appData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  const current = join(appData, "com.goodlad.navi", "navi.db");
  const older = join(appData, "com.navaigate.navi", "navi.db");
  return !existsSync(current) && existsSync(older) ? older : current;
}
export const DEFAULT_DB = IS_WINDOWS
  ? windowsDefaultDb()
  : join(homedir(), "Library/Application Support/com.goodlad.navi/navi.db");
export const DEFAULT_NOTES_DIR = join(homedir(), "Documents", "Navi Filed Notes");

/** The helper ships inside this plugin; find it beside the built server, wherever bb installed it. */
function bundledLiveScript(): string {
  const rel = join("companion-skills", "navi-live", "navi_live.py");
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const up of [join(here, ".."), here, join(here, "..", "..")]) {
      const candidate = join(up, rel);
      if (existsSync(candidate)) return candidate;
    }
    return join(here, "..", rel);
  } catch {
    return rel;
  }
}
export const DEFAULT_LIVE_SCRIPT = bundledLiveScript();

export interface NaviPaths {
  db: string;
  notesDir: string;
  liveScript: string;
}

export interface TranscriptLine {
  atMs: number;
  who: string;
  text: string;
  /**
   * Speaker name: from an imported source (Granola), or a per-line label saved
   * in the shared Navi library. Absent when nobody named the line, so an
   * unnamed own line still reads "You".
   */
  speaker?: string;
  /** Index of this line in Navi's raw stored transcript, before echo removal. Labels use it. */
  lineIndex?: number;
}

/** Where an imported note came from (Granola). Null for notes Navi recorded itself. */
export interface MeetingSource {
  provider: string;
  url: string | null;
  folders: string[];
}

/** What the list, the badge and the mention menu need about one meeting. */
export interface MeetingSummary {
  id: string;
  title: string;
  createdAt: string;
  durationMin: number;
  status: string;
  live: boolean;
  attendees: string[];
  topics: string[];
  meetingType: string | null;
  calendarEvent: string | null;
  /** Absolute path of the filed copy (inside the configured notes folder), or null when not filed yet. */
  filedPath: string | null;
  /** First sentence or two of Navi's summary. */
  blurb: string;
  hasContent: boolean;
  source: MeetingSource | null;
}

export interface MeetingDetail extends MeetingSummary {
  notesMd: string;
  myNotes: string;
  transcript: TranscriptLine[];
  transcriptLineCount: number;
  echoDropped: number;
  /** Lines whose speaker name comes from a saved label in the shared library. */
  labelledLines: number;
}

const ID_RE = /^[0-9a-fA-F-]{8,64}$/;
export function isMeetingId(id: string): boolean {
  return ID_RE.test(id);
}

function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; maxBuffer?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeoutMs ?? 8000,
        maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

// Windows has no sqlite3 command, so there the database is read with Node's
// built-in SQLite (Node 22.13 or later), opened read-only. The Mac keeps the
// sqlite3 command it has always used. NAVI_SQLITE=node forces the Node reader
// (used to compare the two readers on one database).
const useNodeSqlite = IS_WINDOWS || process.env.NAVI_SQLITE === "node";

type SqliteModule = {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(): unknown[] };
    close(): void;
  };
};
let sqliteModule: Promise<SqliteModule> | null = null;

async function nodeQuery<T>(db: string, sql: string): Promise<T[]> {
  sqliteModule ??= (import("node:sqlite" as string) as Promise<SqliteModule>).catch(() => {
    sqliteModule = null;
    throw new Error(
      `Reading Navi needs Node 22.13 or later on this computer (bb is running Node ${process.versions.node}). Update Node, then restart bb.`,
    );
  });
  const { DatabaseSync } = await sqliteModule;
  if (!existsSync(db)) throw new Error(`No Navi database at ${db}. Open Navi once, or set "Navi database" in the plugin settings.`);
  const handle = new DatabaseSync(db, { readOnly: true });
  try {
    return handle.prepare(sql).all() as T[];
  } finally {
    handle.close();
  }
}

async function query<T>(db: string, sql: string): Promise<T[]> {
  if (useNodeSqlite) return nodeQuery<T>(db, sql);
  const out = await run("/usr/bin/sqlite3", ["-readonly", "-json", db, sql]);
  const trimmed = out.trim();
  return trimmed === "" ? [] : (JSON.parse(trimmed) as T[]);
}

// ---------- workspace front matter ----------

interface FiledNote {
  path: string;
  attendees: string[];
  topics: string[];
  meetingType: string | null;
  calendarEvent: string | null;
}

function parseList(value: string): string[] {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (inner.trim() === "") return [];
  return inner
    .split(",")
    .map((part) => part.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function unquote(value: string): string | null {
  const v = value.trim().replace(/^["']|["']$/g, "");
  return v === "" || v === "null" ? null : v;
}

let filedCache: { key: string; map: Map<string, FiledNote> } | null = null;

export async function filedNotes(
  notesDir: string,
): Promise<Map<string, FiledNote>> {
  let names: string[];
  try {
    names = (await readdir(notesDir)).filter((n) => n.endsWith(".md"));
  } catch {
    return new Map();
  }
  const dirStat = await stat(notesDir).catch(() => null);
  const key = `${notesDir}:${names.length}:${dirStat?.mtimeMs ?? 0}`;
  if (filedCache && filedCache.key === key) return filedCache.map;
  const map = new Map<string, FiledNote>();
  await Promise.all(
    names.map(async (name) => {
      const text = await readFile(join(notesDir, name), "utf8").catch(() => "");
      if (!text.startsWith("---")) return;
      const end = text.indexOf("\n---", 3);
      if (end < 0) return;
      const fm: Record<string, string> = {};
      for (const line of text.slice(3, end).split("\n")) {
        const m = /^([a-z_]+):\s*(.*)$/.exec(line);
        if (m) fm[m[1]!] = m[2]!;
      }
      const id = fm.navi_id ? unquote(fm.navi_id) : null;
      if (!id) return;
      map.set(id, {
        path: join(notesDir, name),
        attendees: fm.attendees ? parseList(fm.attendees) : [],
        topics: fm.topics ? parseList(fm.topics) : [],
        meetingType: fm.meeting_type ? unquote(fm.meeting_type) : null,
        calendarEvent: fm.calendar_event ? unquote(fm.calendar_event) : null,
      });
    }),
  );
  filedCache = { key, map };
  return map;
}

// ---------- Navi database ----------

interface Row {
  id: string;
  title: string;
  created_at: string;
  duration_ms: number;
  status: string;
  ts: number;
  tlen: number;
  nlen: number;
  blurb: string;
  extras: string | null;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Reads extras.importedSource, which the native app writes for imported notes (Granola). */
export function importedOf(extras: string | null): { source: MeetingSource; attendees: string[] } | null {
  if (!extras) return null;
  let s: Record<string, unknown> | undefined;
  try {
    s = (JSON.parse(extras) as { importedSource?: Record<string, unknown> } | null)?.importedSource;
  } catch {
    return null;
  }
  if (!s || typeof s.provider !== "string" || s.provider === "") return null;
  return {
    source: {
      provider: s.provider,
      url: typeof s.url === "string" ? s.url : null,
      folders: strings(s.folders),
    },
    attendees: strings(s.attendees),
  };
}

function blurbOf(notesMd: string): string {
  const m = /## Summary\s*\n+([\s\S]*?)(\n## |$)/.exec(notesMd);
  const para = (m ? m[1]! : notesMd.replace(/^#.*\n/, "")).trim();
  const sentences = para.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
  return sentences.length > 280 ? `${sentences.slice(0, 277)}...` : sentences;
}

function isLiveStatus(status: string): boolean {
  return status === "recording" || status === "writing";
}

function minutesSince(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.round((Date.now() - t) / 60000));
}

export async function listMeetings(paths: NaviPaths): Promise<MeetingSummary[]> {
  const rows = await query<Row>(
    paths.db,
    `select id, title, created_at, duration_ms, status, ts, extras,
       length(transcript) as tlen, length(notes_md) as nlen,
       substr(notes_md, 1, 1500) as blurb
     from notes order by ts desc`,
  );
  const filed = await filedNotes(paths.notesDir);
  // Navi's ts is last-modified; order by when the call started instead.
  rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return rows.map((r) => {
    const f = filed.get(r.id);
    const imported = importedOf(r.extras);
    const live = isLiveStatus(r.status);
    return {
      id: r.id,
      title: r.title || "Untitled call",
      createdAt: r.created_at,
      durationMin: live
        ? minutesSince(r.created_at)
        : Math.round(r.duration_ms / 60000),
      status: r.status,
      live,
      attendees: [...new Set([...(f?.attendees ?? []), ...(imported?.attendees ?? [])])],
      topics: f?.topics ?? [],
      meetingType: f?.meetingType ?? null,
      calendarEvent: f?.calendarEvent ?? null,
      filedPath: f?.path ?? null,
      blurb: blurbOf(r.blurb ?? ""),
      hasContent: r.tlen > 2 || r.nlen > 0,
      source: imported?.source ?? null,
    };
  });
}

export function matchesQuery(m: MeetingSummary, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (needle === "") return true;
  const hay = [
    m.title,
    m.createdAt.slice(0, 10),
    m.calendarEvent ?? "",
    m.meetingType ?? "",
    m.source?.provider ?? "",
    ...(m.source?.folders ?? []),
    ...m.attendees,
    ...m.topics,
    m.blurb,
  ]
    .join(" ")
    .toLowerCase();
  return needle.split(/\s+/).every((word) => hay.includes(word));
}

// Echo removal, ported from navi_live.py: drop a line when most of its words
// already appeared on the other audio channel in the prior few seconds.
function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}
export function dedupe(lines: TranscriptLine[]): {
  kept: TranscriptLine[];
  dropped: number;
} {
  const kept: TranscriptLine[] = [];
  let dropped = 0;
  for (const line of lines) {
    const w = words(line.text);
    if (w.length >= 3) {
      const pool = new Set<string>();
      for (let i = kept.length - 1; i >= 0; i--) {
        const k = kept[i]!;
        if (line.atMs - k.atMs > 8000) break;
        if (k.who !== line.who) for (const x of words(k.text)) pool.add(x);
      }
      if (pool.size > 0) {
        const hit = w.filter((x) => pool.has(x)).length / w.length;
        if (hit >= 0.6) {
          dropped++;
          continue;
        }
      }
    }
    kept.push(line);
  }
  return { kept, dropped };
}

interface FullRow extends Row {
  notes_md: string;
  my_notes: string;
  transcript: string;
}

/**
 * Per-line speaker labels from the shared library, keyed by raw line index.
 * Names that differ only in case or spacing are merged to one spelling (the
 * most used, then the first seen), so "sarah" and "Sarah " read as one person.
 */
export function mergeLabels(labels: { lineIndex: number; name: string }[]): Map<number, string> {
  const clean = (n: string) => n.replace(/\s+/g, " ").trim();
  const tally = new Map<string, Map<string, number>>();
  for (const l of labels) {
    const name = clean(l.name);
    if (!name) continue;
    const key = name.toLowerCase();
    const spellings = tally.get(key) ?? new Map<string, number>();
    spellings.set(name, (spellings.get(name) ?? 0) + 1);
    tally.set(key, spellings);
  }
  const canonical = new Map<string, string>();
  for (const [key, spellings] of tally) {
    let best = "";
    let n = -1;
    for (const [spelling, count] of spellings) if (count > n) [best, n] = [spelling, count];
    canonical.set(key, best);
  }
  const out = new Map<number, string>();
  for (const l of labels) {
    const name = clean(l.name);
    if (!name || !Number.isInteger(l.lineIndex) || l.lineIndex < 0) continue;
    out.set(l.lineIndex, canonical.get(name.toLowerCase()) ?? name);
  }
  return out;
}

/**
 * Reads one meeting. A live call can be read as "live"; returns the stored
 * row id either way. Pass `labels` (from the shared library) to name lines.
 */
export async function getMeeting(
  paths: NaviPaths,
  id: string,
  labels?: Map<number, string>,
): Promise<MeetingDetail | null> {
  let row: FullRow | undefined;
  if (id === "live") {
    [row] = await query<FullRow>(
      paths.db,
      `select *, 0 as tlen, 0 as nlen, '' as blurb from notes
       where status in ('recording','writing') order by ts desc limit 1`,
    );
  } else {
    if (!isMeetingId(id)) throw new Error(`Not a Navi meeting id: ${id}`);
    [row] = await query<FullRow>(
      paths.db,
      `select *, 0 as tlen, 0 as nlen, '' as blurb from notes where id = '${id}' limit 1`,
    );
  }
  if (!row) return null;
  let raw: (TranscriptLine & { speakerName?: unknown })[] = [];
  try {
    raw = JSON.parse(row.transcript || "[]");
  } catch {
    raw = [];
  }
  if (!Array.isArray(raw)) raw = [];
  const imported = importedOf(row.extras);
  // Every line keeps its raw index (before echo removal) so a label always
  // points at the same stored line, whatever is hidden on screen.
  const indexed = raw.map((l, i) => withSpeaker(l, i, labels));
  // Imported transcripts are kept whole: no echo removal, and each line keeps its speaker name.
  const { kept, dropped } = imported ? { kept: indexed, dropped: 0 } : dedupe(indexed);
  const labelledLines = labels ? kept.filter((l) => l.lineIndex !== undefined && labels.has(l.lineIndex)).length : 0;
  const filed = (await filedNotes(paths.notesDir)).get(row.id);
  const live = isLiveStatus(row.status);
  return {
    id: row.id,
    title: row.title || "Untitled call",
    createdAt: row.created_at,
    durationMin: live
      ? minutesSince(row.created_at)
      : Math.round(row.duration_ms / 60000),
    status: row.status,
    live,
    attendees: [...new Set([...(filed?.attendees ?? []), ...(imported?.attendees ?? [])])],
    topics: filed?.topics ?? [],
    meetingType: filed?.meetingType ?? null,
    calendarEvent: filed?.calendarEvent ?? null,
    filedPath: filed?.path ?? null,
    blurb: blurbOf(row.notes_md ?? ""),
    hasContent: raw.length > 0 || (row.notes_md ?? "").length > 0,
    source: imported?.source ?? null,
    notesMd: row.notes_md ?? "",
    myNotes: row.my_notes ?? "",
    transcript: kept,
    transcriptLineCount: raw.length,
    echoDropped: dropped,
    labelledLines,
  };
}

export function mmss(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Keeps a line's text and timing as they are; only adds a speaker name when
 * one exists. A saved library label wins over the recorded speaker name
 * (native or imported). Lines with neither carry no speaker, so they still
 * read "You" / "Them".
 */
function withSpeaker(
  l: TranscriptLine & { speakerName?: unknown },
  lineIndex: number,
  labels?: Map<number, string>,
): TranscriptLine {
  const recorded =
    typeof l.speakerName === "string" && l.speakerName !== "" ? l.speakerName : undefined;
  const speaker = labels?.get(lineIndex) ?? recorded;
  return { atMs: l.atMs, who: l.who, text: l.text, lineIndex, ...(speaker ? { speaker } : {}) };
}

export function formatLine(l: TranscriptLine): string {
  return `[${mmss(l.atMs)}] ${l.speaker ?? (l.who === "you" ? "You" : "Them")}: ${l.text}`;
}

export function formatWhen(iso: string): string {
  // created_at carries its own offset (Pacific); keep the wall-clock time.
  return iso.slice(0, 16).replace("T", " ");
}

export function headerBlock(m: MeetingSummary): string {
  const lines = [
    `# Meeting: ${m.title}`,
    `When: ${formatWhen(m.createdAt)} · ${m.durationMin} min${m.live ? " so far (RECORDING NOW)" : ""}`,
    `Navi id: ${m.id}`,
  ];
  if (m.calendarEvent) lines.push(`Calendar event: ${m.calendarEvent}`);
  if (m.attendees.length) lines.push(`Attendees (calendar match): ${m.attendees.join(", ")}`);
  if (m.meetingType) lines.push(`Meeting type: ${m.meetingType}`);
  if (m.topics.length) lines.push(`Topics: ${m.topics.join(", ")}`);
  if (m.source) {
    lines.push(
      `Imported from: ${m.source.provider}${m.source.folders.length ? ` (folders: ${m.source.folders.join(", ")})` : ""}`,
    );
  }
  if (m.filedPath) lines.push(`Filed copy: ${m.filedPath}`);
  else if (!m.source) lines.push("Filed copy: not filed yet (navi-intake has not run for it)");
  const labelled = "labelledLines" in m && typeof m.labelledLines === "number" ? m.labelledLines : 0;
  lines.push(
    m.source
      ? "Speakers: each transcript line names its speaker as the source recorded it; never guess a different speaker."
      : labelled > 0
        ? `Speakers: ${labelled} lines carry a speaker name the user confirmed; trust those. Other "You" lines are the user who recorded the call; other "Them" lines are everyone else, not separated, so never guess who said them.`
        : 'Speakers: "You" is the user who recorded the call. "Them" is everyone else on the call; Navi does not separate other speakers, so never guess who said a "Them" line.',
    'In anything shared, cite this as "meeting notes, <title>, <date>". Never name the note-taking tool.',
  );
  return lines.join("\n");
}

/** Transcript text from a character offset, bounded, with an explicit note when cut. */
export function transcriptWindow(
  d: MeetingDetail,
  offsetChars: number,
  maxChars: number,
): string {
  const full = d.transcript.map(formatLine).join("\n");
  if (full.length === 0) return "(No transcript.)";
  const start = Math.max(0, Math.min(offsetChars, full.length));
  const slice = full.slice(start, start + maxChars);
  const notes: string[] = [
    `Transcript: ${d.transcriptLineCount} lines, ${d.echoDropped} echo duplicates removed, ${full.length} characters.`,
  ];
  if (start > 0) notes.push(`Showing from character ${start}.`);
  if (start + maxChars < full.length)
    notes.push(
      `TRUNCATED at character ${start + maxChars} of ${full.length}. Read the rest with navi_get (part "transcript", offsetChars ${start + maxChars}) before claiming anything about the later part of the call.`,
    );
  return `${notes.join(" ")}\n\n${slice}`;
}

export function meetingContext(d: MeetingDetail, maxTranscriptChars: number): string {
  const parts = [headerBlock(d)];
  if (d.notesMd.trim()) parts.push(`## Navi's notes\n${d.notesMd.replace(/^# .*\n/, "").trim()}`);
  if (d.myNotes.trim()) parts.push(`## The user's typed notes\n${d.myNotes.trim()}`);
  parts.push(`## Transcript\n${transcriptWindow(d, 0, maxTranscriptChars)}`);
  return parts.join("\n\n");
}

/** Run the existing navi_live.py script (read-only) and return its output. */
export async function runLiveScript(
  paths: NaviPaths,
  args: string[],
): Promise<string> {
  // The script exits 1 with a helpful message when no call is running, so
  // keep stdout on a non-zero exit instead of treating it as a failure.
  // --db and --notes come from the plugin settings so the script reads the same places.
  return new Promise((resolve) => {
    execFile(
      IS_WINDOWS ? "python" : "/usr/bin/python3",
      ["-I", paths.liveScript, "--db", paths.db, "--notes", paths.notesDir, ...args],
      { timeout: 20000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (stdout.trim()) resolve(stdout);
        else if (error) resolve(`navi_live.py failed: ${(stderr || error.message).trim()}`);
        else resolve("(no output)");
      },
    );
  });
}
