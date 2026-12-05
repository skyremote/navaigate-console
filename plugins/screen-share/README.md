# Screen Share

Part of [NavAIgate Console](https://github.com/skyremote/navaigate-console) by [NavAIgate](https://navaigate.dev). Install, set-up and licence details are in the repository's main README.

Before you share your screen, record a video or demo a chat on a call, turn on screen-share mode. Person names, email addresses, phone numbers, money amounts, IBANs, VAT, tax and register numbers (HRA/HRB, vendor, PO, policy, BIC, sort code), API keys, tokens and passwords, card numbers, IP addresses and private host names, postal addresses and percentages shown anywhere in bb turn into grey bars: chats, tables, thread titles, tabs and panels. Company names stay readable unless you ask for them to be hidden too.

- **Turn it on:** type `/screenshare` as a message (it never reaches the agent), press Cmd+Alt+S, use the + menu row "Screen-share mode", or run `bb screen-share on`.
- **Turn it off:** the **Turn off** button on the strip above the chat box, `/screenshare off`, or `bb screen-share off`.
- **Every screen at once:** the switch lives on the bb server, so your laptop and your phone (through bb connect) mask together.
- **People you email:** it can learn the names of everyone you have written to or replied to from Apple Mail on this Mac and hide them too. Newsletters and notifications never qualify, because you never write back to them. The list refreshes daily; the panel shows it and has a Refresh now button.

The text underneath never changes: the agent still reads the real data and copy and paste still gives the real text. The chat box and other editors are never masked, so you can keep typing. It errs on the side of hiding too much, for example any two capitalised words that look like a name.

## Install and set up

- Needs bb 0.46 or later and a browser with the CSS Custom Highlight API (current Chrome, Edge and Safari 17.2 or later). Older browsers show a warning on the strip.
- Install from the Console release or from this folder with `bb plugin install .`. It works straight away with the built-in detectors; the lists of people and companies start empty.
- To learn names from Apple Mail, Mail must be set up on the Mac running bb, and bb needs permission to read `~/Library/Mail` (System Settings > Privacy & Security > Full Disk Access). Mail's local index is opened read-only with the system `sqlite3`; nothing leaves the machine and the names are kept only in the plugin's own storage. Without access, the panel shows why the last refresh failed and everything else keeps working.

## Settings

Set these in the panel or with `bb plugin config screen-share`:

- `knownNames`: people to always hide, one per line (empty by default).
- `companies`: company names that are never treated as people (empty by default).
- `maskCompanies` (default `false`): hide company names too.
- `aggressiveNames` (default `true`): hide any capitalised word pair that looks like a name.
- `hideMailContacts` (default `false`): hide everyone you email, learned from Apple Mail. Off until you switch it on. While it is off, Mail is never read: not on a schedule, not by Refresh now (greyed out), and not by `bb screen-share learn`.
- `myAddresses` (empty by default): your own addresses, so Mail can tell what you sent. Left empty, the address that receives the most mail is taken as yours.
- `myName` (empty by default): your own name as Mail shows it, so you are not on the learned list.
- `maskPercentages` (default `true`): hide percentages such as equity splits, commission and margins.

Example: `bb plugin config screen-share set knownNames "Maya Lopez, Sam Carter"`

## CLI

`bb screen-share on|off|status`, `bb screen-share learn` (re-read Mail now) and `bb screen-share people` (list the learned names).

Switch the whole mod off with `bb plugin disable screen-share`.

## Develop

`detect.ts` and `names.ts` are the pure detectors, `mailnames.ts` reads Apple Mail, `masker.ts` paints with the CSS Custom Highlight API (no DOM changes), `server.ts` holds the shared switch, the `/screenshare` hook and the CLI, and `app.tsx` the overlay, strip, + menu row and palette command. `npm ci`, `npm run check`, `npm test`, `bb plugin build`.
