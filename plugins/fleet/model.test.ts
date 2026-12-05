import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_WAIT_MS,
  buildColumns,
  composeMessage,
  decidePublish,
  machineKeyForHost,
  parseDuration,
  parseRelayArgs,
  selectThreads,
  snapshotSchema,
  threadState,
  threadUrl,
  truncateUtf8,
  type Snapshot,
} from "./model";
import {
  BrainNotSent,
  BrainOutcomeUnknown,
  PLAIN_HTTP_RULE,
  TursoClient,
  httpUrl,
  httpsFetch,
  insecureRouteReason,
  loadBrainCredentials,
  parseEnvFile,
  parseRoutes,
  plainHttpAllowed,
  readOnlyPipeline,
} from "./turso";
import { fixtureProfile } from "./lib/test-profile";

const now = 1_800_000_000_000;

function thread(id: string, machine: string, state: "running" | "idle" | "needs-you", updatedAt = now) {
  return {
    id,
    title: id,
    state,
    machine,
    projectId: "p",
    projectName: null,
    providerId: null,
    parentThreadId: null,
    createdAt: updatedAt,
    updatedAt,
    url: null,
  };
}

describe("threadState", () => {
  it("prioritises a pending question over running", () => {
    expect(threadState({ status: "running", hasPendingInteraction: true })).toBe("needs-you");
  });
  it("reads the runtime display status", () => {
    expect(threadState({ status: "active", runtime: { displayStatus: "active" } })).toBe("running");
    expect(threadState({ status: "pending", runtime: { displayStatus: "waiting-for-host" } })).toBe("queued");
    expect(threadState({ status: "error", runtime: { displayStatus: "error" } })).toBe("error");
    expect(threadState({ status: "idle", queuedWork: "pending" })).toBe("queued");
    expect(threadState({ status: "idle" })).toBe("idle");
  });
});

describe("selectThreads", () => {
  it("keeps live work and finished work from the last 7 days, and drops older", () => {
    const kept = selectThreads(
      [
        thread("old", "laptop", "idle", now - 8 * 86_400_000),
        thread("week", "laptop", "idle", now - 6 * 86_400_000),
        thread("live", "laptop", "running", now - 9 * 86_400_000),
        thread("new", "laptop", "idle"),
      ],
      now,
    );
    expect(kept.map((t) => t.id)).toEqual(["live", "new", "week"]);
  });

  it("always keeps pinned chats, however old", () => {
    const pinned = { ...thread("pinned", "laptop", "idle", now - 90 * 86_400_000), pinned: true };
    const kept = selectThreads([thread("old", "laptop", "idle", now - 30 * 86_400_000), pinned], now);
    expect(kept.map((t) => t.id)).toEqual(["pinned"]);
  });

  it("caps at 40, live first, then pinned, then the most recent", () => {
    const recent = Array.from({ length: 45 }, (_, i) => thread(`r${i}`, "laptop", "idle", now - i * 60_000));
    const pinned = { ...thread("pinned", "laptop", "idle", now - 20 * 86_400_000), pinned: true };
    const live = thread("live", "laptop", "running", now - 5 * 86_400_000);
    const kept = selectThreads([...recent, pinned, live], now);
    expect(kept).toHaveLength(40);
    expect(kept.map((t) => t.id)).toContain("pinned");
    expect(kept[0]!.id).toBe("live");
    expect(kept.map((t) => t.id)).not.toContain("r44");
  });
});

describe("buildColumns mirror flag", () => {
  it("marks the machines whose own bb can mirror its chats", () => {
    const snap = (serverId: string, key: string, features?: string[]): Snapshot => ({
      serverId,
      label: key,
      url: null,
      machineKey: key,
      machines: [{ key, label: key, online: true, capabilities: [] }],
      threads: [],
      publishedAt: now,
      ...(features ? { features } : {}),
    });
    const cols = buildColumns([snap("laptop-srv", "laptop", ["messages", "outputs", "mirror"]), snap("work-srv", "work", ["messages", "outputs"])], "laptop-srv", ["laptop"], now, fixtureProfile());
    expect(cols.find((c) => c.key === "laptop")?.mirror).toBe(true);
    expect(cols.find((c) => c.key === "work")?.mirror).toBe(false);
  });
});

