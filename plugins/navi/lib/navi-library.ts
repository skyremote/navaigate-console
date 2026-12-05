// Server-only: the shared Navi Conversations library, through the native Navi
// app's own CLI:
//
//   <binary> --library <DB_PATH> <OPERATION>     (JSON input on stdin)
//
// The app prints exactly one JSON value on stdout. This module never opens the
// database itself for writes; every write goes through the native app so the
// app and bb share one set of folders, memberships and speaker labels.
//
// Safety:
//  - The binary path comes from the plugin settings and is blank by default,
//    so an older Navi app (without --library) is never run by accident.
//  - execFile, no shell. Input travels on stdin, never in argv.
//  - Output is bounded (maxBuffer) and validated per operation.
//  - Errors are cut to one short line with local paths removed.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const folderSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  count: z.number().int().min(0),
});
export type Folder = z.infer<typeof folderSchema>;

export const membershipSchema = z.object({
  noteId: z.string(),
  folderId: z.number().int(),
});

export const catalogueSchema = z.object({
  folders: z.array(folderSchema),
  memberships: z.array(membershipSchema),
});
export type Catalogue = z.infer<typeof catalogueSchema>;

export const suggestionSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  reason: z.string(),
});

export const lineLabelSchema = z.object({
  lineIndex: z.number().int().min(0),
  name: z.string(),
});

export const speakerMatchSchema = z.object({
  lineIndex: z.number().int().min(0),
  name: z.string(),
  cueStartMs: z.number(),
  cueEndMs: z.number(),
  reason: z.string(),
});

export const speakerTagsSchema = z.object({
  matches: z.array(speakerMatchSchema),
  applied: z.union([z.boolean(), z.number()]),
});
export type SpeakerTagsResult = z.infer<typeof speakerTagsSchema>;

export const contextItemSchema = z.object({
  noteId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  atMs: z.number().nullable(),
  text: z.string(),
});
export type ContextItem = z.infer<typeof contextItemSchema>;

/** Every operation the native app provides: input sent on stdin, output it prints. */
const OPS = {
  catalogue: { output: catalogueSchema, maxBytes: 4 * 1024 * 1024 },
  create: { output: folderSchema, maxBytes: 64 * 1024 },
  assign: { output: z.literal(true), maxBytes: 64 * 1024 },
  suggest: { output: z.array(suggestionSchema), maxBytes: 256 * 1024 },
  labels: { output: z.array(lineLabelSchema), maxBytes: 4 * 1024 * 1024 },
  label: { output: z.literal(true), maxBytes: 64 * 1024 },
  "label-many": { output: z.object({ written: z.number().int(), skipped: z.number().int() }), maxBytes: 64 * 1024 },
  "speaker-tags": { output: speakerTagsSchema, maxBytes: 4 * 1024 * 1024 },
  context: { output: z.array(contextItemSchema), maxBytes: 8 * 1024 * 1024 },
} as const;

export type LibraryOp = keyof typeof OPS;

export interface LibraryInputs {
  catalogue: Record<string, never>;
  create: { name: string };
  assign: { noteId: string; folderId: number; assigned: boolean };
  suggest: { noteId: string };
  labels: { noteId: string };
  label: { noteId: string; lineIndex: number; name: string };
  /** Names many lines in one go; a later name replaces an earlier one, and an empty name removes it. */
  "label-many": { noteId: string; labels: { lineIndex: number; name: string }[] };
  "speaker-tags": { noteId: string; vtt: string; offsetMs?: number; apply?: boolean };
  context: { folderId?: number; noteId?: string; question: string };
}

export type LibraryOutput<K extends LibraryOp> = z.infer<(typeof OPS)[K]["output"]>;

export interface LibraryConfig {
  /** Absolute path to the native Navi binary; blank means the library is off. */
  binary: string;
  /** The Navi database the native app should open. */
  db: string;
}

export class LibraryError extends Error {
  readonly code: "unavailable" | "failed";
  constructor(message: string, code: "unavailable" | "failed") {
    super(message);
    this.name = "LibraryError";
    this.code = code;
  }
}

const TIMEOUT_MS: Record<LibraryOp, number> = {
  catalogue: 8000,
  create: 8000,
  assign: 8000,
  suggest: 20000,
  labels: 8000,
  label: 8000,
  "label-many": 30000,
  "speaker-tags": 30000,
  context: 30000,
};

