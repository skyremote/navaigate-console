// A Local chat on Claude Code offers only the thinking levels its model accepts.
//
// bb's picker lists Claude's own levels for every chat on Claude Code, and its menu opens in a
// portal outside the composer, so the plugin cannot hand it a shorter list. While a Local chat on
// Claude Code is on screen, a style rule hides the buttons of the refused levels in that menu
// (desktop popover and phone drawer share the markup), and a chat that still holds a refused
// level is moved to High, as if picked by hand. The rule is page-wide: a second, online chat shown
// beside a Local one loses the same buttons until the Local chat leaves the screen.
import { useEffect } from "react";
import { useComposerHandle } from "./composer-bridge";
import { LOCAL_LEVEL, LOCAL_REFUSED_LABELS, isRefusedLocalLevel } from "./session-profile";

/** bb core, ModelReasoningMenu: a radio group named "Reasoning" whose buttons carry the level's label. */
const REASONING_GROUP = '[role="radiogroup"][aria-label="Reasoning"]';
export const LOCAL_THINKING_CSS = `${LOCAL_REFUSED_LABELS.map((label) => `${REASONING_GROUP} button[aria-label="${label}"]`).join(",")}{display:none!important}`;

/** Hides the refused levels in bb's thinking menu for as long as it is mounted. */
export function LocalThinkingMenu() {
  return <style data-nav-part="local-thinking-levels">{LOCAL_THINKING_CSS}</style>;
}

/** An open Local chat on Claude Code: the shorter menu, and a refused level it still holds becomes High. */
export function LocalThinkingGuard({ threadId }: { threadId: string }) {
  const handle = useComposerHandle(threadId);
  const api = handle?.api;
  const level = handle?.view.selection?.reasoningLevel;
  useEffect(() => {
    if (api && isRefusedLocalLevel(level)) void api.setSelection({ reasoningLevel: LOCAL_LEVEL }).catch(() => undefined);
  }, [api, level]);
  return <LocalThinkingMenu />;
}
