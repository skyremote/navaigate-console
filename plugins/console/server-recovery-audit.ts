// The NavFit recovery audit: one record a day of everything that went into the v2 number (version,
// weights, each input's z and d, the inputs present, the baseline sizes, the centred and display
// values). The later tuning reads this file; nothing here changes the score. Kept on this Mac only,
// owner-only, the newest 400 days.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditRecord, type LastNightResult } from "./server-recovery";

export const defaultAuditFile = path.join(os.homedir(), ".config", "navaigate", "recovery-audit.json");
const keepDays = 400;

type Record = ReturnType<typeof auditRecord> & { recordedAt: string };

export function readAudit(file = defaultAuditFile): Record[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { days?: Record[] };
    return Array.isArray(parsed.days) ? parsed.days : [];
  } catch { return []; }
}

/** Lays today's records over the kept ones by day, and writes the file only when something changed. */
export function writeAudit(results: LastNightResult[], file = defaultAuditFile, now = Date.now()) {
  const kept = new Map(readAudit(file).map((row) => [row.day, row]));
  let changed = false;
  for (const result of results) {
    const next = auditRecord(result);
    const had = kept.get(result.day);
    if (had) {
      const { recordedAt: _, ...rest } = had;
      if (JSON.stringify(rest) === JSON.stringify(next)) continue;
    }
    kept.set(result.day, { ...next, recordedAt: new Date(now).toISOString() });
    changed = true;
  }
  if (!changed) return false;
  const days = [...kept.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-keepDays);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomBytes(8).toString("hex");
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, days }), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return true;
}
