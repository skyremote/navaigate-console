---
name: duo-layout
description: The Duo Layout add-on for bb on a phone. Use when the user mentions the iPhone or iPhone Duo layout, the top-left button's three views (Chats, Menu, Hidden), the lock button, chat rows moving under a finger, New thread or chats in the Menu, or the widget portal ("bb duo-layout now").
---

# Duo Layout

The add-on changes bb's left side on touch screens only: an iPhone, an iPhone
Duo (folded or unfolded) or a tablet. A Mac with a mouse or trackpad sees no
change.

- **Right rail.** A glass rail down the right edge holds Chats, New thread, bb's
  own pages (copies of its icons), the Menu, the lock and a phone button. Every
  button takes one tap. On a screen that keeps a strip on the right for its
  clock and battery (the iPhone Duo unfolded sideways) the rail sits inside that
  strip, under the clock. While the rail shows, bb's own icon column on the left
  is hidden and the chats take its room.
- **Phone layout switch.** The layout switches on by itself on a touch screen.
  The phone button at the foot of the rail switches it off for that device, and
  a small phone button at the bottom right brings it back. The choice is kept in
  the browser under `duo-layout:mode` (`off`, `on` to force it on a Mac, or
  absent for automatic).
- **Helper Desk mascot.** Helper Desk's right-hand mascot is hidden while the
  phone layout is on.
- **Three views.** On a touch screen the top-left button steps through Chats,
  Menu and Hidden (nothing on the left). The Menu starts with a New thread row,
  then the first eight chats of the chat list and an All chats row, then every
  icon with its title.
- **Lock.** The lock sits at the foot of the right rail. Locked (the default): chat rows, headings and icon rows do not lift or
  drag under a finger. Unlocked (it glows): rows drag as on the Mac, so a chat
  can be dropped on the chat box to reference it. The choice is kept per device.
  In the wide layout the lock also switches off the icons' long-press menu.
- **Needs the icon column.** With bb's Top list navigation the top-left button
  stays bb's own and only the lock applies.
- **No resize strip.** The strip that resizes the chat list is gone on touch.
- **Widget portal (off by default).** With the `widgetPortal` setting on, a web
  server of its own on `127.0.0.1:38990` answers one request, `GET /now` with
  `Authorization: Bearer <phone token>`, and returns the counts a phone widget
  shows. It never routes to bb's own port. The phone token is
  `~/.navaigate/health-ingest.token`; never print it.

## Commands

- `bb duo-layout now` prints what the widget feed says. Add `--json` for the raw feed.
- `bb plugin disable duo-layout` switches the whole add-on off. `bb plugin enable duo-layout` switches it on again.
- `bb plugin config duo-layout set widgetPortal true` starts the widget portal. `publicUrl` sets the bb address used in widget links, and `hostLabel` names this Mac on the widget. Reload the plugin after a change.

## Working on it

`duo-core.ts`, `feed.ts` and `portal.ts` hold the rules and are covered by
`npm test`. `duo-layout.ts` is the content script; it targets bb's own
`data-testid` and `data-sidebar` attributes, so check it against a new bb
release with a touch-emulated browser at 393, 466, 669 and 951 points wide,
and at 951 wide with a right safe-area inset of about 84 points for the strip. Run
`bb plugin build` and `bb plugin reload duo-layout` after an edit.

Security rule: the portal is the only door for a phone. Do not add a `bb.http`
route to this plugin, and never point a public address at bb's own port,
because bb trusts every loopback request.
