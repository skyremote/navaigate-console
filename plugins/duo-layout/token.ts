// The phone token: the one secret a phone widget sends to the widget portal.
// It lives in one owner-only file. These helpers take the path, so they can be
// tested against a temporary folder. Nothing here logs or returns the token
// except `readTokenFile`, whose caller decides what to do with it.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const TOKEN_MIN_LENGTH = 32;

/** The token in the file, or null when the file is missing, unreadable or too short to be a token. */
export function readTokenFile(file: string): string | null {
  try {
    const text = fs.readFileSync(file, "utf8").trim();
    return text.length >= TOKEN_MIN_LENGTH ? text : null;
  } catch {
    return null;
  }
}

export type EnsureResult = "present" | "created" | "unusable";

/**
 * Make the token file if there is none: 32 random bytes as hex, in a folder only
 * the owner can open, in a file only the owner can read. An existing token is
 * kept. A file that exists but holds no usable token is left alone and reported,
 * never overwritten.
 */
export function ensureTokenFile(file: string): EnsureResult {
  if (readTokenFile(file) !== null) return "present";
  // lstat, not exists: a link that points nowhere is still something in the way.
  if (fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined) return "unusable";
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  return "created";
}

/** True when someone other than the owner can write in the token's folder, so the file could be swapped. */
export function folderIsLoose(file: string): boolean {
  try {
    return (fs.statSync(path.dirname(file)).mode & 0o022) !== 0;
  } catch {
    return false;
  }
}