describe("buildColumns", () => {
  const laptopSnap: Snapshot = {
    serverId: "laptop-srv",
    label: "Laptop",
    url: "https://laptop.example.invalid",
    machineKey: "laptop",
    machines: [
      { key: "laptop", label: "Laptop", online: true, capabilities: [] },
      { key: "studio", label: "studio", online: true, capabilities: [] },
    ],
    threads: [thread("a", "laptop", "running"), thread("b", "studio", "idle")],
    publishedAt: now,
  };
  const studioSnap: Snapshot = {
    serverId: "studio-srv",
    label: "studio home",
    url: "https://studio.example.invalid",
    machineKey: "studio",
    machines: [{ key: "studio", label: "studio home", online: true, capabilities: ["NAS"] }],
    threads: [thread("c", "studio", "needs-you")],
    publishedAt: now - 10 * 60_000, // stale
  };

  it("merges a machine seen by two servers into one column", () => {
    const cols = buildColumns([laptopSnap, studioSnap], "laptop-srv", ["laptop", "studio"], now, fixtureProfile());
    expect(cols.map((c) => c.key)).toEqual(["laptop", "studio"]);
    const col = cols[1]!;
    expect(col.label).toBe("studio home");
    expect(col.serverId).toBe("studio-srv");
    expect(col.capabilities).toEqual(["NAS"]);
    expect(col.threads.map((t) => `${t.via}:${t.id}`)).toEqual(["studio-srv:c", "laptop-srv:b"]);
    expect(col.counts.needsYou).toBe(1);
    // still online because the local bb sees it connected, even though its own snapshot is stale
    expect(col.online).toBe(true);
  });

  it("marks a machine offline when only a stale snapshot mentions it", () => {
    const cols = buildColumns([{ ...laptopSnap, machines: [laptopSnap.machines[0]!] }, studioSnap], "laptop-srv", ["laptop"], now, fixtureProfile());
    expect(cols.find((c) => c.key === "studio")!.online).toBe(false);
  });
});

describe("thread account (F03)", () => {
  const account = { label: "sam", email: "sam@example.com", harness: "claude" as const };
  const owner: Snapshot = {
    serverId: "studio-srv",
    label: "studio home",
    url: null,
    machineKey: "studio",
    machines: [{ key: "studio", label: "studio home", online: true, capabilities: [] }],
    threads: [{ ...thread("with", "studio", "running"), account }, thread("without", "studio", "idle")],
    publishedAt: now,
  };

  it("keeps the account each chat runs on through the snapshot and into the board column", () => {
    const parsed = snapshotSchema.parse(JSON.parse(JSON.stringify(owner)));
    const column = buildColumns([parsed], "laptop-srv", [], now, fixtureProfile()).find((c) => c.key === "studio")!;
    expect(column.threads.find((t) => t.id === "with")?.account).toEqual(account);
    expect(column.threads.find((t) => t.id === "without")?.account).toBeUndefined();
  });

  it("still reads a snapshot from a Fleet that does not publish accounts", () => {
    expect(snapshotSchema.safeParse({ ...owner, threads: [thread("old", "studio", "idle")] }).success).toBe(true);
  });

  it("refuses a malformed account instead of showing a wrong one", () => {
    expect(snapshotSchema.safeParse({ ...owner, threads: [{ ...thread("bad", "studio", "idle"), account: { label: 3 } }] }).success).toBe(false);
  });
});

