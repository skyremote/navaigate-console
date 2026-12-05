// @vitest-environment jsdom
// The BB Health card in NavFit's "nas" mode: the one quiet line under "Health" ("as of", not signed in), no Apple
// Health import and no Oura connect button on this Mac. Local mode keeps the card as it was.
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localDateKey } from "../health-data";

const today = localDateKey(Date.now());
const ready = { status: "ready" as const, checkedAt: new Date().toISOString(), message: null, days: [{ day: today, sleep: 80, readiness: 70, activity: 60, steps: 4000, sleepSeconds: 28_000, hrv: 40, restingHeartRate: 50, stressSeconds: 0 }] };
const answers = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  return { ...actual, useRpc: () => ({ call: async (name: string) => (name in answers.value ? answers.value[name] : null) }) };
});

import { OuraCard } from "../src/oura-card";

afterEach(() => { cleanup(); answers.value = {}; });
const line = () => document.querySelector('[data-nav-part="health-source"]');

describe("Health card and NavFit's source", () => {
  it("shows the last good answer from the NavFit server with a quiet 'as of' line, and offers no Apple Health import", async () => {
    answers.value = { oura_home: ready, navfit_source: { mode: "nas", state: "stale", asOf: "2026-11-30T09:05:00.000Z", line: "As of 10:05 · your NavFit server did not answer just now" } };
    render(<OuraCard />);
    await waitFor(() => expect(line()?.textContent).toBe("As of 10:05 · your NavFit server did not answer just now"));
    expect(screen.getByRole("button", { name: /^Recovery: / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apple Health/ })).toBeNull();
    expect(document.body.textContent).toContain("Apple Health reaches your NavFit server from the NavFit app on the iPhone.");
  });

  it("says in one line that BB is not signed in, and offers nothing that would fail", async () => {
    answers.value = { oura_home: { status: "unavailable", checkedAt: null, days: [], message: null }, navfit_source: { mode: "nas", state: "signed-out", asOf: null, line: "BB is not signed in to your NavFit server yet." } };
    render(<OuraCard />);
    await waitFor(() => expect(line()?.textContent).toBe("BB is not signed in to your NavFit server yet."));
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(document.querySelector('[data-nav-part="health-places"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/could not|failed|Connect Oura/i);
  });

  it("is the card as it was in local mode: no line, and the import is offered", async () => {
    answers.value = { oura_home: ready, navfit_source: { mode: "local", state: "local", asOf: null, line: null } };
    render(<OuraCard />);
    await waitFor(() => screen.getByRole("button", { name: /^Recovery: / }));
    expect(line()).toBeNull();
    expect(screen.getByRole("button", { name: "Import Apple Health" })).toBeTruthy();
  });
});
