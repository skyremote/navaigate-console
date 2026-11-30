// The Duo layout: a content script that restyles bb for a finger.
//
// The script decides whether the phone layout is on: by itself on a touch
// screen (`pointer: coarse`), or by the switch kept in this browser's storage
// (`duo-layout:mode` = "off", "on", or absent for automatic). Its rules are in
// the page only while the layout is on, and every listener returns early while
// it is off, so a Mac with a mouse or trackpad never sees a change. The only
// rules always present hide this script's own elements and style the one small
// button that switches the layout back on, on a touch screen.
//
// While the phone layout is on:
//   0. A rail down the right edge: Chats, New thread, bb's own destinations,
//      the Menu, the lock and a phone button that switches the layout off, one
//      tap each. On a screen that keeps a strip on the right for its clock and
//      battery, the rail sits inside that strip. bb's own icon column on the
//      left is hidden, and the chats take its room.
//   1. The lock, at the foot of the rail. Locked (the default): chat rows,
//      headings and icon rows do not lift or drag under a finger. In the wide
//      layout that also switches off the icons' long-press menu, because bb
//      starts both from the same press. Unlocked: rows drag as on the Mac.
//   2. The strip that resizes the chat list goes. A wide touch screen starts on
//      the Menu, and a tab remembers the view it was left on.
//   3. The top-left button gets a finger-sized target and steps through three
//      views: Chats, Menu (titles, a New thread row and the first chats), Hidden.
//   4. Helper Desk's right-hand mascot (another plugin's) is hidden.
//
// It needs bb's icon column (the Rail navigation) for the Menu and for the
// rail's page icons. Without one it leaves the top-left button alone.
//
// It owns one <style> node, attributes on <html> (data-duo-on, data-duo-view,
// data-duo-lock, data-duo-strip), two attributes on each rail button, and its
// own elements: the right rail (with the lock and the phone button), the
// switch-on button, New thread and the Menu's chats. It adds capture-phase
// listeners (click, dragstart, pointerdown), resize, orientation and visibility
// listeners, three observers and one timer, and removes all of it on abort.
import { cleanLabel, distinctNames, isLocked, nextStep, pickChats, type DuoView } from "./duo-core";

const STYLE_ID = "duo-layout-style";
const VIEW_ATTR = "data-duo-view";
const LABEL_ATTR = "data-duo-label";
const BADGE_ATTR = "data-duo-badge";
const LOCK_ATTR = "data-duo-lock";
const LOCK_KEY = "duo-layout:lock";
const LOCK_ID = "duo-layout-lock";
const NEW_ID = "duo-layout-new-thread";
const CHATS_ID = "duo-layout-chats";
const RIGHT_ID = "duo-layout-rail";
const MODE_ID = "duo-layout-mode";
const MODE_KEY = "duo-layout:mode";
const VIEW_KEY = "duo-layout:view";
// The Console's chat list marks its rows draggable; bb's own list does not, so
// fall back to any link to a chat inside the list.
const CHAT_ROWS = '[data-testid="nav-rail-sidebar-body"] a[draggable="true"][href]';
const CHAT_ROWS_ANY = '[data-testid="nav-rail-sidebar-body"] a[href*="/threads/"]';

/**
 * A chat row's title. The Console's row carries it as its own title; bb's own
 * row carries it on a child, or only in its name ("Open <title>").
 */
function rowTitle(row: HTMLAnchorElement): string | null {
  const own = row.getAttribute("title") ?? row.querySelector("[title]")?.getAttribute("title");
  if (own) return own;
  const name = row.getAttribute("aria-label") ?? "";
  if (name.startsWith("Open ")) return name.slice(5);
  return row.textContent;
}

function chatRows(): HTMLAnchorElement[] {
  const rows = [...document.querySelectorAll<HTMLAnchorElement>(CHAT_ROWS)];
  return rows.length > 0 ? rows : [...document.querySelectorAll<HTMLAnchorElement>(CHAT_ROWS_ANY)];
}
const CHAT_LIMIT = 8;
const PANEL = '[data-sidebar="panel"]';
const LOCKED = `html[${LOCK_ATTR}="on"]`;
const TOGGLE = 'button[aria-label^="Toggle sidebar"]';
const RAIL = '[data-testid="app-nav-rail"]';
const RAIL_NAV = '[data-testid="sidebar-navigation-rail"]';
const MENU = `html[${VIEW_ATTR}="menu"]`;

