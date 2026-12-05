// Saves an MCP entry for Claude Code and Codex through their own CLIs, so
// every new bb chat on this Mac picks it up. Codex HTTP headers have no CLI
// flag, so that one case appends a TOML block (with a backup first, removed afterwards).
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, copyFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { McpEntry } from "./parse.ts";

export type Target = "claude" | "codex";

export interface StepResult {
  target: Target;
  state: "added" | "skipped" | "failed";
  /** Plain-words line for the page. */
  message: string;
  /** Claude's live status after adding, e.g. "Connected" or "Needs authentication". */
  status?: string;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** PATH that finds claude, codex and node even when bb started without a login shell. */
export function searchPath(): string {
  const home = homedir();
  const extra = [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const nvm = join(home, ".nvm", "versions", "node");
  try {
    const versions = readdirSync(nvm).sort().reverse();
    for (const v of versions) extra.push(join(nvm, v, "bin"));
  } catch {
    /* no nvm */
  }
  const seen = new Set<string>();
  return [...(process.env.PATH ?? "").split(delimiter), ...extra]
    .filter((p) => p && !seen.has(p) && seen.add(p))
    .join(delimiter);
}

export function findBinary(name: string, path: string): string | null {
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function run(bin: string, args: string[], path: string, stdin?: string, timeoutMs = 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: homedir(),
      env: { ...process.env, PATH: path, NO_COLOR: "1" },
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout?.on("data", (c: Buffer) => (stdout = (stdout + c.toString()).slice(-20_000)));
    child.stderr?.on("data", (c: Buffer) => (stderr = (stderr + c.toString()).slice(-20_000)));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    if (stdin !== undefined) {
      child.stdin?.end(stdin);
    }
  });
}

/** Removes anything that looks like a secret value from CLI output we show. */
function tidy(text: string, entry: McpEntry): string {
  let out = text.trim().split("\n").slice(0, 4).join(" ");
  const secrets = [...Object.values(entry.headers ?? {}), ...Object.values(entry.env ?? {})].filter(
    (s) => s.length >= 6,
  );
  for (const s of secrets) out = out.split(s).join("***");
  return out.slice(0, 300);
}

export function claudeJson(entry: McpEntry): Record<string, unknown> {
  if (entry.kind === "stdio")
    return {
      type: "stdio",
      command: entry.command,
      args: entry.args ?? [],
      ...(entry.env ? { env: entry.env } : {}),
    };
  return { type: entry.kind, url: entry.url, ...(entry.headers ? { headers: entry.headers } : {}) };
}

function tomlString(value: string): string {
  // JSON string escapes are valid TOML basic-string escapes.
  return JSON.stringify(value);
}

export function codexTomlBlock(entry: McpEntry): string {
  const lines = ["", `[mcp_servers.${entry.name}]`, `url = ${tomlString(entry.url ?? "")}`];
  lines.push(`[mcp_servers.${entry.name}.http_headers]`);
  for (const [k, v] of Object.entries(entry.headers ?? {})) lines.push(`${tomlString(k)} = ${tomlString(v)}`);
  return lines.join("\n") + "\n";
}

async function addClaude(entry: McpEntry, path: string): Promise<StepResult> {
  const bin = findBinary("claude", path);
  if (!bin) return { target: "claude", state: "failed", message: "Claude Code is not installed on this Mac." };
  const res = await run(bin, ["mcp", "add-json", "--scope", "user", entry.name, "-"], path, JSON.stringify(claudeJson(entry)));
  if (res.code !== 0) {
    const why = tidy(res.stderr || res.stdout, entry);
    const exists = /already exists/i.test(why);
    return {
      target: "claude",
      state: exists ? "skipped" : "failed",
      message: exists ? `Claude already has an MCP called "${entry.name}". Nothing changed.` : why || "Claude refused it.",
    };
  }
  const check = await run(bin, ["mcp", "get", entry.name], path, undefined, 45_000);
  const status = /Status:\s*\S+\s+(.+)/.exec(check.stdout)?.[1]?.trim();
  return { target: "claude", state: "added", message: "Saved for every Claude chat.", status };
}

/** Where to look for things; tests point these at a temporary folder. */
export interface InstallOptions {
  /** PATH used to find claude and codex. Default: searchPath(). */
  path?: string;
  /** Codex's settings file. Default: ~/.codex/config.toml. */
  codexConfig?: string;
}

/**
 * Codex HTTP headers have no CLI flag, so the block is appended to the settings file and checked
 * with `codex mcp get`. If Codex cannot read it, the file is put back exactly as it was (deleted
 * again if it did not exist). The backup can hold other servers' header secrets, so it is removed
 * as soon as it is no longer needed.
 */
async function addCodexHeaders(entry: McpEntry, bin: string, path: string, file: string): Promise<StepResult> {
  const backup = `${file}.bak-add-mcp-${Date.now()}`;
  const hadFile = existsSync(file);
  let backedUp = false;
  const undo = async (): Promise<string | null> => {
    try {
      if (backedUp) await rename(backup, file);
      else if (!hadFile) await rm(file, { force: true });
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  try {
    if (hadFile) {
      await copyFile(file, backup);
      backedUp = true;
    }
    await appendFile(file, codexTomlBlock(entry), { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    const undoError = await undo();
    return {
      target: "codex",
      state: "failed",
      message: `Could not write Codex settings: ${(e as Error).message}${undoError ? ` (and could not undo: ${undoError}; a copy is at ${backup})` : ""}`,
    };
  }
  const check = await run(bin, ["mcp", "get", entry.name], path);
  if (check.code !== 0) {
    // A block Codex cannot read would break every Codex chat: put the old file back.
    const undoError = await undo();
    return {
      target: "codex",
      state: "failed",
      message: undoError
        ? `Codex could not read the new settings, and putting the old file back failed (${undoError}). A copy is at ${backup}.`
        : "Codex could not read the new settings, so they were undone.",
    };
  }
  if (backedUp) await rm(backup, { force: true }).catch(() => undefined);
  return { target: "codex", state: "added", message: "Saved for every Codex chat." };
}

async function addCodex(entry: McpEntry, path: string, codexConfig: string): Promise<StepResult> {
  const bin = findBinary("codex", path);
  if (!bin) return { target: "codex", state: "skipped", message: "Codex is not installed on this Mac." };
  const existing = await run(bin, ["mcp", "get", entry.name], path);
  if (existing.code === 0)
    return { target: "codex", state: "skipped", message: `Codex already has an MCP called "${entry.name}". Nothing changed.` };
  if (entry.kind === "sse")
    return { target: "codex", state: "skipped", message: "Codex cannot use this older type of MCP (SSE)." };

  if (entry.kind === "http" && entry.headers) {
    return addCodexHeaders(entry, bin, path, codexConfig);
  } else {
    const args =
      entry.kind === "http"
        ? ["mcp", "add", entry.name, "--url", entry.url!]
        : [
            "mcp",
            "add",
            entry.name,
            ...Object.entries(entry.env ?? {}).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
            "--",
            entry.command!,
            ...(entry.args ?? []),
          ];
    const res = await run(bin, args, path);
    if (res.code !== 0)
      return { target: "codex", state: "failed", message: tidy(res.stderr || res.stdout, entry) || "Codex refused it." };
  }
  const check = await run(bin, ["mcp", "get", entry.name], path);
  if (check.code !== 0)
    return { target: "codex", state: "failed", message: "Codex did not keep it. Check ~/.codex/config.toml." };
  return { target: "codex", state: "added", message: "Saved for every Codex chat." };
}

export async function install(entry: McpEntry, targets: Target[], options: InstallOptions = {}): Promise<StepResult[]> {
  const path = options.path ?? searchPath();
  const codexConfig = options.codexConfig ?? join(homedir(), ".codex", "config.toml");
  const results: StepResult[] = [];
  if (targets.includes("claude")) results.push(await addClaude(entry, path));
  if (targets.includes("codex")) results.push(await addCodex(entry, path, codexConfig));
  return results;
}
