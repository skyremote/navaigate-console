import { describe, expect, it, vi } from "vitest";
import { sharedThreadContext } from "../src/thread-context-shared";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSdk() {
  const context = vi.fn((_input: { threadId: string }) => Promise.resolve({ usage: null as null | number }));
  return { sdk: { threads: { context } }, context };
}

describe("sharedThreadContext", () => {
  it("shares one pending request between concurrent callers for the same thread", async () => {
    const { sdk, context } = makeSdk();
    const gate = deferred<{ usage: number }>();
    context.mockReturnValueOnce(gate.promise);
    const a = sharedThreadContext(sdk, "t1");
    const b = sharedThreadContext(sdk, "t1");
    expect(context).toHaveBeenCalledTimes(1);
    expect(context).toHaveBeenCalledWith({ threadId: "t1" });
    gate.resolve({ usage: 7 });
    await expect(a).resolves.toEqual({ usage: 7 });
    await expect(b).resolves.toEqual({ usage: 7 });
  });

  it("keeps different threads apart", () => {
    const { sdk, context } = makeSdk();
    void sharedThreadContext(sdk, "t1");
    void sharedThreadContext(sdk, "t2");
    expect(context).toHaveBeenCalledTimes(2);
    expect(context.mock.calls.map((c) => c[0].threadId)).toEqual(["t1", "t2"]);
  });

  it("does not share across SDK clients (host or user scope)", () => {
    const one = makeSdk();
    const two = makeSdk();
    void sharedThreadContext(one.sdk, "t1");
    void sharedThreadContext(two.sdk, "t1");
    expect(one.context).toHaveBeenCalledTimes(1);
    expect(two.context).toHaveBeenCalledTimes(1);
  });

  it("forgets the request once it resolves, so a later call asks again (no stale cache)", async () => {
    const { sdk, context } = makeSdk();
    await sharedThreadContext(sdk, "t1");
    await sharedThreadContext(sdk, "t1");
    expect(context).toHaveBeenCalledTimes(2);
  });

  it("passes a rejection to every sharing caller, then clears so a retry asks again", async () => {
    const { sdk, context } = makeSdk();
    const gate = deferred<{ usage: null }>();
    context.mockReturnValueOnce(gate.promise);
    const a = sharedThreadContext(sdk, "t1");
    const b = sharedThreadContext(sdk, "t1");
    const boom = new Error("offline");
    gate.reject(boom);
    await expect(a).rejects.toBe(boom);
    await expect(b).rejects.toBe(boom);
    await expect(sharedThreadContext(sdk, "t1")).resolves.toEqual({ usage: null });
    expect(context).toHaveBeenCalledTimes(2);
  });

  it("turns a synchronous throw into a rejection and does not keep it pending", async () => {
    const boom = new Error("sync");
    const context = vi.fn(() => {
      throw boom;
    });
    const sdk = { threads: { context } } as unknown as { threads: { context(input: { threadId: string }): Promise<unknown> } };
    await expect(sharedThreadContext(sdk, "t1")).rejects.toBe(boom);
    context.mockImplementationOnce(() => Promise.resolve({ usage: 1 }));
    await expect(sharedThreadContext(sdk, "t1")).resolves.toEqual({ usage: 1 });
    expect(context).toHaveBeenCalledTimes(2);
  });
});
