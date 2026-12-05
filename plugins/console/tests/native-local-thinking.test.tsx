// @vitest-environment jsdom
// A Local chat on Claude Code: bb's thinking menu without the levels the local model refuses,
// and a chat that still holds one moved to High.
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishComposerHandle, unpublishComposerHandle } from "../src/composer-bridge";
import { LOCAL_THINKING_CSS, LocalThinkingGuard, LocalThinkingMenu } from "../src/local-thinking";

const KEY = "thread:thr_local";
const handle = (reasoningLevel: string, setSelection = vi.fn(async () => ({}))) => {
  publishComposerHandle(KEY, { api: { setSelection } as never, view: { selection: { reasoningLevel } } as never });
  return setSelection;
};
/** bb's menu as it renders (bb core, ModelReasoningMenu), in a portal outside the composer. */
function menu(): HTMLElement {
  const group = document.createElement("div");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "Reasoning");
  group.innerHTML = ["Low", "Medium", "High", "Extra High", "Ultracode", "Max"].map((l) => `<button role="radio" aria-label="${l}">${l}</button>`).join("");
  document.body.append(group);
  return group;
}
const shown = (group: HTMLElement) => [...group.querySelectorAll("button")].filter((b) => getComputedStyle(b).display !== "none").map((b) => b.getAttribute("aria-label"));

afterEach(() => { cleanup(); document.body.innerHTML = ""; unpublishComposerHandle(KEY); });

describe("the thinking menu of a Local chat on Claude Code", () => {
  it("shows Low, Medium, High and Extra High only while the chat is on screen", () => {
    const group = menu();
    expect(shown(group)).toEqual(["Low", "Medium", "High", "Extra High", "Ultracode", "Max"]);
    const view = render(<LocalThinkingMenu />);
    expect(shown(group)).toEqual(["Low", "Medium", "High", "Extra High"]);
    view.unmount();
    expect(shown(group)).toEqual(["Low", "Medium", "High", "Extra High", "Ultracode", "Max"]);
  });
  it("names bb's own buttons, nothing wider", () => {
    expect(LOCAL_THINKING_CSS).toBe('[role="radiogroup"][aria-label="Reasoning"] button[aria-label="Ultracode"],[role="radiogroup"][aria-label="Reasoning"] button[aria-label="Max"]{display:none!important}');
  });
});

describe("an open Local chat that still holds a refused level", () => {
  it("is moved to High, as if picked by hand", async () => {
    const setSelection = handle("max");
    render(<LocalThinkingGuard threadId="thr_local" />);
    await waitFor(() => expect(setSelection).toHaveBeenCalledWith({ reasoningLevel: "high" }));
    expect(setSelection).toHaveBeenCalledTimes(1);
  });
  it("is left alone on a level the model accepts, and before its composer has mounted", () => {
    const setSelection = handle("xhigh");
    render(<LocalThinkingGuard threadId="thr_local" />);
    expect(setSelection).not.toHaveBeenCalled();
    render(<LocalThinkingGuard threadId="thr_other" />);
    expect(setSelection).not.toHaveBeenCalled();
  });
  it("does not stop the chat when bb refuses the change", async () => {
    const setSelection = handle("ultracode", vi.fn(async () => Promise.reject(new Error("queued editor"))));
    render(<LocalThinkingGuard threadId="thr_local" />);
    await waitFor(() => expect(setSelection).toHaveBeenCalledTimes(1));
  });
});
