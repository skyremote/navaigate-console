# Paper and Slate

An optional theme for bb. Light mode is warm paper, dark mode is slate with lifted cards. bb follows the system's light or dark setting.

Installing it never changes your theme. It only adds a choice.

- **Switch on:** in bb, open Settings > Appearance > Palette and pick Paper and Slate. From a terminal: `bb theme set plugin:paper-slate:paper-slate`.
- **Switch back:** pick your old palette in the same place, or for the Console look run `bb theme set plugin:navaigate-skin:navaigate`.
- **Needs:** bb 0.50 or later. The NavAIgate Console installer skips it on older bb.
- **Install by hand:** `bb plugin install ./plugins/paper-slate --yes` from a clone of this repository.

## Colours

| | Light | Dark |
|---|---|---|
| Ground | #f3f2ed | #1f2023 |
| Sidebar | #eceae3 | #1a1b1e |
| Card | #fbfaf6 | #2a2c32 and #33353c |
| Ink | #141413 | #f3f4f6 |
| Muted | #5a5850 | #b0b3bc |
| Live | #2c50c0 | #8b9ade |

Every text ink clears 4.5:1 contrast on ground, sidebar, card, hover and selected rows. Lime (#a2d542) marks "done" in dark mode, as text only.

Type is unchanged from the Console theme: Inter, Inter Tight for titles and IBM Plex Mono, loaded from Google Fonts. Menus on a mouse use a glass card that grows from its opener. If your Mac asks for reduced transparency or more contrast, menus get a solid card.

## Credits

Built on a full copy of the NavAIgate Console theme, so its fonts, terminal palette and small interactions carry over. Code colours use the Vitesse themes by Anthony Fu (MIT), which bb ships. Inter and Inter Tight by Rasmus Andersson and IBM Plex Mono by IBM are under the SIL Open Font License.
