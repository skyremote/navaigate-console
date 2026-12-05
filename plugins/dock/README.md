# Dock

A bb plugin for working in several chats at once. Dock any chat and see all of
them side by side on one page, each one live with its own composer.

Needs bb 0.48 or later (plugin SDK 0.6.104 or later). There is nothing to sign
in to and nothing to set up: install it and the Dock page appears in the
sidebar.

## What it does

- **A Dock page in the sidebar.** Every docked chat is a live pane you can read
  and type into.
- **Dock / Undock in every thread menu**, and "Dock N chats" or "Undock N
  chats" when several chats are selected.
- **A grid that fits.** By default the column count follows the window size and
  the number of chats (2 side by side, 4 as a 2x2, 9 as a 3x3). On a wide
  screen the Columns control on the page fixes it at 1 to 6 columns instead;
  that choice is kept per browser. On a phone the panes stack.
- **Per pane:** drag the title bar to reorder, maximise, open the chat full
  size, or undock.
- **Filling the Dock:** search for a chat to add, "Dock pinned" to add your
  pinned chats in one click, or drag a chat from the sidebar onto the page.
- **A `bb dock` command** so agents can dock the threads they start.
- **A `dock` skill** that tells agents when and how to use that command. bb
  loads it into agent threads automatically.

The Dock holds at most 24 chats. A chat that was archived or deleted stays as a
"Chat not found" pane until you undock it.

## Settings

None. The docked list is stored in this plugin's own storage on your bb server,
so every device that uses the same bb sees the same Dock. Nothing leaves the
machine. The column choice is stored in the browser.

## Commands

```
bb dock list [--json]          # docked thread ids, in grid order
bb dock add <thread-id>...     # dock one or more threads
bb dock remove <thread-id>...  # undock one or more threads
bb dock clear                  # undock everything
```

Thread ids can be separate arguments or one comma-separated list. Get the
current thread id from `bb status`, or others from `bb thread list`.

## Install from source

```
npm install
bb plugin build
bb plugin install .
```

## Develop

```
npm run check   # typecheck
npm test        # server and command tests
npm run build   # bb plugin build
```

`server.ts` holds the docked list and the `bb dock` command, `app.tsx` the
page and thread menu items, and `sidebar-drag.ts` the drag from the sidebar.
The drag works by watching bb's own sidebar rows (`data-sidebar-thread-id`), so
a later bb release that changes the sidebar may need a small update here.

## Licence

See `LICENSE` and `THIRD_PARTY_NOTICES.md`.