const CSS = `
#${LOCK_ID}, #${NEW_ID}, #${CHATS_ID}, #${RIGHT_ID}, #${MODE_ID} { display: none; }
@media (pointer: coarse) {
  /* 1. Locked: nothing lifts under a resting finger, and a finger on an icon
     row scrolls the list. Unlocked: rows drag as on the Mac. */
  ${LOCKED} ${PANEL} [draggable="true"] {
    -webkit-user-drag: none;
    -webkit-touch-callout: none;
  }
  ${LOCKED} ${RAIL} button { touch-action: pan-y; }
  /* The right rail: bb's destinations down the right edge, under the clock and
     battery, one tap each. Glass, rounded, clear of the page header and the home bar. */
  #${RIGHT_ID} {
    position: fixed;
    z-index: 43;
    top: var(--duo-rail-top, calc(env(safe-area-inset-top) + var(--bb-app-chrome-row-height, 48px) + 6px));
    right: var(--duo-rail-right, 6px);
    bottom: var(--duo-rail-bottom, calc(env(safe-area-inset-bottom) + 10px));
    width: 46px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 6px 0;
    border-radius: 23px;
    border: 1px solid color-mix(in oklab, var(--foreground, #fff) 12%, transparent);
    background: color-mix(in oklab, var(--background, #000) 70%, transparent);
    -webkit-backdrop-filter: blur(20px) saturate(1.5);
    backdrop-filter: blur(20px) saturate(1.5);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3), inset 0 1px 0 color-mix(in oklab, var(--foreground, #fff) 9%, transparent);
    color: var(--muted-foreground, currentColor);
    -webkit-user-select: none;
    user-select: none;
    touch-action: pan-y;
  }
  /* The page keeps clear of the rail. bb already keeps clear of the screen's
     own right-hand strip, so nothing is added for that. */
  [data-sidebar="inset"] { margin-right: 56px; }
  /* A screen with its clock and battery in a strip down the right (the iPhone
     Duo unfolded sideways): the rail sits in that strip, under the clock, and
     the page gets the full width beside it. */
  html[data-duo-strip] [data-sidebar="inset"] { margin-right: 0; }
  #${RIGHT_ID} > div {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: 100%;
  }
  #${RIGHT_ID} > div[data-scroll] {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    padding: 4px 0;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 12px, #000 calc(100% - 12px), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, #000 12px, #000 calc(100% - 12px), transparent 100%);
  }
  #${RIGHT_ID} > div[data-scroll]::-webkit-scrollbar { display: none; }
  #${RIGHT_ID} > hr {
    width: 20px;
    height: 1px;
    margin: 3px 0;
    border: 0;
    background: color-mix(in oklab, var(--foreground, #fff) 14%, transparent);
    flex: none;
  }
  #${RIGHT_ID} button {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 38px;
    height: 38px;
    padding: 0;
    border: 0;
    border-radius: 13px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    transition: transform 120ms ease, background-color 160ms ease, color 160ms ease;
  }
  #${RIGHT_ID} button:active { transform: scale(0.9); }
  #${RIGHT_ID} button > svg, #${RIGHT_ID} button > span:first-child { width: 19px; height: 19px; pointer-events: none; }
  #${RIGHT_ID} button[data-on] {
    color: var(--foreground, currentColor);
    background: color-mix(in oklab, var(--foreground, #fff) 13%, transparent);
  }
  #${RIGHT_ID} button[data-on]::before {
    content: "";
    position: absolute;
    left: -4px;
    top: 11px;
    bottom: 11px;
    width: 3px;
    border-radius: 3px;
    background: var(--ring, var(--foreground, currentColor));
  }
  #${RIGHT_ID} button[data-badge]::after {
    content: "";
    position: absolute;
    top: 7px;
    right: 7px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--destructive, #f87171);
    box-shadow: 0 0 0 2px var(--background, #000);
  }
  #${RIGHT_ID} #${LOCK_ID}[aria-pressed="false"] {
    color: var(--foreground, currentColor);
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring, currentColor) 60%, transparent);
  }
  @media (prefers-reduced-motion: reduce) { #${RIGHT_ID} button { transition: none; } }
  /* The right rail carries bb's destinations, so bb's own icon column on the
     left gives its room to the chats. It comes back, with titles, in the Menu. */
  html:not([${VIEW_ATTR}="menu"]) ${RAIL_NAV},
  html:not([${VIEW_ATTR}="menu"]) ${RAIL_NAV} ~ div:not([data-sidebar]) { display: none !important; }
  html:not([${VIEW_ATTR}="menu"]) [data-testid="nav-rail-sidebar-body"],
  html:not([${VIEW_ATTR}="menu"]) [data-testid="sidebar-footer-body"] { grid-column: 1 / -1; }
  html:not([${VIEW_ATTR}="menu"]) [data-testid="nav-rail-sidebar-body"] > div,
  html:not([${VIEW_ATTR}="menu"]) [data-testid="sidebar-footer-body"] > div { left: 0; width: 100% !important; }
  html:not([${VIEW_ATTR}="menu"]) [data-testid="app-sidebar-top-reserve-row"] { padding-left: 46px; }
  /* Helper Desk's right-hand mascot stays off a touch screen: its choice lives
     in each browser's own storage, so on a phone the cloud kept coming back. */
  .hd-companion { display: none !important; }
  #${LOCK_ID} svg { width: 17px; height: 17px; }
  /* 2. No resize strip on the edge of the chat list. */
  [data-testid="app-sidebar-resize-handle"] { display: none !important; }
  /* 3. A finger-sized target for the top-left button, without moving it. */
  ${TOGGLE} { position: relative; }
  ${TOGGLE}::after { content: ""; position: absolute; inset: -10px; }

  /* 4a. Hidden: when the chats hide, the icon column goes too. */
  [data-collapsible="rail"] > [data-sidebar="gap"] { width: 0 !important; }
  [data-collapsible="rail"] > [data-sidebar="panel"] {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  /* With the icon column gone, the button sits over the page header: make room. */
  [data-collapsible="rail"] ~ main [data-testid="app-page-header-content-row"] {
    padding-left: 32px !important;
  }

  /* 4b. Menu: the icon column widens, shows titles, and the chats hide. */
  ${MENU} [data-testid="nav-rail-sidebar-body"],
  ${MENU} [data-testid="sidebar-footer-body"] { display: none !important; }
  ${MENU} ${RAIL_NAV} {
    grid-column: 1 / -1;
    width: 100% !important;
    min-width: 0;
  }
  ${MENU} ${RAIL_NAV} > div:first-child {
    display: block;
    height: auto;
    padding: 6px 8px 4px;
  }
  ${MENU} #${NEW_ID} {
    display: flex;
    align-items: center;
    gap: 10px;
    width: calc(100% - 44px);
    margin-left: 44px;
    min-width: 0;
    height: 36px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 15px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  ${MENU} #${NEW_ID} svg { width: 17px; height: 17px; flex: none; }
  /* The Menu's chats: real rows from the chat list, then "All chats". */
  ${MENU} #${CHATS_ID} { display: block; margin-top: 8px; }
  #${CHATS_ID} > p, ${MENU} ${RAIL}::before {
    margin: 0;
    padding: 6px 12px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted-foreground, currentColor);
  }
  ${MENU} ${RAIL}::before { content: "Menu"; padding: 6px 20px 4px; }
  #${CHATS_ID} > div {
    max-height: min(300px, 36vh);
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  #${CHATS_ID} button {
    display: block;
    width: 100%;
    min-height: 44px;
    padding: 5px 12px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  #${CHATS_ID} button > span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    line-height: 18px;
  }
  #${CHATS_ID} button > span + span {
    font-size: 12px;
    line-height: 16px;
    color: var(--muted-foreground, currentColor);
  }
  #${CHATS_ID} button[data-all] {
    min-height: 36px;
    font-size: 13px;
    font-weight: 600;
    color: var(--muted-foreground, currentColor);
  }
  ${MENU} ${RAIL} { align-items: stretch; }
  ${MENU} ${RAIL} > div {
    align-items: stretch;
    gap: 2px;
    padding: 2px 8px 8px;
  }
  ${MENU} ${RAIL} > div > span { width: 100%; }
  ${MENU} ${RAIL} button[${LABEL_ATTR}],
  ${MENU} ${RAIL_NAV} ~ div:not([data-sidebar]) button[${LABEL_ATTR}] {
    width: 100% !important;
    height: 44px !important;
    min-height: 44px;
    justify-content: flex-start !important;
    gap: 12px !important;
    padding: 0 12px !important;
    border-radius: 10px;
    font-size: 15px;
    overflow: hidden;
  }
  ${MENU} button[${LABEL_ATTR}]::after {
    content: attr(${LABEL_ATTR});
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
  }
  ${MENU} button[${BADGE_ATTR}]::before {
    content: attr(${BADGE_ATTR});
    order: 9;
    flex: 0 1 auto;
    max-width: 48%;
    margin-left: auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    opacity: 0.65;
  }
  ${MENU} ${RAIL_NAV} ~ div:not([data-sidebar]) {
    grid-column: 1 / -1;
    width: 100% !important;
    height: auto !important;
    justify-content: stretch !important;
    padding: 4px 8px calc(8px + env(safe-area-inset-bottom));
  }
}
@media (pointer: coarse) and (min-width: 768px) {
  /* On the wide screen the Menu needs less room than the chat list. */
  ${MENU} [data-sidebar="gap"],
  ${MENU} [data-sidebar="panel"] { width: 248px !important; }
}
`;