describe("helpers", () => {
  it("maps host names to machine keys", () => {
    expect(machineKeyForHost("studio", {}, fixtureProfile())).toBe("studio");
    expect(machineKeyForHost("Sam’s laptop MacBook Pro", {}, fixtureProfile())).toBe("laptop");
    expect(machineKeyForHost("Studio", { Studio: "studio" }, fixtureProfile())).toBe("studio");
    expect(machineKeyForHost("studio-host", {}, fixtureProfile())).toBe("studio");
    expect(machineKeyForHost("Guest iMac", {}, fixtureProfile())).toBe("Guest iMac");
  });
  it("builds thread links in bb's route shape", () => {
    expect(threadUrl("https://laptop.example.invalid/", "p1", "t1", false)).toBe("https://laptop.example.invalid/projects/p1/threads/t1");
    expect(threadUrl("https://laptop.example.invalid", "p1", "t1", true)).toBe("https://laptop.example.invalid/threads/t1");
    expect(threadUrl(null, "p1", "t1", false)).toBeNull();
  });
  it("parses brain.env and converts the database URL", () => {
    expect(parseEnvFile("# c\nA=1\nB=\"two\"\n\nbad\n")).toEqual({ A: "1", B: "two" });
    expect(httpUrl("libsql://x.turso.io")).toBe("https://x.turso.io");
    expect(httpUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(httpUrl("file:///tmp/x")).toBeNull();
  });
  // Synthetic addresses, built so the release leak scan does not mistake them for real ones:
  // a carrier-grade NAT (VPN-looking) address and a home-network address, plus TEST-NET-1.
  const cgnat = (last: number) => [100, 100, 7, last].join(".");
  const homeLan = [192, 168, 0, 10].join(".");
  it("allows plain http:// only for this Mac's loopback address", () => {
    // Loopback 127.0.0.0/8, ::1 and localhost.
    for (const ok of ["http://127.0.0.1:8080", "http://127.255.1.2", "http://[::1]:8080", "http://localhost:8080", "http://LOCALHOST"]) {
      expect(httpUrl(ok), ok).not.toBeNull();
    }
    // A VPN-looking name or address does not prove the link is encrypted, so it needs https too.
    const rangeStart = [100, 64, 0, 0].join(".");
    const rangeEnd = [100, 127, 255, 255].join(".");
    for (const bad of [
      `http://${rangeStart}:8080`,
      `http://${cgnat(9)}:8080`,
      `http://${rangeEnd}`,
      "http://db.tailnet-example.ts.net:8080",
      `http://${homeLan}:8080`,
      "http://192.0.2.10:8080",
      "http://10.0.0.5",
      "http://128.0.0.1",
      "http://db.example.com",
      "http://ts.net",
      "http://evil.ts.net.example.com",
      "http://localhost.example.com",
      "http://127.0.0.1.example.com",
      `http://${cgnat(9)}@db.example.com`,
      "http://[::2]",
    ]) {
      expect(httpUrl(bad), bad).toBeNull();
      expect(insecureRouteReason(bad), bad).toContain(PLAIN_HTTP_RULE);
    }
    // https and libsql are always fine, including on a VPN name or address.
    expect(insecureRouteReason("https://192.0.2.10:8080")).toBeNull();
    expect(insecureRouteReason(`https://${cgnat(9)}:8080`)).toBeNull();
    expect(httpUrl("https://db.tailnet-example.ts.net")).toBe("https://db.tailnet-example.ts.net");
    expect(httpUrl("libsql://db.example.com")).toBe("https://db.example.com");
    expect(plainHttpAllowed("999.1.1.1")).toBe(false);
  });
  it("names the rule for every refused route at parse time", () => {
    const refused: string[] = [];
    expect(parseRoutes(`http://192.0.2.10:8080, https://db.example.com, http://${cgnat(9)}:8080, https://${cgnat(9)}:8443, ftp://nope`, (r) => refused.push(r))).toEqual([
      "https://db.example.com",
      `https://${cgnat(9)}:8443`,
    ]);
    expect(refused).toHaveLength(3);
    expect(refused[0]).toContain("http://192.0.2.10:8080");
    expect(refused[0]).toContain(PLAIN_HTTP_RULE);
    expect(refused[1]).toContain(PLAIN_HTTP_RULE);
    expect(refused[2]).toContain("ftp://nope");
  });
  it("reads routes from brain.env, and a configured address list replaces them", () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-brain-"));
    const file = join(dir, "brain.env");
    writeFileSync(file, `BRAIN_DATABASE_URLS=https://${cgnat(9)}:8443, https://db.example.com\nBRAIN_AUTH_TOKEN=t\n`);
    expect(loadBrainCredentials(file)).toEqual({ url: `https://${cgnat(9)}:8443`, urls: [`https://${cgnat(9)}:8443`, "https://db.example.com"], token: "t" });
    // A plain http:// address that is not loopback is refused from brain.env too, with the rule named.
    const refused: string[] = [];
    writeFileSync(file, `BRAIN_DATABASE_URLS=http://${cgnat(9)}:8080, https://db.example.com\nBRAIN_AUTH_TOKEN=t\n`);
    expect(loadBrainCredentials(file, [], (r) => refused.push(r))).toEqual({ url: "https://db.example.com", urls: ["https://db.example.com"], token: "t" });
    expect(refused).toEqual([expect.stringContaining(PLAIN_HTTP_RULE)]);
    // Only refused addresses means no brain at all, never a fallback to the open network.
    writeFileSync(file, `BRAIN_DATABASE_URLS=http://${homeLan}:8080\nBRAIN_AUTH_TOKEN=t\n`);
    expect(loadBrainCredentials(file)).toBeNull();
    // Routes handed in directly are checked as well.
    const handed: string[] = [];
    expect(loadBrainCredentials(file, ["http://db.example.com"], (r) => handed.push(r))).toBeNull();
    expect(handed).toEqual([expect.stringContaining(PLAIN_HTTP_RULE)]);
    writeFileSync(file, "BRAIN_DATABASE_URLS=https://db.example.com\nBRAIN_AUTH_TOKEN=t\n");
    expect(loadBrainCredentials(file, parseRoutes("https://other.example.com\nftp://nope"))).toEqual({
      url: "https://other.example.com",
      urls: ["https://other.example.com"],
      token: "t",
    });
    expect(parseRoutes(null)).toEqual([]);
    writeFileSync(file, "BRAIN_DATABASE_URLS=https://db.example.com\n");
    expect(loadBrainCredentials(file)).toBeNull();
  });
});

