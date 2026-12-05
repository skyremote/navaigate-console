// Daily Brief: the frontend entry. One page in the left sidebar, and the same brief as a tab
// beside any chat, opened from the Brief button in the chat's header.
//
// Compiled by `bb plugin build` into dist/app.js + dist/app.css. React and
// @get-bb/plugin-sdk/app are provided by the bb app at load time (never bundled).
import { useEffect, useState } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { BriefPage, BriefPanel } from "./src/brief-page";

const TAB = { id: "brief", context: { kind: "thread" }, availability: "action" } as const;
/** One Brief tab per chat: the same params focus the tab that is already open. */
const OPEN = { tab: TAB, params: { view: "brief" }, title: "Brief" } as const;

/** How many brief items are still open, for the header button. Read once a minute, for the whole app. */
function useOpenCount(): number | null {
  const rpc = useRpc<typeof rpcContract>();
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === "hidden") return;
      rpc.call("brief_today", { project: null, day: null }).then(
        (v) => setN(v.brief ? v.brief.items.filter((it) => !it.gone && it.task?.status !== "done" && it.task?.status !== "canceled").length : null),
        () => {},
      );
    };
    read();
    const id = window.setInterval(read, 60_000);
    return () => window.clearInterval(id);
  }, [rpc]);
  return n;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "brief",
    title: "Daily brief",
    // The sidebar draws the plugin's own mark (icons/brief.svg, set in package.json); this named icon is the fallback.
    icon: "Sunrise",
    // Routed at /plugins/daily-brief/brief.
    path: "brief",
    component: BriefPage,
  });

  // The brief beside a chat: a tab in the right-hand panel, so the user can work through it without leaving the chat.
  app.slots.experimental_tab({
    ...TAB,
    title: "Brief",
    icon: "Sunrise",
    tooltip: "Daily brief",
    layout: "flush",
    component: () => <BriefPanel />,
    run: ({ experimental_panel }) => {
      experimental_panel.openTab(OPEN);
    },
  });

  // The button that opens it, in the chat's header beside the other tools.
  app.slots.experimental_threadAction({
    id: "open-brief",
    title: "Daily brief",
    icon: "Sunrise",
    group: "brief",
    placement: "header",
    useData: () => useOpenCount(),
    // The header's own panel controller: it opens the tab beside the chat whose header was pressed.
    item: ({ data, experimental_panel }) => ({
      label: data ? `Brief ${data}` : "Brief",
      icon: "Sunrise",
      run: () => {
        experimental_panel.toggleTab(OPEN);
      },
    }),
  });
});
