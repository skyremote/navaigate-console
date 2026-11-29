// Pure rules of the Duo layout, kept free of the DOM so they can be tested.

export type DuoView = "chats" | "menu";

/** What one press of the top-left button does on a touch screen. */
export interface Step {
  /** The view the left side shows after the press. */
  view: DuoView;
  /** True when bb's own button must also run (it opens or closes the left side). */
  pass: boolean;
}

/**
 * Three views in a loop: Chats, Menu (icons with titles, chats hidden), Hidden.
 * bb owns open and closed; this add-on owns only the Menu view in between.
 */
export function nextStep(showing: boolean, view: DuoView, hasRail = true): Step {
  // No icon column (bb's Top list navigation, or another plugin's list): there
  // is nothing to title, so the button stays bb's own and the Menu never opens.
  if (!hasRail) return { view: "chats", pass: true };
  if (!showing) return { view: "chats", pass: true };
  if (view === "chats") return { view: "menu", pass: false };
  return { view: "chats", pass: true };
}

export interface RailLabel {
  name: string;
  badge: string | null;
}

/**
 * Turn a rail button's accessible name into a title and an optional badge.
 * "Search threads (⌘ K)" gives "Search threads"; "More, Tasks: 134 open tasks"
 * gives "More" with the badge "Tasks: 134 open tasks".
 */
export function cleanLabel(aria: string): RailLabel {
  const text = aria.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const cut = text.indexOf(", ");
  if (cut === -1) return { name: text, badge: null };
  const badge = text.slice(cut + 2).trim();
  return { name: text.slice(0, cut).trim(), badge: badge === "" ? null : badge };
}

/** Give two items with the same title different titles, in rail order. */
export function distinctNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count === 1) return name;
    return name === "Home" && count === 2 ? "Console home" : `${name} ${count}`;
  });
}

/** The lock is on unless the saved choice says "off": a new phone starts locked. */
export function isLocked(saved: string | null): boolean {
  return saved !== "off";
}

export interface ChatRow {
  href: string;
  title: string;
  /** The row's second line: model and state, for example "Fable · High, Stopped with an error". */
  detail: string;
}

/**
 * The chats the Menu lists, in the sidebar's own order: one row per chat,
 * no empty titles, at most `limit`. `aria` is the row's accessible name,
 * "<title>, <model line>[, <state>]".
 */
export function pickChats(
  rows: readonly { href: string | null; title: string | null; aria: string | null }[],
  limit: number,
): ChatRow[] {
  const seen = new Set<string>();
  const out: ChatRow[] = [];
  for (const row of rows) {
    const href = (row.href ?? "").trim();
    const title = (row.title ?? "").replace(/\s+/g, " ").trim();
    if (href === "" || title === "" || seen.has(href)) continue;
    seen.add(href);
    const aria = (row.aria ?? "").replace(/\s+/g, " ").trim();
    const detail = aria.startsWith(`${title}, `) ? aria.slice(title.length + 2) : "";
    out.push({ href, title, detail });
    if (out.length >= limit) break;
  }
  return out;
}
