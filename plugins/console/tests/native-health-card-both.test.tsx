// @vitest-environment jsdom
// The BB Health card and /health/now give the same three numbers for one fixture (contract CONTRACT_v1, 1 Dec
// 2026): the card is rendered from the same snapshots /reader/card hands it, and its rings are read back
// from the page, so the card's own choices (stand-ins, steps, the shown Recovery) are part of the check.
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StrengthSession } from "../navfit-scores";

const card = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "navfit-both", "card.json"), "utf8"));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  return { ...actual, useRpc: () => ({ call: async (name: string) => (
    name === "oura_home" ? card.oura : name === "apple_health_home" ? card.apple : name === "navfit_workouts" ? card.workouts : null) }) };
});

import { OuraCard } from "../src/oura-card";
import { PLACE_KEY } from "../src/navfit-food-view";
import { healthNow } from "../server-health-now";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-01T11:00:00+01:00") }); });
afterEach(() => { cleanup(); vi.useRealTimers(); globalThis.localStorage?.removeItem?.(PLACE_KEY); });
const ring = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}: `) });
const number = (name: string) => { const hit = /: (\d+) out of 100/.exec(ring(name).getAttribute("aria-label") ?? ""); return hit ? Number(hit[1]) : null; };

describe("the card and /health/now", () => {
  it("show the same Sleep, Recovery and Strain, and the same Built from lines, for one fixture", async () => {
    const strength = new Map(Object.entries(card.workouts.strength)) as Map<string, StrengthSession[]>;
    const now = healthNow(card.oura, card.apple, card.today, Date.now(), new Map(), strength);
    expect(now.day).toBe("2026-12-01");
    expect(Object.values(now.scores).every((value) => typeof value === "number")).toBe(true);
    render(<OuraCard />);
    await waitFor(() => expect(number("Sleep")).not.toBeNull());
    // The workouts arrive in their own read: wait until Strain is built from them too.
    await waitFor(() => expect(ring("Strain").textContent).toContain(`Built from ${now.built.strain}`));
    expect({ sleep: number("Sleep"), recovery: number("Recovery"), strain: number("Strain") }).toEqual(now.scores);
    expect(ring("Sleep").textContent).toContain(`Built from ${now.built.sleep}`);
    expect(ring("Recovery").textContent).toContain(`Built from ${now.built.recovery}`);
    expect(ring("Strain").textContent).toContain(`Built from ${now.built.strain}`);
  });
});
