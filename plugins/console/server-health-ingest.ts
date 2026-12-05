import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appleHealthImport, healthHistoryDays, type AppleHealthDay, type AppleHealthSnapshot } from "./health-data";

// The iPhone app "BB Health" posts its daily summaries here.
// From outside: POST <bb address>/api/v1/plugins/navaigate-skin/http/health/ingest
export const healthIngestPath = "/health/ingest";
export const healthIngestLimit = 1_000_000;
export const defaultHealthIngestTokenFile = path.join(os.homedir(), ".navaigate", "health-ingest.token");

type Store = { snapshot(): AppleHealthSnapshot; save(days: AppleHealthDay[]): AppleHealthSnapshot };
type Options = Store & { tokenFile?: string };

/** Makes the token file (32 random bytes as hex, owner-only) if it is missing. Never returns or logs the token. */
export function ensureHealthIngestToken(file = defaultHealthIngestTokenFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

function readToken(file: string) {
  try {
    const token = fs.readFileSync(file, "utf8").trim();
    return token.length >= 32 ? token : null;
  } catch { return null; }
}

// Hash both sides first: timingSafeEqual needs equal lengths, and hashing hides the length too.
function sameToken(given: string, expected: string) {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Readings from an upload are laid over what is saved, measure by measure. A reading in the
 * upload replaces the saved one; a gap in the upload leaves the saved reading alone. Two phones
 * can therefore both upload: one whose Apple Health is still catching up cannot wipe what the
 * other sent. Every other saved day stays, and the newest 365 days are kept.
 */
export function mergeHealthDays(saved: AppleHealthDay[], incoming: AppleHealthDay[]) {
  const byDay = new Map(saved.map((row) => [row.day, row]));
  for (const row of incoming) {
    const had = byDay.get(row.day);
    if (!had) {
      byDay.set(row.day, row);
      continue;
    }
    const next = { ...had } as Record<string, unknown>;
    for (const [key, value] of Object.entries(row)) if (value !== null && value !== undefined) next[key] = value;
    byDay.set(row.day, next as AppleHealthDay);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-healthHistoryDays);
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const refuse = (status: number, error: string, headers?: Record<string, string>) => reply(status, { ok: false, error }, headers);

async function readBounded(request: Request) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > healthIngestLimit) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** True when the request carries this Mac's phone token. For the other routes the phone uses. */
export function hasPhoneToken(request: Request, tokenFile = defaultHealthIngestTokenFile) {
  const expected = readToken(tokenFile);
  const given = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  return !!expected && !!given && sameToken(given, expected);
}

export function createHealthIngest({ tokenFile = defaultHealthIngestTokenFile, snapshot, save }: Options) {
  ensureHealthIngestToken(tokenFile);

  async function handle(request: Request): Promise<Response> {
    const expected = readToken(tokenFile);
    if (!expected) return refuse(503, "Health upload is not set up on this Mac.");
    const header = request.headers.get("authorization") ?? "";
    const given = /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1];
    if (!given || !sameToken(given, expected))
      return refuse(401, "Missing or wrong token.", { "www-authenticate": "Bearer" });

    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? ""))
      return refuse(415, "Send the summaries as JSON.");
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > healthIngestLimit) return refuse(413, "The upload is larger than 1 MB.");
    const text = await readBounded(request);
    if (text === null) return refuse(413, "The upload is larger than 1 MB.");

    let json: unknown;
    try { json = JSON.parse(text); } catch { return refuse(400, "The upload is not valid JSON."); }
    const parsed = appleHealthImport.safeParse(json);
    if (!parsed.success) return refuse(400, "The upload does not match the daily summary shape.");

    const merged = mergeHealthDays(snapshot()?.days ?? [], parsed.data.days);
    try {
      save(merged);
    } catch {
      return refuse(500, "The summaries could not be saved.");
    }
    return reply(200, { ok: true, days: merged.length, received: parsed.data.days.length });
  }

  return { handle };
}
