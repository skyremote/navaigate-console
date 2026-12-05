---
name: finder-links
description: How the Finder Links bb mod turns file and folder paths in chat replies into clickable links. Use when the user asks why a path or file link in bb does or does not open, or how to make agents' paths clickable.
---

# Finder Links

Any path an agent writes in inline code (`/Users/me/Projects/report.pdf`, `~/Documents/...`,
or a relative name such as `Source/deck.pptx`) becomes clickable once the mod has
checked that it really exists. A dotted underline marks it.

- Click a path: Finder opens on the Mac running bb with the file selected (a folder opens as a window).
- bb's own file links (including ones bb points at the wrong folder) also open Finder on a click.
  Option-click one to open bb's preview instead.
- Finder always opens on the Mac running bb, including when bb is viewed remotely in a browser.

Relative names resolve against folders named earlier in the chat (newest first), then the
thread's working folder, then the thread's own storage. A shortened name (`..._core.png`)
matches the one real file that ends that way. The optional setting "Mirror folders"
(`folder = other folder` per line) makes a path missing on one side try the other.

For agents: write paths in backticks, absolute where possible, and name the folder before
listing bare file names, so they resolve.
