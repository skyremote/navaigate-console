// The widget portal: a tiny web server of its own, on its own port, that answers
// exactly one request. The public address for the iPhone widget points here and
// never at bb's own port, because bb trusts every request that arrives on the
// loopback address. Whatever reaches this port can only ever get the feed.
//
//   GET /now   with   Authorization: Bearer <phone token>   ->   the feed as JSON
//   anything else                                            ->   404
//
// It reads no request body, follows no path but "/now", and never returns or
// logs the token.
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import { bearerOf } from "./feed.ts";

/** Fixed on purpose: the public widget address points at this exact port, so it must never drift. */
export const PORTAL_PORT = 38990;

export interface PortalOptions {
  port: number;
  /** The token the phone must send, or null when this Mac has none. Read on every request. */
  token: () => string | null;
  /** Builds the feed. */
  feed: () => Promise<unknown>;
  onError?: (message: string) => void;
}

export function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface PortalReply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** The whole decision, free of sockets so it can be tested. */
export async function answer(
  request: { method: string | undefined; url: string | undefined; authorization: string | undefined },
  options: Pick<PortalOptions, "token" | "feed" | "onError">,
): Promise<PortalReply> {
  const path = (request.url ?? "").split("?")[0];
  if (path !== "/now") return { status: 404, body: { ok: false, error: "Not found." } };
  if (request.method !== "GET")
    return { status: 405, body: { ok: false, error: "Only GET is allowed." }, headers: { allow: "GET" } };
  // A Mac with no token answers exactly like a wrong token, so a stranger learns nothing.
  const expected = options.token();
  const given = bearerOf(request.authorization);
  if (expected === null || given === null || !sameToken(given, expected))
    return { status: 401, body: { ok: false, error: "Missing or wrong token." }, headers: { "www-authenticate": "Bearer" } };
  try {
    return { status: 200, body: await options.feed() };
  } catch (error) {
    options.onError?.(error instanceof Error ? error.message : String(error));
    return { status: 500, body: { ok: false, error: "bb could not list its chats." } };
  }
}

/** Runs the portal until the signal aborts. Binds the loopback address only. */
export async function runPortal(options: PortalOptions, signal: AbortSignal): Promise<void> {
  const server = http.createServer((request, response) => {
    request.resume(); // never read a body
    void answer(
      { method: request.method, url: request.url, authorization: request.headers.authorization },
      options,
    ).then((reply) => {
      const text = JSON.stringify(reply.body);
      response.writeHead(reply.status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-length": Buffer.byteLength(text),
        ...reply.headers,
      });
      response.end(text);
    }).catch(() => response.destroy());
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.maxHeadersCount = 60;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
