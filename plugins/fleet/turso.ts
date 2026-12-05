// Minimal libSQL HTTP client for the brain database: one POST to /v2/pipeline per call.
// Works with a self-hosted libSQL server (sqld) or Turso. The file keeps its old name so
// imports stay stable. Routes come from the Fleet setting "Brain database address", else the
// profile's brain.url, else BRAIN_DATABASE_URLS in brain.env, tried in order (for example a
// private HTTPS address, then a public HTTPS address). Plain http:// is only accepted for this
// Mac's loopback address (see PLAIN_HTTP_RULE), because the token goes with every request. The
// last route that worked is tried first next time. Reads move to the next route on any failure;
// writes move on only when the request certainly never reached the server (see post()). No
// dependencies, server-side only. The token never leaves this process.
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";
import { withStop } from "./stop";

export type SqlArg = string | number | null;
export type Row = Record<string, string | number | null>;

export interface TursoCredentials {
  url: string; // first route, e.g. https://db.example.com
  urls?: string[]; // every route in order (e.g. home network, VPN, public HTTPS)
  token: string;
}

/** Parse KEY=VALUE lines (brain.env). Comments and blanks are skipped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** The rule every brain address must meet, quoted whenever one is refused. */
export const PLAIN_HTTP_RULE =
  "the brain token travels with every request, so a brain address must use https://; plain http:// is only allowed for this Mac's loopback address (localhost, 127.x.x.x, ::1). A VPN name or address does not prove the link is encrypted, so use https:// for it too";

/**
 * True when a plain http:// request to this host cannot leave this Mac. Only loopback
 * qualifies: a VPN-looking name (.ts.net) or a 100.64/10 address is also used by ordinary
 * carrier and hotspot networks, so it does not prove the traffic is encrypted.
 */
export function plainHttpAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 127; // loopback 127.0.0.0/8
}

/** Why this address must not carry the token, or null when it may. */
export function insecureRouteReason(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `"${url}" is not a valid address`;
  }
  if (parsed.protocol === "https:") return null;
  if (parsed.protocol === "http:" && plainHttpAllowed(parsed.hostname)) return null;
  return `Refused brain address ${parsed.protocol}//${parsed.host}: ${PLAIN_HTTP_RULE}`;
}

/**
 * libsql://x -> https://x; https stays; http stays only where plainHttpAllowed says so.
 * Anything else is refused (null).
 */
export function httpUrl(databaseUrl: string): string | null {
  const trimmed = databaseUrl.trim().replace(/\/+$/, "");
  let out: string | null = null;
  if (trimmed.startsWith("libsql://")) out = `https://${trimmed.slice("libsql://".length)}`;
  else if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) out = trimmed;
  if (out === null || insecureRouteReason(out) !== null) return null;
  return out;
}

/**
 * Comma or newline separated database addresses, each converted by httpUrl; invalid ones are
 * dropped. `onRefused` hears about each dropped address with the reason (PLAIN_HTTP_RULE for
 * plain http:// to a host that is not local or on a VPN).
 */
export function parseRoutes(text: string | null | undefined, onRefused?: (reason: string) => void): string[] {
  const out: string[] = [];
  for (const raw of (text ?? "").split(/[,\n]/)) {
    if (raw.trim() === "") continue;
    const url = httpUrl(raw);
    if (url !== null) {
      out.push(url);
      continue;
    }
    const trimmed = raw.trim().replace(/\/+$/, "");
    const reason = /^(https?|libsql):\/\//.test(trimmed) ? insecureRouteReason(trimmed) : null;
    onRefused?.(reason ?? `Refused brain address "${trimmed}": only https://, libsql:// or an allowed http:// address can be used`);
  }
  return out;
}

/**
 * Credentials from ~/.config/navaigate/brain.env, or null when the machine has none.
 * `routes`, when given and not empty, replaces the file's addresses (the token always
 * comes from the file).
 */
export function loadBrainCredentials(
  path = join(homedir(), ".config", "navaigate", "brain.env"),
  routes: string[] = [],
  onRefused?: (reason: string) => void,
): TursoCredentials | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const env = parseEnvFile(text);
  const given = routes.filter((u) => {
    const reason = insecureRouteReason(u);
    if (reason !== null) onRefused?.(reason);
    return reason === null;
  });
  const listed =
    routes.length > 0 ? given : parseRoutes(env.BRAIN_DATABASE_URLS ?? env.BRAIN_DATABASE_URL ?? env.TURSO_DATABASE_URL ?? "", onRefused);
  const token = env.BRAIN_AUTH_TOKEN ?? env.TURSO_AUTH_TOKEN ?? "";
  const first = listed[0];
  if (first === undefined || token === "") return null;
  return { url: first, urls: listed, token };
}