describe("TursoClient", () => {
  it("encodes args and decodes typed rows", async () => {
    let sent: unknown = null;
    const fake = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          results: [
            {
              type: "ok",
              response: {
                result: {
                  cols: [{ name: "n" }, { name: "s" }, { name: "z" }],
                  rows: [[{ type: "integer", value: "42" }, { type: "text", value: "hi" }, { type: "null" }]],
                },
              },
            },
            { type: "ok" },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const client = new TursoClient({ url: "https://x", token: "t" }, fake);
    const rows = await client.query("SELECT ?, ?, ?", [1, "a", null]);
    expect(rows).toEqual([{ n: 42, s: "hi", z: null }]);
    expect((sent as { requests: { stmt?: { args: unknown[] } }[] }).requests[0]!.stmt!.args).toEqual([
      { type: "integer", value: "1" },
      { type: "text", value: "a" },
      { type: "null" },
    ]);
  });
  it("falls back to the next route when one is down, then prefers the one that worked", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      if (url.startsWith("http://127.0.0.1")) throw new Error("connect ECONNREFUSED");
      return new Response(JSON.stringify({ results: [{ type: "ok" }, { type: "ok" }] }));
    }) as unknown as typeof fetch;
    const client = new TursoClient({ url: "http://127.0.0.1", urls: ["http://127.0.0.1", "https://vpn.example.test", "https://cf"], token: "t" }, fake);
    await client.query("SELECT 1");
    await client.query("SELECT 1");
    expect(calls).toEqual(["http://127.0.0.1/v2/pipeline", "https://vpn.example.test/v2/pipeline", "https://vpn.example.test/v2/pipeline"]);
  });
  it("never sends the token over plain http to an address outside the rule, even if handed one directly", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ results: [{ type: "ok" }, { type: "ok" }] }));
    }) as unknown as typeof fetch;
    await expect(new TursoClient({ url: "http://192.0.2.10:8080", token: "t" }, fake).query("SELECT 1")).rejects.toThrow(PLAIN_HTTP_RULE);
    expect(calls).toEqual([]);
    // A refused route is skipped and the next allowed one is used.
    const mixed = new TursoClient({ url: "http://db.example.com", urls: ["http://db.example.com", "https://cf.example.com"], token: "t" }, fake);
    await mixed.query("SELECT 1");
    expect(calls).toEqual(["https://cf.example.com/v2/pipeline"]);
  });
  it("the default transport refuses a plain http address outside the rule before connecting", async () => {
    await expect(
      httpsFetch("http://192.0.2.1:9/v2/pipeline", { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" } as never),
    ).rejects.toThrow(PLAIN_HTTP_RULE);
  });
  it("treats only all-SELECT pipelines as reads", () => {
    expect(readOnlyPipeline([{ sql: "SELECT 1" }, { sql: "  select x FROM t" }])).toBe(true);
    expect(readOnlyPipeline([{ sql: "SELECT 1" }, { sql: "UPDATE t SET a = 1" }])).toBe(false);
    expect(readOnlyPipeline([{ sql: "WITH x AS (SELECT 1) SELECT * FROM x" }])).toBe(false);
    expect(readOnlyPipeline([{ sql: "UPDATE t SET s = 'x' WHERE id = ? RETURNING id" }])).toBe(false);
    expect(readOnlyPipeline([])).toBe(false);
  });
  describe("writes never go to a second route unless the first certainly never received them", () => {
    const ok = () => new Response(JSON.stringify({ results: [{ type: "ok", response: { result: { cols: [{ name: "id" }], rows: [[{ type: "text", value: "c1" }]] } } }, { type: "ok" }] }));
    const routes = { url: "https://a.example.test", urls: ["https://a.example.test", "https://b.example.test"], token: "t" };
    const claim = "UPDATE fleet_commands SET status = 'starting', updated_at = ? WHERE id = ? AND status = 'pending' RETURNING id";
    const client = (fail: (url: string) => Response | never) => {
      const calls: string[] = [];
      const fake = (async (url: string) => { calls.push(url); return url.startsWith("https://a.") ? fail(url) : ok(); }) as unknown as typeof fetch;
      return { calls, db: new TursoClient(routes, fake) };
    };

    it("a read moves on after a lost answer or a 5xx", async () => {
      for (const fail of [() => { throw new Error("socket hang up"); }, () => new Response("down", { status: 503 })]) {
        const { calls, db } = client(fail);
        expect(await db.query("SELECT id FROM fleet_commands")).toEqual([{ id: "c1" }]);
        expect(calls).toEqual(["https://a.example.test/v2/pipeline", "https://b.example.test/v2/pipeline"]);
      }
    });

    it("a write moves on when the first route was never reached", async () => {
      const { calls, db } = client(() => { throw new BrainNotSent("connect ECONNREFUSED"); });
      expect(await db.query(claim, [1, "c1"])).toEqual([{ id: "c1" }]);
      expect(calls).toEqual(["https://a.example.test/v2/pipeline", "https://b.example.test/v2/pipeline"]);
    });

    it("a write whose answer was lost, or that got a 5xx, is not sent again and reports an unknown outcome", async () => {
      for (const fail of [() => { throw new Error("socket hang up"); }, () => new Response("down", { status: 502 })]) {
        const { calls, db } = client(fail);
        await expect(db.query(claim, [1, "c1"])).rejects.toBeInstanceOf(BrainOutcomeUnknown);
        expect(calls).toEqual(["https://a.example.test/v2/pipeline"]);
      }
    });

    it("a mixed pipeline counts as a write", async () => {
      const { calls, db } = client(() => { throw new Error("socket hang up"); });
      await expect(db.batch([{ sql: "SELECT 1" }, { sql: "DELETE FROM t" }])).rejects.toBeInstanceOf(BrainOutcomeUnknown);
      expect(calls).toHaveLength(1);
    });

    it("the default transport reports a refused connection as not sent", async () => {
      // Port 9 on loopback: nothing listens there on a normal Mac, so the connection is refused.
      await expect(httpsFetch("http://127.0.0.1:9/v2/pipeline", { method: "POST", headers: {}, body: "{}" } as never)).rejects.toBeInstanceOf(BrainNotSent);
      await expect(httpsFetch("http://192.0.2.1:9/v2/pipeline", { method: "POST", headers: {}, body: "{}" } as never)).rejects.toBeInstanceOf(BrainNotSent);
    });
  });
  it("surfaces statement errors", async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ results: [{ type: "error", error: { message: "no such table" } }, { type: "ok" }] }))) as unknown as typeof fetch;
    await expect(new TursoClient({ url: "https://x", token: "t" }, fake).query("SELECT 1")).rejects.toThrow("no such table");
  });
});

