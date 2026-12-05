// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearSnaps, readSnap, useSavedSince, useSavedState, writeSnap } from "../src/snapshot";

// A plain in-memory store, so the tests can prove nothing is written to it.
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  });
});

afterEach(() => {
  cleanup();
  clearSnaps();
  vi.unstubAllGlobals();
});

let setter: ((value: { n: number } | null) => void) | null = null;
function Card({ id }: { id: string }) {
  const [value, setValue] = useSavedState<{ n: number }>(id);
  setter = setValue;
  const since = useSavedSince();
  return <div data-testid="card">{value ? `n=${value.n}` : "Loading"}{since === null ? "" : " saved"}</div>;
}

describe("saved answers", () => {
  it("shows nothing saved on a first visit", () => {
    render(<Card id="a" />);
    expect(screen.getByTestId("card").textContent).toBe("Loading");
  });

  it("draws the last answer on the first frame of the next visit, and marks it as saved until the fresh one arrives", () => {
    const first = render(<Card id="a" />);
    act(() => setter!({ n: 1 }));
    expect(screen.getByTestId("card").textContent).toBe("n=1");
    first.unmount();

    render(<Card id="a" />);
    expect(screen.getByTestId("card").textContent).toBe("n=1 saved");
    act(() => setter!({ n: 2 }));
    expect(screen.getByTestId("card").textContent).toBe("n=2");
  });

  it("keeps answers in memory only, never in localStorage", () => {
    writeSnap("b", { n: 7, secret: "subject line" });
    expect(localStorage.length).toBe(0);
    expect(JSON.stringify([...Array(localStorage.length)].map((_, i) => localStorage.key(i)))).not.toContain("snap");
    expect(readSnap<{ n: number }>("b")?.value.n).toBe(7);
    // A reload (a fresh module memory) starts clean: nothing is read back from disk.
    clearSnaps();
    localStorage.setItem("nav-skin:snap:v1:b", JSON.stringify({ at: 1, value: { n: 9 } }));
    expect(readSnap("b")).toBeNull();
    render(<Card id="b" />);
    expect(screen.getByTestId("card").textContent).toBe("Loading");
  });

  it("keeps a large answer in memory", () => {
    writeSnap("d", { text: "x".repeat(700_000) });
    expect(localStorage.length).toBe(0);
    expect(readSnap<{ text: string }>("d")?.value.text.length).toBe(700_000);
  });

  it("stops marking a card as saved when it leaves the screen", () => {
    writeSnap("e", { n: 1 });
    const first = render(<Card id="e" />);
    expect(screen.getByTestId("card").textContent).toBe("n=1 saved");
    first.unmount();
    render(<Card id="fresh" />);
    expect(screen.getByTestId("card").textContent).toBe("Loading");
  });
});
