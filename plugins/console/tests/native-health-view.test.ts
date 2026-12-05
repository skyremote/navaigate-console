import { describe, expect, it } from "vitest";
import { clampDay, dayKeys, latestOnOrBefore, median, position, quantile, shiftDay, smoothPath, spread, standing, strain, stripEnd, usualBand } from "../src/health-view";

describe("Health card day logic", () => {
  it("lists calendar days that end on the given day, across a month and a leap day", () => {
    expect(dayKeys("2026-11-02", 4)).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
    expect(shiftDay("2028-03-01", -1)).toBe("2028-02-29");
    expect(dayKeys("2026-11-28", 365)[0]).toBe("2025-11-29");
  });

  it("keeps a day inside the days BB holds", () => {
    expect(clampDay("2025-01-01", "2025-11-29", "2026-11-28")).toBe("2025-11-29");
    expect(clampDay("2027-01-01", "2025-11-29", "2026-11-28")).toBe("2026-11-28");
    expect(clampDay("2026-06-01", "2025-11-29", "2026-11-28")).toBe("2026-06-01");
  });

  it("moves the seven-day strip only when the chosen day leaves it", () => {
    const first = "2025-11-29";
    const last = "2026-11-28";
    expect(stripEnd("2026-11-25", last, first, last)).toBe(last); // still in view
    expect(stripEnd("2026-11-21", last, first, last)).toBe("2026-11-27"); // one day before the strip
    expect(stripEnd("2026-11-28", "2026-11-20", first, last)).toBe(last); // jumped forward
    expect(stripEnd(first, last, first, last)).toBe("2025-12-05"); // never runs before the first day
  });
});

describe("Health card figures", () => {
  it("scores Strain from steps and workouts, not from Oura's activity score", () => {
    expect(strain(null, null)).toBeNull();
    expect(strain(1905, null)).toBe(10); // A 27 November rest day, where Oura's activity score read 99
    expect(strain(10_000, null)).toBe(50);
    expect(strain(8000, 45)).toBe(78);
    expect(strain(25_000, 180)).toBe(100);
    expect(strain(null, 30)).toBe(25);
    expect(strain(0, 0)).toBe(0);
  });

  it("summarises a run of readings and places a value inside it", () => {
    expect(spread([])).toBeNull();
    expect(spread([4, 8, 6])).toEqual({ min: 4, max: 8, mean: 6 });
    expect(median([5, 1, 9])).toBe(5);
    expect(median([1, 3, 5, 9])).toBe(4);
    expect(position(6, 4, 8)).toBe(0.5);
    expect(position(99, 4, 8)).toBe(1);
    expect(position(5, 5, 5)).toBeNull();
  });

  it("carries the newest reading forward for measures that are not taken daily", () => {
    const days = dayKeys("2026-11-28", 10);
    const weight = new Map([["2026-11-20", 88.6], ["2026-11-26", 88.1]]);
    const read = (day: string) => weight.get(day) ?? null;
    expect(latestOnOrBefore(days, "2026-11-28", read)).toEqual({ day: "2026-11-26", value: 88.1 });
    expect(latestOnOrBefore(days, "2026-11-25", read)).toEqual({ day: "2026-11-20", value: 88.6 });
    expect(latestOnOrBefore(days, "2026-11-19", read)).toBeNull();
  });
});

describe("Health card standing and curve", () => {
  const month = [50, 52, 55, 58, 60, 61, 63, 65, 70, 90];

  it("reads a quarter, a half and three quarters off sorted readings", () => {
    expect(quantile([10, 20, 30, 40, 50], 0.5)).toBe(30);
    expect(quantile([10, 20, 30, 40], 0.25)).toBeCloseTo(17.5);
    expect(quantile([7], 0.9)).toBe(7);
  });

  it("places a day against its own last 30 days", () => {
    expect(standing(50, month, false)).toBe("low");
    expect(standing(90, month, false)).toBe("high");
    expect(standing(53, month, false)).toBe("below");
    expect(standing(60, month, false)).toBe("usual");
    expect(standing(72, month, false)).toBe("above");
  });

  it("gives no standing to a running total of a day still in progress, or to too few readings", () => {
    expect(standing(50, month, true)).toBeNull(); // 794 steps at 10:43 is not a 30-day low
    expect(standing(1, [1, 9], false)).toBeNull();
    expect(standing(5, [5, 5, 5, 5, 5, 5], false)).toBeNull();
  });

  it("marks the middle half of the readings as the usual band", () => {
    const band = usualBand(month)!;
    expect(band.from).toBeCloseTo((quantile(month, 0.25) - 50) / 40);
    expect(band.to).toBeCloseTo((quantile(month, 0.75) - 50) / 40);
    expect(band.from).toBeGreaterThan(0);
    expect(band.to).toBeLessThan(1);
    expect(usualBand([1, 2])).toBeNull();
  });

  it("draws a smooth line that passes through every reading and never overshoots one", () => {
    expect(smoothPath([])).toBe("");
    expect(smoothPath([[0, 5]])).toBe("M0.0,5.0");
    const points: Array<[number, number]> = [[0, 100], [10, 20], [20, 20], [30, 80], [40, 10]];
    const d = smoothPath(points);
    const numbers = d.replace(/[MC]/g, " ").trim().split(/[ ,]+/).map(Number);
    const ys = numbers.filter((_, i) => i % 2 === 1);
    expect(d.startsWith("M0.0,100.0")).toBe(true);
    expect(d.endsWith("40.0,10.0")).toBe(true);
    for (const [x, y] of points) expect(d).toContain(`${x.toFixed(1)},${y.toFixed(1)}`);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10); // no dip below the lowest reading
    expect(Math.max(...ys)).toBeLessThanOrEqual(100); // no peak above the highest
    expect(d).toContain("C13.3,20.0 16.7,20.0 20.0,20.0"); // a flat stretch stays flat
  });
});