/** One short, path-free line that is safe to show in the UI or to an agent. */
export function sanitiseError(raw: string, cfg?: Partial<LibraryConfig>): string {
  let s = String(raw ?? "");
  for (const secretPath of [cfg?.db, cfg?.binary]) {
    if (secretPath) s = s.split(secretPath).join("<path>");
  }
  const home = homedir();
  if (home) s = s.split(home).join("~");
  s = s
    .replace(/(?:~|\/)[^\s"'`:,)]*\/[^\s"'`:,)]*/g, "<path>")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";
  if (s === "") s = "Navi library failed";
  return s.length > 240 ? `${s.slice(0, 237)}...` : s;
}

/** Why the library cannot be used right now, or null when it can be. Never runs the binary. */
export async function libraryUnavailableReason(cfg: LibraryConfig): Promise<string | null> {
  const bin = cfg.binary.trim();
  if (bin === "") {
    return 'Shared folders are off until the new Navi app is installed. Then set "Navi library app" in the Navi plugin settings.';
  }
  if (!isAbsolute(bin)) return '"Navi library app" must be a full path to the Navi binary.';
  try {
    const st = await stat(bin);
    if (!st.isFile()) return '"Navi library app" is not a file.';
    await access(bin, constants.X_OK);
  } catch {
    return "The Navi library app was not found at the configured path.";
  }
  if (cfg.db.trim() === "" || !isAbsolute(cfg.db)) return "The Navi database path must be a full path.";
  return null;
}

// After a hard failure, stop calling the binary for a short while so the rail's
// refreshes do not hammer an app that cannot answer.
let backoff: { key: string; until: number; message: string } | null = null;
const BACKOFF_MS = 30_000;

function exec(cfg: LibraryConfig, op: LibraryOp, input: unknown): Promise<string> {
  const spec = OPS[op];
  return new Promise((resolve, reject) => {
    const child = execFile(
      cfg.binary,
      ["--library", cfg.db, op],
      { timeout: TIMEOUT_MS[op], maxBuffer: spec.maxBytes, encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const e = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          let msg: string;
          if (e.code === "ENOENT" || e.code === "EACCES") msg = "The Navi library app could not be started.";
          else if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") msg = `Navi library ${op}: output was too large.`;
          else if (e.killed || e.signal === "SIGTERM") msg = `Navi library ${op} timed out.`;
          else msg = `Navi library ${op}: ${sanitiseError(stderr || stdout || e.message, cfg)}`;
          reject(new LibraryError(msg, "failed"));
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.on("error", () => undefined); // the app may exit before reading stdin
    child.stdin?.end(JSON.stringify(input ?? {}));
  });
}

/** Run one native library operation and return its validated output. */
export async function libraryCall<K extends LibraryOp>(
  cfg: LibraryConfig,
  op: K,
  input: LibraryInputs[K],
): Promise<LibraryOutput<K>> {
  const reason = await libraryUnavailableReason(cfg);
  if (reason) throw new LibraryError(reason, "unavailable");
  const key = `${cfg.binary}\u0000${cfg.db}`;
  if (backoff && backoff.key === key && Date.now() < backoff.until) {
    throw new LibraryError(backoff.message, "failed");
  }
  let stdout: string;
  try {
    stdout = await exec(cfg, op, input);
  } catch (error) {
    const msg = error instanceof LibraryError ? error.message : sanitiseError(String(error), cfg);
    // Only back off on failures that say the app itself is not answering.
    if (/could not be started|timed out/.test(msg)) backoff = { key, until: Date.now() + BACKOFF_MS, message: msg };
    throw new LibraryError(msg, "failed");
  }
  backoff = null;
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    throw new LibraryError(`Navi library ${op}: the app did not return JSON. It may be an older Navi build.`, "failed");
  }
  if (value && typeof value === "object" && !Array.isArray(value) && typeof (value as { error?: unknown }).error === "string") {
    throw new LibraryError(`Navi library ${op}: ${sanitiseError((value as { error: string }).error, cfg)}`, "failed");
  }
  const parsed = OPS[op].output.safeParse(value);
  if (!parsed.success) {
    throw new LibraryError(`Navi library ${op}: unexpected answer from the app.`, "failed");
  }
  return parsed.data as LibraryOutput<K>;
}

/** Folder names: one line, trimmed, collapsed spaces, at most 80 characters. */
export function cleanFolderName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** Speaker names: one line, trimmed, collapsed spaces, at most 60 characters. Empty resets. */
export function cleanSpeakerName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}
