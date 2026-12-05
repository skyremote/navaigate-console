---
name: glass
description: Glass theme for bb (glass panes over a soft colour backdrop, in light and dark, with a Glass Purple colour). Use when the user asks about the glass theme or a see-through look in bb, switching it on or off, or changing how it looks.
---

# Glass

- Switch on: Settings > Appearance > Palette > Glass or Glass Purple, or `bb theme set plugin:glass:glass` or `bb theme set plugin:glass:glass-purple`.
- Switch back: pick the previous palette there, or `bb theme set plugin:navaigate-skin:navaigate` for the Console look.
- Installing or updating the plugin never changes the active theme.
- bb picks light or dark from the system setting.
- Edit `themes/src/glass.css` (the look) or `themes/src/purple.css` (the purple wash), never the generated files in `themes/`. Then run `python3 scripts/build-themes.py` and `bb plugin reload glass`.
- In the normal bb app the backdrop is painted (`--glass-wall`). A theme cannot make the bb window itself see-through: the app decides that when it creates the window.
- If bb runs in a see-through window, the page carries `data-glass-native` on `<html>` and the theme turns the painted backdrop off. Then everything outside the page card follows the system's light or dark mode, and the page card keeps bb's mode. Never fix readability with a veil over the whole window.
- Speed rules are in the CSS header: no blur filter on anything that scrolls, no `background-attachment: fixed`.
- Body text and muted text must clear 4.5:1 on every surface. Recalculate before changing an ink.
- Needs bb 0.50 or later.
