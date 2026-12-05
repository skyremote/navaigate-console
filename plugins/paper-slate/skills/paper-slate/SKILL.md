---
name: paper-slate
description: Paper and Slate theme for bb (warm paper in light mode, slate in dark mode). Use when the user asks about this bb colour scheme, switching it on or off, or changing its colours.
---

# Paper and Slate

- Switch on: Settings > Appearance > Palette > Paper and Slate, or `bb theme set plugin:paper-slate:paper-slate`.
- Switch back: pick the previous palette there, or `bb theme set plugin:navaigate-skin:navaigate` for the Console look.
- Installing or updating the plugin never changes the active theme.
- bb picks light or dark from the system setting.
- All colours are tokens in `themes/paper-slate.css`. After an edit run `bb plugin reload paper-slate`.
- Every text ink must clear 4.5:1 on ground, sidebar, card, hover and selected rows. Recalculate before changing an ink.
- Menus are styled for a mouse only. Touch menus are left to bb.
- Needs bb 0.50 or later.
