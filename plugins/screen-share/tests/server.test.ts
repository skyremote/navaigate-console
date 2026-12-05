import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harvest = vi.hoisted(() => vi.fn());
vi.mock("../mailnames", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mailnames")>()),
  harvestMailNames: harvest,
}));

import plugin, { MAIL_OFF } from "../server";

type Handlers = Record<string, (input: unknown) => Promise<unknown>>;

/** A fake bb with just what the server touches. `getSettings` decides what settings.get() does. */
function fakeBb(getSettings: () => Promise<Record<string, unknown>>) {
  const kv = new Map<string, unknown>();
  let handlers: Handlers = {};
  let cli: { run(argv: string[]): Promise<{ exitCode: number; stdout?: string }> } | null = null;
  const bb = {
    settings: { define: () => ({ get: getSettings }) },
    storage: { kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) } },
    realtime: { publish: () => undefined },
    log: { info: () => undefined, warn: () => undefined },
    rpc: { register: (_c: unknown, h: Handlers) => void (handlers = h) },
    experimental_hooks: { on: () => undefined },
    cli: { register: (c: typeof cli) => void (cli = c) },
  };
  return { bb, kv, rpc: () => handlers, cli: () => cli! };
}

const LEARNED = { names: ["Alex Example"], parts: [], updatedAt: 1, source: "apple-mail" };

describe("Apple Mail is only read while 'Hide everyone I email' is on", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    harvest.mockReset();
    harvest.mockResolvedValue(LEARNED);
  });
  afterEach(() => vi.useRealTimers());

  it("does not read Mail on the schedule when settings fail to load", async () => {
    const f = fakeBb(() => Promise.reject(new Error("settings unavailable")));
    await plugin(f.bb as never);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(harvest).not.toHaveBeenCalled();
  });

  it("does not read Mail on the schedule while the setting is off", async () => {
    const f = fakeBb(async () => ({ hideMailContacts: false }));
    await plugin(f.bb as never);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(harvest).not.toHaveBeenCalled();
  });

  it("refuses the refresh RPC and the learn command while off, and keeps the stored list untouched", async () => {
    const f = fakeBb(async () => ({ hideMailContacts: false }));
    await plugin(f.bb as never);
    const out = (await f.rpc().mail_names_refresh!(null)) as { error?: string; names: string[] };
    expect(out.error).toBe(MAIL_OFF);
    expect(out.names).toEqual([]);
    const learn = await f.cli().run(["learn", "--json"]);
    expect(JSON.parse(learn.stdout!).error).toBe(MAIL_OFF);
    expect(harvest).not.toHaveBeenCalled();
    expect(f.kv.has("mailNames")).toBe(false);
  });

  it("refuses the refresh RPC when settings fail to load", async () => {
    const f = fakeBb(() => Promise.reject(new Error("settings unavailable")));
    await plugin(f.bb as never);
    const out = (await f.rpc().mail_names_refresh!(null)) as { error?: string };
    expect(out.error).toBe(MAIL_OFF);
    expect(harvest).not.toHaveBeenCalled();
  });

  it("reads Mail when the setting is on", async () => {
    const f = fakeBb(async () => ({ hideMailContacts: true, myAddresses: "", myName: "" }));
    await plugin(f.bb as never);
    const out = (await f.rpc().mail_names_refresh!(null)) as { names: string[]; error?: string };
    expect(out.error).toBeUndefined();
    expect(out.names).toEqual(["Alex Example"]);
    expect(harvest).toHaveBeenCalledTimes(1);
  });
});
