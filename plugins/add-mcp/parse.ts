// Turns what the user pastes or types into one or more MCP entries.
// Pure functions only, so tests can cover every format without running a CLI.

export type Kind = "http" | "sse" | "stdio";

export interface McpEntry {
  name: string;
  kind: Kind;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export class ParseError extends Error {}

/** Splits a command line into words, honouring single and double quotes. */
export function splitWords(line: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) current += line[++i];
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      const next = line[++i]!;
      if (next !== "\n") current += next;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) throw new ParseError("A quote is not closed.");
  if (started) words.push(current);
  return words;
}

/** "KEY=value" lines (env) into a map. Blank lines are ignored. */
export function parseEnvLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const at = line.indexOf("=");
    if (at <= 0) throw new ParseError(`"${line.slice(0, 40)}" needs the form KEY=value.`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

/** "Name: value" lines (HTTP headers) into a map. Blank lines are ignored. */
export function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const at = line.indexOf(":");
    if (at <= 0) throw new ParseError(`"${line.slice(0, 40)}" needs the form Name: value.`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function checkName(name: string): string {
  const clean = name.trim();
  if (!NAME_PATTERN.test(clean))
    throw new ParseError(
      `"${clean || "(empty)"}" is not a usable name. Use letters, numbers, - or _ only, no spaces.`,
    );
  return clean;
}

function nonEmpty<T extends object>(map: T | undefined): T | undefined {
  return map && Object.keys(map).length > 0 ? map : undefined;
}

/** Builds an entry from the simple form: name, link-or-command, extra lines. */
export function fromForm(input: {
  name: string;
  target: string;
  extra: string;
}): McpEntry {
  const name = checkName(input.name);
  const target = input.target.trim();
  if (target === "") throw new ParseError("Paste the MCP's link or the command that starts it.");
  if (isUrl(target)) {
    const url = target.split(/\s+/)[0]!;
    return {
      name,
      kind: /\/sse\/?(\?|$)/i.test(url) ? "sse" : "http",
      url,
      headers: nonEmpty(parseHeaderLines(input.extra)),
    };
  }
  const [command, ...args] = splitWords(target);
  return { name, kind: "stdio", command, args, env: nonEmpty(parseEnvLines(input.extra)) };
}

function stringMap(value: unknown, what: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new ParseError(`${what} must be an object.`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) out[k] = String(v);
  return nonEmpty(out);
}

/** One server config object in any of the common JSON shapes. */
export function fromConfigObject(name: string, raw: unknown): McpEntry {
  const clean = checkName(name);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new ParseError(`The setup for "${clean}" is not an object.`);
  const cfg = raw as Record<string, unknown>;
  const url = (cfg.url ?? cfg.serverUrl ?? cfg.httpUrl) as unknown;
  const type = String(cfg.type ?? cfg.transport ?? "").toLowerCase();
  if (typeof url === "string" && url !== "") {
    if (!isUrl(url)) throw new ParseError(`The link for "${clean}" must start with http:// or https://.`);
    return {
      name: clean,
      kind: type === "sse" ? "sse" : "http",
      url,
      headers: stringMap(cfg.headers ?? cfg.http_headers, "headers"),
    };
  }
  if (typeof cfg.command === "string" && cfg.command !== "") {
    const args = cfg.args ?? [];
    if (!Array.isArray(args)) throw new ParseError(`"args" for "${clean}" must be a list.`);
    return {
      name: clean,
      kind: "stdio",
      command: cfg.command,
      args: args.map(String),
      env: stringMap(cfg.env, "env"),
    };
  }
  throw new ParseError(`The setup for "${clean}" has neither a "url" nor a "command".`);
}

function looksLikeConfig(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return ["url", "serverUrl", "httpUrl", "command"].some((k) => typeof v[k] === "string");
}

/** Parses a `claude mcp add ...` line as printed in an MCP's own docs. */
export function fromClaudeLine(line: string): McpEntry {
  const words = splitWords(line.replace(/\\\n/g, " "));
  let i = words.findIndex((w) => w === "add");
  if (i < 0) throw new ParseError("That line has no `mcp add`.");
  i++;
  let transport = "stdio";
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const positional: string[] = [];
  let afterDashes: string[] | null = null;
  while (i < words.length) {
    const w = words[i]!;
    if (w === "--") {
      afterDashes = words.slice(i + 1);
      break;
    }
    if (w === "-t" || w === "--transport") transport = words[++i] ?? "stdio";
    else if (w.startsWith("--transport=")) transport = w.slice(12);
    else if (w === "-s" || w === "--scope") i++;
    else if (w.startsWith("--scope=")) {
      /* scope is always user here */
    } else if (w === "-e" || w === "--env") Object.assign(env, parseEnvLines(words[++i] ?? ""));
    else if (w === "-H" || w === "--header") Object.assign(headers, parseHeaderLines(words[++i] ?? ""));
    else if (w.startsWith("-") && positional.length < 2) {
      /* unknown option before the name/target: skip it */
    } else positional.push(w);
    i++;
  }
  const name = positional[0];
  if (!name) throw new ParseError("That line has no MCP name.");
  if (afterDashes && afterDashes.length > 0) {
    const [command, ...args] = afterDashes;
    return { name: checkName(name), kind: "stdio", command, args, env: nonEmpty(env) };
  }
  const target = positional[1];
  if (!target) throw new ParseError("That line has no link or command.");
  if (transport === "http" || transport === "sse" || isUrl(target))
    return {
      name: checkName(name),
      kind: transport === "sse" ? "sse" : "http",
      url: target,
      headers: nonEmpty(headers),
    };
  return {
    name: checkName(name),
    kind: "stdio",
    command: target,
    args: positional.slice(2),
    env: nonEmpty(env),
  };
}

/**
 * Parses a pasted setup: JSON (mcpServers / servers / name map / one config)
 * or a `claude mcp add` line. `fallbackName` names a lone config with no name.
 */
export function fromPaste(text: string, fallbackName: string): McpEntry[] {
  const trimmed = text.trim();
  if (trimmed === "") throw new ParseError("Paste the setup first.");
  if (/^(claude\s+)?mcp\s+add\b/.test(trimmed) || /\bclaude\s+mcp\s+add\b/.test(trimmed))
    return [fromClaudeLine(trimmed)];
  if (isUrl(trimmed)) return [fromForm({ name: fallbackName, target: trimmed, extra: "" })];
  let data: unknown;
  try {
    // Docs often paste a fragment like `"name": {...}`: wrap it in braces.
    data = JSON.parse(trimmed.startsWith("{") ? trimmed : `{${trimmed}}`);
  } catch {
    throw new ParseError("That is not valid JSON or a `claude mcp add` line.");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    throw new ParseError("The JSON must be an object.");
  const obj = data as Record<string, unknown>;
  const block = obj.mcpServers ?? obj.servers ?? obj.mcp_servers;
  const map =
    block && typeof block === "object" && !Array.isArray(block)
      ? (block as Record<string, unknown>)
      : obj;
  if (looksLikeConfig(map)) return [fromConfigObject(fallbackName, map)];
  const entries = Object.entries(map).map(([name, cfg]) => fromConfigObject(name, cfg));
  if (entries.length === 0) throw new ParseError("No MCP found in that JSON.");
  return entries;
}
