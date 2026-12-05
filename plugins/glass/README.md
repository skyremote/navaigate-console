# Glass

An optional theme for bb with two colours, Glass and Glass Purple. The sidebar, the top bar and the side panels are glass panes on a soft colour backdrop, and each page sits on a floating card. bb follows the system's light or dark setting.

Installing it never changes your theme. It only adds two choices.

- **Switch on:** in bb, open Settings > Appearance > Palette and pick Glass or Glass Purple. From a terminal: `bb theme set plugin:glass:glass` or `bb theme set plugin:glass:glass-purple`.
- **Switch back:** pick your old palette in the same place, or for the Console look run `bb theme set plugin:navaigate-skin:navaigate`.
- **Needs:** bb 0.50 or later. The NavAIgate Console installer skips it on older bb.
- **Install by hand:** `bb plugin install ./plugins/glass --yes` from a clone of this repository.

## What you get

- A soft colour backdrop behind the whole window.
- The sidebar, the top bar and the right-hand panel as glass panes on that backdrop.
- Each page on a floating card, with a gap on the left, top and right.
- A wider chat column, up to 1280px.
- Menus, the model picker and the command palette as frosted glass.
- Glass Purple adds a purple and ember wash to the same glass.

Body text and muted text clear 4.5:1 contrast on every surface, over the lightest and the darkest part of the backdrop. On a phone the sidebar sits under the page, so the page is solid and flush there.

## What a theme cannot do

A theme paints inside the bb window. It cannot make the window itself see-through, so your desktop does not show through the bb app. The backdrop you see is painted by the theme.

The theme is ready for a see-through window. If the page carries `data-glass-native` on `<html>`, the painted backdrop turns off and every surface becomes glass over whatever is behind the window. The official bb app does not set that marker on a Mac.

## Speed

In our test on one Apple silicon Mac, Glass scrolled about as smoothly as Paper and Slate (13 to 15 ms a frame against 16 ms), and resizing was slightly slower (19 to 21 ms against 17.5 ms). The theme uses no blur filter on anything that scrolls and no `background-attachment: fixed`.

## Changing it

Edit `themes/src/glass.css` (the look) or `themes/src/purple.css` (the purple wash), never the generated files in `themes/`. Then run `python3 scripts/build-themes.py` and `bb plugin reload glass`. A new colour is one small file in `themes/src/`, plus one entry in `package.json` and one in the build script.

## Credits

Type is Inter, Inter Tight for titles and IBM Plex Mono, loaded from Google Fonts. Inter and Inter Tight by Rasmus Andersson and IBM Plex Mono by IBM are under the SIL Open Font License. Code colours use the Vitesse themes by Anthony Fu (MIT), which bb ships.