/** True when the left side is on screen, in the phone drawer or the wide layout. */
function sidebarShowing(): boolean {
  const backdrop = document.querySelector("[data-sidebar-mobile-backdrop]");
  if (backdrop !== null) return backdrop.getAttribute("data-state") === "open";
  const wrap = document.querySelector('[data-sidebar="gap"]')?.parentElement;
  return wrap?.getAttribute("data-state") === "expanded";
}

function railButtons(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      `${RAIL} button[aria-label], ${RAIL_NAV} ~ div:not([data-sidebar]) button[aria-label]`,
    ),
  ];
}

/** Write a clean title (and badge) on every rail button for the Menu view. */
function labelRail(): void {
  const buttons = railButtons();
  const labels = buttons.map((button) => cleanLabel(button.getAttribute("aria-label") ?? ""));
  const names = distinctNames(labels.map((label) => label.name));
  buttons.forEach((button, index) => {
    const name = names[index] ?? "";
    const badge = labels[index]?.badge ?? null;
    if (button.getAttribute(LABEL_ATTR) !== name) button.setAttribute(LABEL_ATTR, name);
    if (badge === null) button.removeAttribute(BADGE_ATTR);
    else if (button.getAttribute(BADGE_ATTR) !== badge) button.setAttribute(BADGE_ATTR, badge);
  });
}

