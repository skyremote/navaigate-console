# Daily Brief (bb plugin)

One page in bb's left sidebar that answers "what needs me today?".

Part of the NavAIgate Console (https://github.com/skyremote/navaigate-console), published by
NavAIgate (https://navaigate.dev).

## What it does

Press **Run today's brief**. A hidden chat runs the `daily-brief` skill, which reads your
sources for everything since the last brief: whatever email, calendar, meeting-notes, chat,
community and task tools your agent has connected. The page shows live progress, then the
result. A source your agent cannot reach is shown as not connected, never filled in.

The page lays itself out by the room it has:

- **Wide (1280px and up):** three panes. The sources on the left, the brief in the middle, the
  reader on the right.
- **Medium:** the brief and the reader side by side; the sources become a row of chips.
- **Narrow (a phone, or the tab beside a chat):** one column; the reader takes the brief's place.

The brief has four views of one list:

- **List:** items grouped as Do first, Today and Can wait, side by side when there is room.
- **Board:** To do, Doing, Check, Done. Cards drag between columns and glide when they move.
- **Calls:** the calls in the brief's window. One opens in the reader with its notes and, when a
  meeting-notes reader is set up, the full transcript.
- **Week:** the calendar week's figures, a comparison with the weeks picked, a written summary
  on request, and what happened (calls, items raised, tasks closed, chats).

**Records open in the reader, inside bb,** where the plugin has a reader for them (see the
settings below): a call and its transcript, an email thread, a chat, a ClickUp task, the week's
calendar. Anything else opens at its source.

**Hand off** one item from its box (three suggested steps, Edit, Ask, Start), or tick several
and use the bar: **a chat each** or **one chat for all**. Each uses its first suggested step.
Agents stop at a draft: nothing is sent, posted or published without you.

**Cards move on their own, to Check only.** A handed-off item moves to Check when its agent
finishes. A scan (on opening the page, every five minutes, and after each brief) also moves an
item to Check when there is proof it is settled: the brief's own `evidence`, or a linked ClickUp
task that is now closed. The card says why. Each item is moved once: if you drag it back, it
stays. Nothing is ever moved to Done except by you.

**Done is logged, and can be followed through in ClickUp (off by default).** When an item
becomes Done (on this page, in the to-do panel, on the Board, or by `bb daily-brief done`), the
plugin logs the time. If you switch on **Close the ClickUp task when an item is done**, it also
closes the item's ClickUp task: at once if the brief names the task, else a hidden agent searches
your open tasks with `bb daily-brief clickup-find` and answers with exactly one command,
`close-task <item> <task>` when one task matches beyond doubt, or `no-task <item> "<why>"`. Only
that agent's own chat can answer for the item: the same command from any other chat is refused
and changes nothing. The command does the closing, so every close is the same change: the list's own done status plus a
comment saying it came from the Daily brief. A record in a CRM list (a deal, a contact) is never
closed: it keeps its stage and gets a dated note. Undo puts a task the plugin closed back to the
status it had. `bb daily-brief log` prints the dated log; the Week view lists it under "You
marked done". This is off by default because it is the one change the plugin makes outside bb.

**The week strip** in the top bar steps a week back or forward and opens any day that has a
brief. A past week no brief reaches can be filled in afterwards ("Fill this week").

**Beside a chat:** the **Brief** button in a chat's header opens the same brief as a tab in the
right-hand panel.

## Set it up

1. **Install NavAIgate Workspace** (plugin id `navaigate-skin`), from the same Console. It keeps
   the to-do list and the calendar. Each brief item becomes one to-do item there, so the page,
   the to-do panel and the Board show one state. Without it the brief still shows, but items
   cannot be handed off or moved, and the page says the to-do list could not be read.
2. **Connect your sources to your agent.** The brief runs in a Claude Code chat (or the provider
   you choose below) and reads whatever it can reach: mail, calendar, meeting-notes, chat,
   community and task connectors (MCP servers, CLIs or skills). Nothing else is required; every
   source is optional.
3. **Open bb's settings, Plugins, Daily Brief**, and fill in what you want. All are optional:

| Setting | Default | What it does |
|---|---|---|
| Your name | empty | Your name as transcripts, chats and task comments show it, so your own messages are told apart |
| Project for brief chats | first project in the sidebar | Where the run, Ask and hand-off chats start, and where to-do items are filed |
| Project when away | empty | A second project chats start in while NavAIgate Workspace says you are away from home |
| To-do and calendar plugin | `navaigate-skin` | The plugin that keeps the to-do list and the calendar |
| Community address | empty | A community you run (Skool, Circle, Discord), checked for posts waiting on you |
| Collector command | empty | A command that prints a JSON bundle of email, calendar and meetings for the brief to read first |
| ClickUp token, ClickUp workspace id | empty | Lets the page read your ClickUp tasks. Empty: `CLICKUP_API_TOKEN` and `CLICKUP_TEAM_ID`, then the `clickup` MCP server's `env` in `~/.claude.json` |
| Close the ClickUp task when an item is done | off | See "Done is logged" above |
| ClickUp lists that hold records | `Deals, Contacts, Prospects, Pipeline` | Lists whose tasks are noted, never closed |
| Chat transcripts folder | `~/.config/whatscribe` if it exists | Per-chat config files from a WhatsApp export tool (format below) |
| Chat folders never to read | empty | Folders whose chats are skipped, such as a slow network share |
| Meeting transcripts script | a `granola-transcripts` skill in `~/.claude/skills`, if present | A Granola script (format below) |
| Composio key for email threads | `COMPOSIO_API_KEY` | Opens Gmail threads inside bb through your Composio connection |
| Agent provider, models | `claude-code`; Sonnet 5.5 for the sweep and Ask, Opus 5.5 for hand-offs | Pinned: a refused model is an error, never a silent switch |
| Access for the hidden chats (the brief, Ask, the week summary) | Auto | The access the run chat, Ask, the week summary and the ClickUp finder chat start with. When you press Start on an item you asked about, that Ask chat becomes visible and carries on with the same access. Nobody watches these chats and they read other people's emails, messages and transcripts, so a message written to trick an agent lands in them. **Auto**: a safety check stops risky actions before they run. **Full**: any command runs with no check, so a tricked chat could do real harm on your Mac; choose it only if Auto keeps stopping steps the brief needs. The page says which one is in use |

Before the first brief, the page lists which of these readers are connected. `bb daily-brief
sources` prints the same from a chat.

### The reader formats

**Chat transcripts.** The folder holds one JSON file per chat:
`{ "id": "team-chat", "their_name": "Sam", "my_name": "Alex", "output_dir": "/path/to/chat" }`.
`output_dir/transcript.jsonl` holds one message per line:
`{ "at": "2026-11-24T10:00:00+01:00", "who": "Sam", "type": "text", "text": "hello" }`
(`type` may be `voice` or `media`, with a `label` for media). whatscribe writes this shape; any
tool that writes it works.

**Meeting transcripts.** A Python script run as `python3 <script> recent 80 --json` (a list of
`{ id, title, date }`) and `python3 <script> transcript <id> [--me <your name>] --json`
(`{ title, date, transcript }`, the transcript as `Name: text` lines). It keeps its own API key.

## How it is put together

| File | What it is |
|---|---|
| `server-daily-brief.ts` | The engine: the brief's shape, the check, the progress reports, the run, reading by day and by range, the proof scan and the Done log. No bb imports, so it is tested on its own |
| `server-sources.ts` | Read-only readers for the records behind a brief: ClickUp (its API), chat transcripts, meeting transcripts (a Granola script), email (one Gmail thread through Composio). Each is optional and set from the settings. No bb imports |
| `server.ts` | The wiring: the settings, RPC for the page, the `bb daily-brief` command for the skill, the bridge to the to-do list and the calendar |
| `src/use-brief.ts` | What the page and the tab share: the settings, the brief's live state, the run, the scan, hand-off of one or several items |
| `src/brief-page.tsx` | The surface: the three layouts, the four views, and the set-up note before the first brief |
| `src/reader.tsx` | The reader: an item, a source's list, a call, a record |
| `src/weeks.tsx` | The week strip and the Week view |
| `src/parts.tsx` | An item as a row and as a card, the hand-off box, the bar for several items, the run's progress |
| `src/logos.tsx`, `src/logos-data.ts` | A plain icon for each kind of source, the logos of the services the readers know (embedded), and the NavAIgate mark |
| `src/kit.tsx` | The card, meter, segmented control, lattice and the motion |
| `skills/daily-brief/SKILL.md` | The skill that does the sweep. bb gives it to every chat |
| `tests/` | `npm test` |

The skill and the page meet only at the `bb daily-brief` command, so the brief's shape and the
progress shape are each defined once, in `server-daily-brief.ts`. Besides the run commands it
has read-only ones the skill uses: `bb daily-brief sources`, `bb daily-brief whatsapp <since>`
and `bb daily-brief clickup [since]`.

Briefs are one file a day in `~/.navaigate/daily-brief/brief-data` (or `DAILY_BRIEF_DIR`). Keep
it on a local disk. A filled past week is `YYYY-MM-DD.week.json`, so it is never taken for the
latest brief. Never put a test file in that folder: the newest day file's items become real
to-do items.

## Work on it

```
npm ci
npm test
npx tsc --noEmit
bb plugin build .
bb plugin reload daily-brief
```

## Not built yet

- Community posts open at their source, not in the reader.
- Email threads open in the reader only through Gmail and Composio; other mail opens at its link.
- Ask conversations should survive leaving the page.
- A "Custom" button next to the three suggestions.
- A "Checked:" line under each Ask answer, from the chat's real tool calls.
- Ask should open the item's own source record before answering.