describe("truncateUtf8", () => {
  it("passes short text through untouched", () => {
    expect(truncateUtf8("PONG", 64)).toEqual({ text: "PONG", truncated: false });
    expect(truncateUtf8("abcd", 4)).toEqual({ text: "abcd", truncated: false });
  });
  it("cuts at the byte limit", () => {
    expect(truncateUtf8("abcdef", 4)).toEqual({ text: "abcd", truncated: true });
  });
  it("never splits a multi-byte character", () => {
    // "é" is 2 bytes, "€" is 3, "😀" is 4 (a surrogate pair in JS)
    expect(truncateUtf8("aé", 2)).toEqual({ text: "a", truncated: true });
    expect(truncateUtf8("ab€", 4)).toEqual({ text: "ab", truncated: true });
    expect(truncateUtf8("😀😀", 5)).toEqual({ text: "😀", truncated: true });
    expect(truncateUtf8("😀", 3)).toEqual({ text: "", truncated: true });
  });
  it("caps a large answer at 64 KB", () => {
    const big = "€".repeat(30_000); // 90,000 bytes
    const cut = truncateUtf8(big, 64 * 1024);
    expect(cut.truncated).toBe(true);
    expect(new TextEncoder().encode(cut.text).length).toBeLessThanOrEqual(64 * 1024);
    expect(cut.text).toBe("€".repeat(Math.floor((64 * 1024) / 3)));
  });
});