function encodeArg(value: SqlArg): Record<string, string> {
  if (value === null) return { type: "null" };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { type: "integer", value: String(value) } : { type: "float", value: String(value) };
  }
  return { type: "text", value };
}

interface WireValue {
  type: string;
  value?: string | number;
}

function decodeValue(cell: WireValue): string | number | null {
  if (cell.type === "null" || cell.value === undefined) return null;
  if (cell.type === "integer") return Number(cell.value);
  if (cell.type === "float") return typeof cell.value === "number" ? cell.value : Number(cell.value);
  return String(cell.value);
}

/**
 * The request certainly never reached the server: no connection (or, for https://, no
 * finished TLS handshake) was made, or the address was refused before connecting. Only this
 * error lets a write move to another route.
 */
export class BrainNotSent extends Error {
  override name = "BrainNotSent";
}

/**
 * A write may or may not have been applied: the request could have reached the server but
 * its answer was lost (a dropped connection, a timeout after connecting, or a 5xx). It is
 * never sent again on another route; the caller must read the row back to learn the outcome.
 */
export class BrainOutcomeUnknown extends Error {
  override name = "BrainOutcomeUnknown";
}

/** True when every statement only reads, so sending the pipeline twice cannot change data. */
export function readOnlyPipeline(statements: { sql: string }[]): boolean {
  return statements.length > 0 && statements.every((s) => /^\s*SELECT\b/i.test(s.sql));
}

type TransportInit = {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  /** Give up, as BrainNotSent, when no connection is made within this time. */
  connectTimeoutMs?: number;
};

/**
 * fetch-shaped POST over node:https. bb's server process has an intermittent
 * problem with the global fetch (other built-in plugins time out against
 * getbb.app the same way), so the default transport skips it.
 * `agent: false` opens a fresh connection per request: a pooled keep-alive
 * socket that sat idle while bb delivered a long message was already closed by
 * the far end and failed with "socket hang up" (seen from a machine on a VPN).
 * A failure before the connection is ready is reported as BrainNotSent, because
 * no byte of the request has been written by then.
 */
export const httpsFetch = ((url: string, init: TransportInit) =>
  new Promise<Response>((resolve, reject) => {
    const refused = insecureRouteReason(url);
    if (refused !== null) {
      reject(new BrainNotSent(refused));
      return;
    }
    const secure = !url.startsWith("http://");
    const request = secure ? httpsRequest : httpRequest;
    let connected = false;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    const fail = (error: Error) => {
      if (connectTimer !== null) clearTimeout(connectTimer);
      reject(connected ? error : new BrainNotSent(error.message, { cause: error }));
    };
    const req = request(
      url,
      {
        method: init.method,
        headers: { ...init.headers, "Content-Length": Buffer.byteLength(init.body).toString() },
        family: 4,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve(new Response(Buffer.concat(chunks).toString("utf8"), { status: res.statusCode ?? 0 })));
        res.on("error", reject);
      },
    );
    req.on("socket", (socket) => {
      // Node writes the request only once the socket (and, for https://, TLS) is ready.
      const ready = () => {
        connected = true;
        if (connectTimer !== null) clearTimeout(connectTimer);
      };
      if (!socket.connecting && (!secure || (socket as { encrypted?: boolean; authorized?: boolean }).authorized === true)) ready();
      else socket.once(secure ? "secureConnect" : "connect", ready);
    });
    if (init.connectTimeoutMs !== undefined) {
      connectTimer = setTimeout(() => {
        if (!connected) req.destroy(new Error(`no connection within ${init.connectTimeoutMs} ms`));
      }, init.connectTimeoutMs);
    }
    req.on("error", fail);
    req.once("close", () => {
      if (connectTimer !== null) clearTimeout(connectTimer);
    });
    const abort = () => req.destroy(new Error("The operation was aborted"));
    if (init.signal?.aborted) abort();
    else init.signal?.addEventListener("abort", abort, { once: true });
    req.once("close", () => init.signal?.removeEventListener("abort", abort));
    req.end(init.body);
  })) as unknown as typeof fetch;