const SVG = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON_LOCKED = `<svg ${SVG}><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const ICON_UNLOCKED = `<svg ${SVG}><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>`;
const ICON_CHATS = `<svg ${SVG}><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.4a.5.5 0 0 1-.8-.4V16.5A2.5 2.5 0 0 1 4 14z"/></svg>`;
const ICON_MENU = `<svg ${SVG}><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/></svg>`;
const ICON_PHONE = `<svg ${SVG}><rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/></svg>`;
const ICON_PLUS = `<svg ${SVG}><path d="M12 5v14M5 12h14"/></svg>`;

function readLock(): boolean {
  try {
    return isLocked(window.localStorage.getItem(LOCK_KEY));
  } catch {
    return true;
  }
}

function writeLock(locked: boolean): void {
  try {
    window.localStorage.setItem(LOCK_KEY, locked ? "on" : "off");
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

/**
 * Start a new thread with bb's own button, which stays in the page while the
 * chats hide. If this bb names that button differently, the rail's Home does
 * the same job: bb's Home is the new-thread screen.
 */
function startNewThread(): void {
  const own =
    document.querySelector<HTMLElement>('button[aria-label^="New thread"]') ??
    document.querySelector<HTMLElement>(`${RAIL} button[aria-label="Home"]`);
  own?.click();
}

// The rules apply while the phone layout is on. The script decides that (a touch
// screen by itself, or the switch), so the rules carry no pointer test of their own.
const BASE_CSS = `
#${LOCK_ID}, #${NEW_ID}, #${CHATS_ID}, #${RIGHT_ID}, #${MODE_ID} { display: none; }
@media (pointer: coarse) {
  /* Phone layout switched off on a touch screen: one small button brings it back. */
  #${MODE_ID} {
    position: fixed;
    z-index: 43;
    right: calc(env(safe-area-inset-right) + 10px);
    bottom: calc(env(safe-area-inset-bottom) + 14px);
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid color-mix(in oklab, var(--foreground, #fff) 14%, transparent);
    background: color-mix(in oklab, var(--background, #000) 72%, transparent);
    -webkit-backdrop-filter: blur(18px);
    backdrop-filter: blur(18px);
    color: var(--foreground, currentColor);
    cursor: pointer;
  }
  #${MODE_ID} svg { width: 19px; height: 19px; }
}
`;
const RULES_CSS = CSS.replace("@media (pointer: coarse) {", "@media all {").replace(
  "@media (pointer: coarse) and (min-width: 768px) {",
  "@media (min-width: 768px) {",
);

export function installDuoLayout(signal: AbortSignal): void {
  if (signal.aborted || typeof document === "undefined") return;
  const touch = window.matchMedia("(pointer: coarse)");
  // "off" switches the phone layout off on this device, "on" forces it on (for a
  // look on a Mac); anything else follows the screen: on for touch, off for a mouse.
  const readMode = (): string => {
    try {
      return window.localStorage.getItem(MODE_KEY) ?? "auto";
    } catch {
      return "auto";
    }
  };
  let phone = false;
  const coarse = { get matches(): boolean { return phone; } };
  const compact = window.matchMedia("(max-width: 767px)");
  const root = document.documentElement;

  for (const id of [STYLE_ID, LOCK_ID, NEW_ID, CHATS_ID, RIGHT_ID, MODE_ID]) document.getElementById(id)?.remove();
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = BASE_CSS;
  document.head.append(style);

  let locked = readLock();
  root.setAttribute(LOCK_ATTR, locked ? "on" : "off");

  const lock = document.createElement("button");
  lock.id = LOCK_ID;
  lock.type = "button";
  function paintLock(): void {
    lock.setAttribute("aria-pressed", String(locked));
    lock.setAttribute(
      "aria-label",
      locked ? "Rows and icons are locked. Tap to let them drag." : "Rows and icons can drag. Tap to lock them.",
    );
    lock.innerHTML = locked ? ICON_LOCKED : ICON_UNLOCKED;
  }
  paintLock();
  lock.addEventListener("click", () => {
    locked = !locked;
    writeLock(locked);
    root.setAttribute(LOCK_ATTR, locked ? "on" : "off");
    paintLock();
  });

  const newThread = document.createElement("button");
  newThread.id = NEW_ID;
  newThread.type = "button";
  newThread.innerHTML = `${ICON_PLUS}<span>New thread</span>`;
  newThread.addEventListener("click", startNewThread);
  // The Menu's chats: the first rows of the real chat list, which stays in the
  // page while it is hidden. A tap presses the real row, so bb opens the chat
  // exactly as it does from the list.
  const chats = document.createElement("div");
  chats.id = CHATS_ID;
  let chatsShown = "";
  function drawChats(): void {
    const rows = pickChats(
      // Only the first rows can make the list, so a long chat list is not read in full.
      chatRows().slice(0, CHAT_LIMIT * 3).map((row) => ({
        href: row.getAttribute("href"),
        title: rowTitle(row),
        aria: row.getAttribute("aria-label"),
      })),
      CHAT_LIMIT,
    );
    // bb's own chat list draws no rows while it is hidden, so an empty read
    // while the Menu shows keeps the rows read just before it hid.
    if (rows.length === 0 && chatsShown !== "" && view === "menu") return;
    const signature = JSON.stringify(rows);
    if (signature === chatsShown) return;
    chatsShown = signature;
    const heading = document.createElement("p");
    heading.textContent = "Chats";
    const list = document.createElement("div");
    for (const row of rows) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.href = row.href;
      const title = document.createElement("span");
      title.textContent = row.title;
      button.append(title);
      if (row.detail !== "") {
        const detail = document.createElement("span");
        detail.textContent = row.detail;
        button.append(detail);
      }
      list.append(button);
    }
    const all = document.createElement("button");
    all.type = "button";
    all.dataset.all = "";
    all.textContent = rows.length === 0 ? "Show the chat list" : "All chats";
    chats.replaceChildren(heading, list, all);
  }
  chats.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button === null) return;
    if (button.dataset.all !== undefined) {
      setView("chats");
      return;
    }
    const wanted = button.dataset.href;
    const press = () => chatRows().find((row) => row.getAttribute("href") === wanted);
    const row = press();
    if (row !== undefined) {
      row.click();
      return;
    }
    // The real row is not drawn while the list hides: show the list, then press it.
    setView("chats");
    window.setTimeout(() => {
      if (!signal.aborted) press()?.click();
    }, 80);
  });

  /** New thread and the chats live in the empty strip beside the top-left button. */
  function placeNewThread(): void {
    const strip = document.querySelector(`${RAIL_NAV} > div:first-child`);
    if (strip === null) return;
    if (newThread.parentElement !== strip) strip.append(newThread);
    if (chats.parentElement !== strip) strip.append(chats);
    drawChats();
  }

  // The right rail: Chats and New thread on top, bb's own destinations in the
  // middle (copies of its icons; a tap presses the real one), the Menu and the
  // lock at the bottom. Every action takes one tap.
  const rail = document.createElement("nav");
  rail.id = RIGHT_ID;
  rail.setAttribute("aria-label", "Quick rail");
  const railTop = document.createElement("div");
  const railMiddle = document.createElement("div");
  railMiddle.dataset.scroll = "";
  const railBottom = document.createElement("div");
  function railButton(label: string, icon: string, press: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.innerHTML = icon;
    button.addEventListener("click", press);
    return button;
  }
  const chatsButton = railButton("Chats", ICON_CHATS, () => openLeft("chats"));
  const menuButton = railButton("Menu", ICON_MENU, () => openLeft("menu"));
  railTop.append(chatsButton, railButton("New thread", ICON_PLUS, startNewThread));
  const leave = railButton("Switch the phone layout off", ICON_PHONE, () => setMode("off"));
  railBottom.append(menuButton, lock, leave);
  const modeButton = railButton("Switch the phone layout on", ICON_PHONE, () => setMode("auto"));
  modeButton.id = MODE_ID;
  document.body.append(modeButton);
  rail.append(railTop, document.createElement("hr"), railMiddle, document.createElement("hr"), railBottom);
  document.body.append(rail);

  // Where the rail sits. Most screens: at the right edge, under the page header.
  // A screen that keeps a wide strip on the right for its clock and battery:
  // inside that strip, centred, below the clock and ring.
  const STRIP_MIN = 60;
  // How far down the clock and battery ring reach in that strip. Measured on an
  // iPhone Duo unfolded sideways; another device with such a strip may differ.
  const STRIP_CLOCK = 116;
  const gauge = document.createElement("div");
  gauge.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;width:0;height:0;padding-right:env(safe-area-inset-right)";
  function placeRail(): void {
    if (!phone) return;
    document.body.append(gauge);
    const inset = Number.parseFloat(window.getComputedStyle(gauge).paddingRight) || 0;
    gauge.remove();
    if (inset >= STRIP_MIN) {
      root.setAttribute("data-duo-strip", "");
      rail.style.setProperty("--duo-rail-right", `${Math.max(4, Math.round((inset - 46) / 2))}px`);
      rail.style.setProperty("--duo-rail-top", `${STRIP_CLOCK}px`);
      rail.style.setProperty("--duo-rail-bottom", "calc(env(safe-area-inset-bottom) + 16px)");
    } else {
      root.removeAttribute("data-duo-strip");
      rail.style.setProperty("--duo-rail-right", `${Math.round(inset) + 6}px`);
      rail.style.removeProperty("--duo-rail-top");
      rail.style.removeProperty("--duo-rail-bottom");
    }
  }
  window.addEventListener("resize", placeRail);
  window.addEventListener("orientationchange", placeRail);

  let bypass = false;
  /** Press bb's own top-left button without the three-view loop stepping in. */
  function pressToggle(): void {
    const toggle = document.querySelector<HTMLElement>(TOGGLE);
    if (toggle === null) return;
    bypass = true;
    try {
      toggle.click();
    } finally {
      bypass = false;
    }
  }
  /** One tap from the rail: open the left side on that view, switch to it, or close it. */
  function openLeft(target: DuoView): void {
    const wantMenu = target === "menu" && document.querySelector(RAIL_NAV) !== null;
    if (sidebarShowing()) {
      if (view === (wantMenu ? "menu" : "chats")) {
        setView("chats");
        pressToggle();
      } else setView(wantMenu ? "menu" : "chats");
      paintRail();
      return;
    }
    // Set the Menu first, then open: the left side opens straight onto it.
    if (wantMenu) setView("menu");
    pressToggle();
    window.setTimeout(paintRail, 250);
  }

  let railShown = "";
  /** Redraw the middle of the rail from bb's own icons, and mark what is open. */
  function paintRail(): void {
    const showing = sidebarShowing();
    chatsButton.toggleAttribute("data-on", showing && view === "chats");
    menuButton.toggleAttribute("data-on", showing && view === "menu");
    const real = railButtons().filter((button) => !button.hasAttribute("aria-haspopup"));
    const labels = real.map((button) => cleanLabel(button.getAttribute("aria-label") ?? ""));
    const names = distinctNames(labels.map((label) => label.name));
    const signature = JSON.stringify(
      real.map((button, index) => [names[index], labels[index]?.badge ?? "", button.getAttribute("aria-current") ?? ""]),
    );
    if (signature === railShown) return;
    railShown = signature;
    railMiddle.replaceChildren(
      ...real.map((button, index) => {
        const copy = document.createElement("button");
        copy.type = "button";
        copy.setAttribute("aria-label", names[index] ?? "");
        const icon = button.querySelector("svg, span")?.cloneNode(true);
        if (icon instanceof Element) {
          // A copy must not repeat an id or a test hook from bb's own icon.
          for (const node of [icon, ...icon.querySelectorAll("[id], [data-testid]")]) {
            node.removeAttribute("id");
            node.removeAttribute("data-testid");
          }
          copy.append(icon);
        }
        if (button.getAttribute("aria-current") !== null) copy.dataset.on = "";
        if (labels[index]?.badge) copy.dataset.badge = "";
        copy.addEventListener("click", () => {
          button.click();
          window.setTimeout(paintRail, 120);
        });
        return copy;
      }),
    );
  }
  // bb redraws its icons when the page changes; the rail follows without watching the whole page.
  let railFrame = 0;
  const railWatch = new MutationObserver(() => {
    if (railFrame !== 0) return;
    railFrame = window.requestAnimationFrame(() => {
      railFrame = 0;
      if (!phone) return;
      startView();
      paintRail();
    });
  });
  let watched: Element | null = null;
  // A wide touch screen starts on the Menu: New thread, the first chats and every
  // page with its title on the left, the rail on the right. A tab remembers the
  // view it was left on, so a reload comes back to it. It waits a few seconds for
  // bb to draw its chats and icons, so the Menu does not open empty.
  let startDone = false;
  let startSince = 0;
  function startView(): void {
    if (startDone || !phone || document.querySelector(TOGGLE) === null) return;
    let wanted: string | null = null;
    try {
      wanted = window.sessionStorage.getItem(VIEW_KEY);
    } catch {
      wanted = null;
    }
    // Narrow screens keep bb's own start: the chat, with the left side closed.
    if (wanted === "chats" || compact.matches || document.querySelector(RAIL_NAV) === null) {
      startDone = true;
      return;
    }
    if (startSince === 0) startSince = performance.now();
    const ready = chatRows().length > 0 && railButtons().length > 0;
    if (!ready && performance.now() - startSince < 6000) return;
    startDone = true;
    if (sidebarShowing() && view !== "menu") setView("menu");
    paintRail();
  }

  function watchRail(): void {
    if (!coarse.matches) return;
    startView();
    const panel = document.querySelector(PANEL);
    if (panel !== null && panel !== watched) {
      railWatch.disconnect();
      railWatch.observe(panel, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-current", "aria-label", "data-state"],
      });
      watched = panel;
    }
    paintRail();
  }
  // First paint must not wait on a timer: a phone slows timers on a page in the
  // background. While the layout is on and bb has not drawn its icons yet, a
  // short-lived observer catches them, then stops.
  const finder = new MutationObserver(() => {
    if (document.querySelector(`${RAIL} button[aria-label]`) === null) return;
    finder.disconnect();
    watchRail();
  });
  function findIcons(): void {
    finder.disconnect();
    if (document.querySelector(`${RAIL} button[aria-label]`) === null)
      finder.observe(document.body, { subtree: true, childList: true });
  }
  const railTimer = window.setInterval(watchRail, 1500);
  const wake = () => {
    if (document.visibilityState === "visible") watchRail();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", wake);

  // Locked on a touch screen: cancel the browser's own drag on the left side,
  // and keep a finger press on an icon row away from bb's drag-to-split, so the
  // press scrolls or taps and nothing lifts. Buttons that open a menu keep the
  // press. bb has no drag-to-split in the phone layout, so there the press goes
  // through and the icons' long-press menu keeps working.
  function guard(event: Event): void {
    if (!locked || !coarse.matches) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (event.type === "dragstart") {
      if (target.closest(PANEL) === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event instanceof PointerEvent && event.pointerType === "mouse") return;
    if (compact.matches) return;
    const row = target.closest(`${RAIL} button[aria-label]`);
    if (row === null || row.hasAttribute("aria-haspopup")) return;
    event.stopPropagation();
  }

  let view: DuoView = "chats";
  let menuSince = 0;
  let frame = 0;
  // Runs only while the Menu shows: keeps titles on rail buttons that bb
  // re-renders, and drops back to Chats when the left side closes another way
  // (a tap outside the drawer, a swipe, a menu item that closes the drawer).
  const observer = new MutationObserver(() => {
    if (frame !== 0) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (view !== "menu") return;
      // A Menu set a moment ago may still be opening: give bb time to show the left side.
      const opening = performance.now() - menuSince < 800;
      if (!coarse.matches || (!sidebarShowing() && !opening)) setView("chats");
      else {
        labelRail();
        placeNewThread();
      }
    });
  });

  function setView(next: DuoView): void {
    view = next;
    try {
      window.sessionStorage.setItem(VIEW_KEY, next);
    } catch {
      // Storage blocked: the view is not remembered across a reload.
    }
    if (next === "menu") menuSince = performance.now();
    if (next === "menu") {
      labelRail();
      placeNewThread();
      root.setAttribute(VIEW_ATTR, "menu");
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-state", "aria-label"],
      });
    } else {
      observer.disconnect();
      root.removeAttribute(VIEW_ATTR);
    }
  }

  function onClick(event: MouseEvent): void {
    if (!coarse.matches || bypass) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(TOGGLE) === null) return;
    const step = nextStep(sidebarShowing(), view, document.querySelector(RAIL_NAV) !== null);
    setView(step.view);
    window.setTimeout(paintRail, 250);
    if (!step.pass) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  /** Switch the phone layout on or off for this device, and remember it. */
  function applyMode(): void {
    const mode = readMode();
    const next = mode === "on" || (mode !== "off" && touch.matches);
    const applied = style.textContent !== BASE_CSS;
    if (next === phone && applied === phone) {
      modeButton.style.display = phone ? "none" : "";
      return;
    }
    phone = next;
    if (phone) {
      style.textContent = BASE_CSS + RULES_CSS;
      root.setAttribute("data-duo-on", "");
      placeRail();
      watchRail();
      findIcons();
    } else {
      finder.disconnect();
      railWatch.disconnect();
      watched = null;
      setView("chats");
      style.textContent = BASE_CSS;
      root.removeAttribute("data-duo-on");
      root.removeAttribute("data-duo-strip");
    }
    // The switch-on button shows only on a touch screen with the layout off.
    modeButton.style.display = phone ? "none" : "";
  }
  function setMode(mode: string): void {
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch {
      // Storage blocked: the choice lasts until the page reloads.
    }
    applyMode();
  }
  applyMode();
  touch.addEventListener("change", applyMode);

  document.addEventListener("click", onClick, true);
  document.addEventListener("dragstart", guard, true);
  document.addEventListener("pointerdown", guard, true);
  signal.addEventListener(
    "abort",
    () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("dragstart", guard, true);
      document.removeEventListener("pointerdown", guard, true);
      lock.remove();
      newThread.remove();
      chats.remove();
      rail.remove();
      modeButton.remove();
      touch.removeEventListener("change", applyMode);
      root.removeAttribute("data-duo-on");
      railWatch.disconnect();
      finder.disconnect();
      window.clearInterval(railTimer);
      window.removeEventListener("resize", placeRail);
      window.removeEventListener("orientationchange", placeRail);
      root.removeAttribute("data-duo-strip");
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      root.removeAttribute(LOCK_ATTR);
      observer.disconnect();
      if (frame !== 0) window.cancelAnimationFrame(frame);
      if (railFrame !== 0) window.cancelAnimationFrame(railFrame);
      root.removeAttribute(VIEW_ATTR);
      style.remove();
      for (const button of document.querySelectorAll(`[${LABEL_ATTR}]`)) {
        button.removeAttribute(LABEL_ATTR);
        button.removeAttribute(BADGE_ATTR);
      }
    },
    { once: true },
  );
}