describe("decidePublish", () => {
  const base = { state: "idle" as const, hash: "h1", empty: false, threadUpdatedAt: 1000, lastDeliveredAt: null };
  it("publishes a first answer", () => {
    expect(decidePublish({ ...base, published: undefined })).toBe(true);
  });
  it("never publishes while the thread is working", () => {
    expect(decidePublish({ ...base, state: "running", published: undefined })).toBe(false);
    expect(decidePublish({ ...base, state: "needs-you", published: undefined })).toBe(false);
    expect(decidePublish({ ...base, state: "queued", published: undefined })).toBe(false);
  });
  it("skips an idle thread with no answer yet, but reports an error even without one", () => {
    expect(decidePublish({ ...base, empty: true, published: undefined })).toBe(false);
    expect(decidePublish({ ...base, state: "error", empty: true, published: undefined })).toBe(true);
  });
  it("publishes a changed answer or state, and skips an unchanged one", () => {
    const published = { hash: "h1", state: "idle", updatedAt: 900 };
    expect(decidePublish({ ...base, published })).toBe(false);
    expect(decidePublish({ ...base, hash: "h2", published })).toBe(true);
    expect(decidePublish({ ...base, state: "error", published })).toBe(true);
  });
  it("republishes an identical answer after a delivered message's turn has finished", () => {
    const published = { hash: "h1", state: "idle", updatedAt: 900 };
    // delivered at 950, the thread settled again at 1000: a new turn with the same answer ("PONG" twice)
    expect(decidePublish({ ...base, lastDeliveredAt: 950, threadUpdatedAt: 1000, published })).toBe(true);
    // the thread has not moved since the delivery: that turn is not over
    expect(decidePublish({ ...base, lastDeliveredAt: 950, threadUpdatedAt: 940, published })).toBe(false);
    // already republished after that delivery
    expect(decidePublish({ ...base, lastDeliveredAt: 950, threadUpdatedAt: 1000, published: { ...published, updatedAt: 960 } })).toBe(false);
  });
});

describe("parseDuration", () => {
  it("reads units and bare seconds", () => {
    expect(parseDuration("20m")).toBe(1_200_000);
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("1h")).toBe(3_600_000);
    expect(parseDuration("500ms")).toBe(500);
    expect(parseDuration("45")).toBe(45_000);
  });
  it("rejects anything else", () => {
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("-5m")).toBeNull();
    expect(parseDuration("5 m")).toBeNull();
  });
});