/** A route that fails at the network level or with a 5xx is skipped for the next one (reads only). */
class RouteDown extends Error {}

export class TursoClient {
  private preferred = 0;

  constructor(
    private readonly creds: TursoCredentials,
    private readonly fetchImpl: typeof fetch = httpsFetch,
  ) {}

  private routes(): string[] {
    const all = this.creds.urls && this.creds.urls.length > 0 ? this.creds.urls : [this.creds.url];
    const start = Math.min(this.preferred, all.length - 1);
    return [...all.slice(start), ...all.slice(0, start)];
  }

  /**
   * Send one pipeline, trying routes in order. A read moves to the next route on any failure.
   * A write moves on only after BrainNotSent (the request never reached a server); any other
   * failure, or a 5xx, throws BrainOutcomeUnknown at once, because sending the same write to
   * another route could apply it twice or make a claim that already succeeded look lost.
   */
  private async post(body: string, timeoutMs: number, write: boolean): Promise<Response> {
    const all = this.creds.urls && this.creds.urls.length > 0 ? this.creds.urls : [this.creds.url];
    const order = this.routes();
    let lastError: unknown = null;
    for (const [i, base] of order.entries()) {
      // Earlier routes get a short wait, so a dead home network costs seconds, not minutes.
      // A read may give up after it; a write only waits that long for the connection.
      const short = i < order.length - 1 ? Math.min(timeoutMs, 4_000) : timeoutMs;
      // Checked again before every request: the token never goes out over plain http to the open network.
      const refused = insecureRouteReason(base);
      if (refused !== null) {
        lastError = new BrainNotSent(refused);
        continue;
      }
      try {
        const init: TransportInit = {
          method: "POST",
          headers: { Authorization: `Bearer ${this.creds.token}`, "Content-Type": "application/json", "User-Agent": "navaigate-fleet/1" },
          body,
          signal: withStop(AbortSignal.timeout(write ? timeoutMs : short))!,
          ...(write ? { connectTimeoutMs: short } : {}),
        };
        const response = await this.fetchImpl(`${base}/v2/pipeline`, init as unknown as RequestInit);
        if (response.status >= 500) {
          if (write) throw new BrainOutcomeUnknown(`brain HTTP ${response.status} via ${base}; the write may have been applied, so it was not sent again`);
          throw new RouteDown(`brain HTTP ${response.status} via ${base}`);
        }
        this.preferred = all.indexOf(base);
        return response;
      } catch (error) {
        if (error instanceof BrainOutcomeUnknown) throw error;
        if (write && !(error instanceof BrainNotSent)) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new BrainOutcomeUnknown(`brain write outcome unknown via ${base} (${detail}); it was not sent again`, { cause: error });
        }
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("brain database unreachable on every route");
  }

  /** Run statements in order in one pipeline; returns rows for each. */
  async batch(statements: { sql: string; args?: SqlArg[] }[], timeoutMs = 15_000): Promise<Row[][]> {
    const requests = [
      ...statements.map((s) => ({ type: "execute", stmt: { sql: s.sql, args: (s.args ?? []).map(encodeArg) } })),
      { type: "close" },
    ];
    const response = await this.post(JSON.stringify({ requests }), timeoutMs, !readOnlyPipeline(statements));
    if (!response.ok) throw new Error(`brain HTTP ${response.status}`);
    const body = (await response.json()) as {
      results: {
        type: string;
        error?: { message?: string };
        response?: { result?: { cols: { name: string }[]; rows: WireValue[][] } };
      }[];
    };
    return statements.map((_, index) => {
      const result = body.results[index];
      if (result === undefined) throw new Error("brain returned too few results");
      if (result.type !== "ok") throw new Error(`brain error: ${result.error?.message ?? "unknown"}`);
      const table = result.response?.result;
      if (table === undefined) return [];
      return table.rows.map((cells) => {
        const row: Row = {};
        table.cols.forEach((col, i) => {
          const cell = cells[i];
          row[col.name] = cell === undefined ? null : decodeValue(cell);
        });
        return row;
      });
    });
  }

  async query(sql: string, args: SqlArg[] = []): Promise<Row[]> {
    const [rows] = await this.batch([{ sql, args }]);
    return rows ?? [];
  }
}
