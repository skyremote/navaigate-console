// bb-plugin-duo-layout: frontend entry. It adds no page and no panel; it only
// runs the Duo layout content script (see duo-layout.ts).
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { installDuoLayout } from "./duo-layout";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "duo-layout",
    mount({ signal }) {
      installDuoLayout(signal);
    },
  });
});