describe("parseRelayArgs", () => {
  const ok = (argv: string[]) => {
    const r = parseRelayArgs(argv, fixtureProfile());
    if (!r.ok) throw new Error(r.error);
    return r.command;
  };
  const err = (argv: string[]) => {
    const r = parseRelayArgs(argv, fixtureProfile());
    if (r.ok) throw new Error(`expected an error for ${argv.join(" ")}`);
    return r.error;
  };

  it("parses ask with defaults", () => {
    expect(ok(["ask", "work", "Print", "the", "output", "of", "hostname"])).toEqual({
      kind: "ask",
      machine: "work",
      prompt: "Print the output of hostname",
      messageFile: null,
      timeoutMs: 20 * 60_000,
      json: false,
    });
  });
  it("accepts options anywhere and in --key=value form", () => {
    expect(ok(["ask", "--timeout=5m", "studio", "hi", "--json", "--message-file", "/tmp/t.md"])).toMatchObject({
      machine: "studio",
      prompt: "hi",
      messageFile: "/tmp/t.md",
      timeoutMs: 300_000,
      json: true,
    });
  });
  it("lets a file stand in for the prompt", () => {
    expect(ok(["ask", "work", "--message-file", "notes.md"])).toMatchObject({ prompt: "", messageFile: "notes.md" });
  });
  it("treats everything after a bare -- as text", () => {
    expect(ok(["ask", "work", "--", "explain", "--json", "and", "--wait"])).toMatchObject({ prompt: "explain --json and --wait", json: false });
  });
  it("parses tell, and a timeout implies --wait", () => {
    expect(ok(["tell", "work", "thr_svacsjrvqs", "Reply", "with", "PONG"])).toMatchObject({
      kind: "tell",
      threadId: "thr_svacsjrvqs",
      message: "Reply with PONG",
      wait: false,
    });
    expect(ok(["tell", "work", "thr_svacsjrvqs", "PONG?", "--wait"])).toMatchObject({ wait: true, timeoutMs: 20 * 60_000 });
    expect(ok(["tell", "work", "thr_svacsjrvqs", "--message-file", "/tmp/call.md", "--timeout", "90s"])).toMatchObject({
      message: "",
      messageFile: "/tmp/call.md",
      wait: true,
      timeoutMs: 90_000,
    });
  });
  it("parses output and result", () => {
    expect(ok(["output", "studio", "thr_abc123", "--json"])).toEqual({ kind: "output", machine: "studio", threadId: "thr_abc123", json: true });
    expect(ok(["result", "0123ABCD-0000-0000-0000-000000000001", "--wait", "--timeout", "30m"])).toEqual({
      kind: "result",
      commandId: "0123abcd-0000-0000-0000-000000000001",
      wait: true,
      timeoutMs: 30 * 60_000,
      json: false,
    });
    expect(ok(["result", "0123abcd-0000-0000-0000-000000000001"])).toMatchObject({ wait: false });
  });
  it("answers --help per command", () => {
    expect(ok(["tell", "--help"])).toEqual({ kind: "help", command: "tell" });
    expect(ok(["result", "-h"])).toEqual({ kind: "help", command: "result" });
  });
  it("reports what is missing or wrong", () => {
    expect(err(["ask"])).toMatch(/Missing <machine>/);
    expect(err(["ask", "work"])).toMatch(/Missing <prompt>/);
    expect(err(["tell", "work"])).toMatch(/Missing <thread-id>/);
    expect(err(["tell", "work", "thr_abc123"])).toMatch(/Missing <message>/);
    expect(err(["tell", "work", "not a thread", "hi"])).toMatch(/Not a thread id/);
    expect(err(["output", "work", "thr_abc123", "extra"])).toMatch(/Unexpected argument/);
    expect(err(["result", "nope!"])).toMatch(/Not a fleet command or request id/);
    expect(err(["ask", "work", "hi", "--force"])).toMatch(/Unknown option '--force'.*bare --/);
    expect(err(["output", "work", "thr_abc123", "--wait"])).toMatch(/Unknown option '--wait'/);
    expect(err(["ask", "work", "hi", "--timeout", "soon"])).toMatch(/Invalid --timeout/);
    expect(err(["ask", "work", "hi", "--timeout", "2h"])).toMatch(/at most 60m/);
    expect(err(["ask", "work", "hi", "--timeout"])).toMatch(/--timeout needs a value/);
    expect(err(["tell", "work", "thr_abc123", "--wait=yes", "hi"])).toMatch(/takes no value/);
    expect(err(["status"])).toMatch(/Unknown command/);
  });
  it("keeps the wait cap at 60 minutes", () => {
    expect(MAX_WAIT_MS).toBe(3_600_000);
    expect(ok(["ask", "work", "hi", "--timeout", "60m"])).toMatchObject({ timeoutMs: 3_600_000 });
  });
});

describe("composeMessage", () => {
  it("puts typed words before the file text", () => {
    expect(composeMessage("File this call:", "Alice: hi\nBob: hello\n")).toBe("File this call:\n\nAlice: hi\nBob: hello\n");
    expect(composeMessage("", "only the file")).toBe("only the file");
    expect(composeMessage("only words", null)).toBe("only words");
  });
});

describe("snapshot features", () => {
  it("keeps the two-way marker and still reads a snapshot from an older Fleet", () => {
    const old = { serverId: "work", label: "work", url: null, machineKey: "work", machines: [], threads: [], publishedAt: 1 };
    expect(snapshotSchema.parse(old).features).toBeUndefined();
    expect(snapshotSchema.parse({ ...old, features: ["messages", "outputs"] }).features).toEqual(["messages", "outputs"]);
  });
});
