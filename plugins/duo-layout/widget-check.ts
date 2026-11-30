// The phone widget's setup, as a checklist. Pure: the caller gathers the facts,
// this turns them into lines and the one next step.

export interface WidgetFacts {
  portalOn: boolean;
  tokenPresent: boolean;
  /** The portal's answer on this Mac with the token: an HTTP status, or null when it did not answer. Undefined when not tried. */
  localStatus?: number | null;
  /** The public address the owner asked to check, if any. */
  address?: string;
  /** Its answer without a token (401 is right), or null when it did not answer. */
  publicNowStatus?: number | null;
  /** The answers of other paths on the same address, in the order of `otherPathsOf` (404 is right), or null. */
  publicOtherStatuses?: readonly (number | null)[];
  publicUrlSet: boolean;
}

export interface WidgetChecklist {
  lines: string[];
  /** True when every step that was checked passed. */
  ok: boolean;
}

const mark = (ok: boolean | null): string => (ok === null ? "[ ]" : ok ? "[x]" : "[!]");

/** The paths checked beside /now. bb's own port answers every one of them; the portal answers none. */
export const OTHER_PATHS = ["/", "/not-the-widget", "/api/v1/threads", "/api/v1/plugins", "/api/v1/projects", "/now/x"] as const;

/**
 * Only an https address ending in /now is a widget address. Returns the other
 * addresses on the same host to check, or null when the address is not one.
 */
export function otherPathsOf(address: string): string[] | null {
  try {
    const url = new URL(address.trim());
    if (url.protocol !== "https:" || url.pathname !== "/now") return null;
    return OTHER_PATHS.map((path) => `${url.origin}${path}`);
  } catch {
    return null;
  }
}

export function buildChecklist(facts: WidgetFacts): WidgetChecklist {
  const lines: string[] = [];
  let next: string | null = null;
  const need = (step: string): void => {
    if (next === null) next = step;
  };

  lines.push(`${mark(facts.portalOn)} 1. The widget portal is ${facts.portalOn ? "on" : "off"}.`);
  if (!facts.portalOn) need("bb plugin config duo-layout set widgetPortal true   then   bb plugin reload duo-layout");

  lines.push(`${mark(facts.tokenPresent)} 2. The phone token is ${facts.tokenPresent ? "there" : "missing"}.`);
  if (!facts.tokenPresent) need("bb duo-layout token --copy");

  if (facts.portalOn && facts.tokenPresent && facts.localStatus !== undefined) {
    const ok = facts.localStatus === 200;
    lines.push(`${mark(ok)} 3. The portal ${ok ? "answers on this Mac" : facts.localStatus === null ? "does not answer on this Mac" : `answers ${facts.localStatus} on this Mac`}.`);
    if (!ok) need("bb plugin reload duo-layout   (if it still fails, something else may hold port 38990)");
  } else {
    lines.push(`${mark(null)} 3. The portal's own answer is checked once steps 1 and 2 pass.`);
  }

  if (facts.address === undefined) {
    lines.push(`${mark(null)} 4. Public address: not checked. Add  --address https://your-address/now  to check it.`);
    need("Give the portal a public https address (see WIDGET.md, step 4), then run: bb duo-layout widget --address https://your-address/now");
  } else if (otherPathsOf(facts.address) === null) {
    lines.push(`${mark(false)} 4. Public address: ${facts.address} is not an https address that ends in /now.`);
    need("Use an address like https://your-address/now");
  } else {
    const now = facts.publicNowStatus;
    const others = facts.publicOtherStatuses ?? [];
    const nowOk = now === 401;
    const said = (status: number | null | undefined): string => (status === null || status === undefined ? "no answer" : String(status));
    // Any other path that answers with a page or data (a 2xx or a redirect) means
    // something behind this address is reachable beside the portal.
    const open = OTHER_PATHS.filter((_, index) => {
      const status = others[index];
      return typeof status === "number" && status >= 200 && status < 400;
    });
    const refused = OTHER_PATHS.every((_, index) => others[index] === 404);
    lines.push(`${mark(nowOk)} 4. Public address without a token: ${said(now)} (401 is right).`);
    lines.push(
      `${mark(open.length > 0 ? false : refused ? true : false)}    ${OTHER_PATHS.length} other paths on the same address: ${
        open.length > 0 ? `REACHABLE: ${open.join(", ")}` : refused ? "all refused with 404" : `answers ${OTHER_PATHS.map((_, index) => said(others[index])).join(", ")} (404 is right)`
      }.`,
    );
    if (open.length > 0) {
      need(`STOP: ${open.join(", ")} answers on that address. It reaches more than the widget portal, perhaps bb itself. Forward exactly /now and nothing else (WIDGET.md, step 4).`);
    } else if (!nowOk) {
      if (now === 200) need("STOP: the address answers without a token. It does not point at the widget portal. Fix the tunnel rule (WIDGET.md, step 4).");
      else if (now === 502 || now === 530) need("The address works but the portal is off or unreachable: check steps 1 and 3.");
      else need("Point the address at http://127.0.0.1:38990 for the path /now only (WIDGET.md, step 4).");
    } else if (!refused) {
      need("The other paths must all answer 404. Make the last tunnel rule a plain 404 (WIDGET.md, step 4).");
    }
  }

  lines.push(`${mark(facts.publicUrlSet)} 5. A tap opens bb: ${facts.publicUrlSet ? "publicUrl is set" : "publicUrl is not set, so the widget shows titles with no links (optional)"}.`);

  const ok = next === null;
  lines.push("");
  lines.push(
    ok
      ? "Mac side ready: among the paths checked, only /now reached the portal. This check cannot see other hostnames or other rules in your tunnel, so read those yourself. On the phone: build the bb Widget app (extras/bb-widget), then press Check now."
      : `Next: ${next}`,
  );
  return { lines, ok };
}
