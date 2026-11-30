# Duo Layout: overview

- `app.tsx` registers one content script and nothing else.
- `duo-layout.ts` is that script. It decides whether the phone layout is on (a
  touch screen by itself, or the switch kept in `localStorage`), and only then
  adds its rules. It owns one `<style>` node, attributes on `<html>`
  (`data-duo-on`, `data-duo-view`, `data-duo-lock`, `data-duo-strip`), two
  attributes on each rail button, and its own elements: the right rail (with the
  lock and the phone button in it), the switch-on button, New thread and the
  Menu's chats. It adds listeners in the capture phase (click, dragstart,
  pointerdown), resize and visibility listeners, three observers and one timer.
  All of it is removed when the script is aborted. Without bb's icon column it
  leaves the top-left button alone.
- `duo-core.ts` holds the pure rules: the three-view loop, the lock default and
  the label clean-up.
- `portal.ts` is the widget portal: its own web server on a loopback port that
  answers `GET /now` and nothing else. `server.ts` starts it as a background
  service and adds the `bb duo-layout now` command. `feed.ts` builds the feed
  from bb's chat list. The plugin registers no `bb.http` route.
- `widget-check.ts` turns the widget's setup facts into a checklist (`bb duo-layout widget`).
- `token.ts` reads the phone token file and makes it on request (`bb duo-layout token`).
  `WIDGET.md` is the setup guide for the phone widget.
- `tests/` runs with `node --test` and needs no bb.

bb keeps "open" and "closed" for the left side. This add-on adds only the Menu
view in between, and on touch screens hides the icon column when bb reports the
left side closed.
