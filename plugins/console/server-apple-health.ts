import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { appleHealthSnapshot, type AppleHealthDay, type AppleHealthSnapshot } from "./health-data";

export function createAppleHealth(directory = path.join(os.homedir(), ".config", "navaigate")) {
  const file = path.join(directory, "apple-health-summaries.json");

  function snapshot(): AppleHealthSnapshot {
    try {
      return appleHealthSnapshot.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch { return null; }
  }

  function save(days: AppleHealthDay[]): AppleHealthSnapshot {
    const result = { importedAt: new Date().toISOString(), days };
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(result), { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return result;
  }

  return { snapshot, save };
}
