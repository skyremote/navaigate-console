import { afterEach, beforeEach } from "vitest";
import { resetRpcFlight } from "../src/rpc-flight";
import { clearSnaps } from "../src/snapshot";

beforeEach(() => {
  resetRpcFlight({ minGapMs: 0 });
  // Saved answers from one test must never seed a card in the next.
  clearSnaps();
});

afterEach(() => {
  resetRpcFlight({ minGapMs: 0 });
});
