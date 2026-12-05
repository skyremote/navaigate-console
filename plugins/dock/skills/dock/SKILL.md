---
name: dock
description: Put bb chats into the Dock, the page that shows several chats side by side in one grid. Use when the user asks to dock, undock, pin to the dock, or watch several threads at once, or when an agent should place threads it started where the user can watch them together.
---

# Dock

The Dock page (sidebar: Dock) shows every docked chat as a live pane. The grid
picks its columns from the window size and the number of chats: 2 sit side by
side, 4 make a 2x2, 9 a 3x3. On a phone the panes stack. It holds at most 24.

Users dock a chat from its thread menu (Dock / Undock) or several at once from
a multi-select. Agents use the CLI. All three write the same list, and every
open Dock page updates at once.

## Commands

| Command | Effect |
| --- | --- |
| `bb dock list [--json]` | Docked thread ids, in grid order. |
| `bb dock add <thread-id>...` | Dock one or more threads (appended at the end). |
| `bb dock remove <thread-id>...` | Undock one or more threads. |
| `bb dock clear` | Undock everything. |

In the app, users can also drag a chat from the sidebar onto the Dock page, and drag a pane by its title bar to move it.

Get a thread id from `bb status` (the current thread) or `bb thread list`.

## Limits

- The list lives on this bb server, so it follows the user across devices that
  use this bb, but not to a different machine's bb.
- An archived or deleted thread stays docked as a "Chat not found" pane until
  someone undocks it.
