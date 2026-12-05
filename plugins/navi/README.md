# Navi for bb

Navi call notes and meeting controls inside bb.

## What it adds

- **Rail panel "Navi"**: every recorded call, newest first, searchable by title, people, and topics. The badge shows LIVE while Navi records and a count of meetings not yet filed. Open a meeting to read its notes and transcript, or use an action to start a thread about it.
- **Navi waveform icon in the thread header** opens a floating recorder and transcript picker. Use Start recording or Stop recording to control the Navi recorder on the Mac running bb. Click + beside a saved meeting or Attach live transcript during a recording to add its transcript to the current draft.
- **Upcoming meetings**: the dropdown lists today's calendar meetings under "Coming up", read by the Navi app from the Mac's Calendar (Navi asks for permission once; "Connect calendar" in the dropdown starts that). From one minute before a meeting with other attendees starts, bb offers "Start recording" above the message box, and the recording takes the meeting's name. "Not this one" hides the offer for that meeting. Nothing is offered while Navi records, for all-day events, or for invites you declined. An older Navi app shows "Update the Navi app" here and keeps recording as before.
- **Separate speakers**: Navi labels a line "You" (your microphone) or "Them" (the computer's call sound); it does not recognise voices. If the Navi app is set to keep call audio for a few days, a meeting's page offers "Separate speakers". After you confirm, the plugin sends that one call's audio to ElevenLabs (the other side only, when the call ran on this computer), shows the voices it found with a sample of what each said, and saves the names you type. Nothing is sent before you confirm, the answer is kept so a call is never paid for twice, and "Discard" throws it away. It needs an ElevenLabs API key in the plugin settings (stored as a secret, never shown again) and a Navi app with "Keep call audio" switched on.
- **Act on it, here or in a chat**: on a finished meeting's page, "Run here" answers an action (follow-up email, decisions and risks, tracker rows, and so on) on the page itself. The plugin runs Claude Code with no window (`claude -p`) on the model and effort in the settings (Sonnet at high effort unless changed), gives it that one meeting and the request, and nothing else: no tools, no settings, no hooks, no MCP servers, no saved session. The answer is a preview with Copy, Run again, Open in a chat and Discard; nothing is written or sent. "Open in a chat" works as before: a new thread with the meeting attached. It uses your Claude Code sign-in; set "Claude Code profile folder" if you keep a separate profile for background work.
- **Message box**: a banner while Navi records (Catch me up, Attach call), "Attach Navi meeting" and "Attach live Navi call" in the + menu, and a "Navi meetings" group in the @ menu.
- **Agent tools**: `navi_search`, `navi_get`, `navi_live`, `navi_folder_context`, plus `bb navi list|show|live|status`.
- **Shared folders (Navi Conversations library)**: filter the rail by a Navi folder; in a meeting, add or remove folders, create one, or ask for suggestions. "Ask this folder" starts a thread in the Navi project whose `navi_folder_context` tool reads only that folder and cites note id and time. Click a transcript speaker to name that line (empty resets); paste a named WebVTT to preview matches, then apply. All of this goes through the native Navi app (`<binary> --library <db> <operation>`, JSON on stdin, one JSON value out). It stays off, with a clear note in the rail, until "Navi library app" is set in the settings; reading meetings works either way.
- **Skills**: `skills/navi-meetings` tells agents the rules (speakers, preview first, never name the tool) and which steps handle each action. `companion-skills/navi-live` and `companion-skills/navi-intake` hold the two read-only Python helpers.

An attached meeting reaches the agent as the header, Navi's notes, the user's typed notes, and the deduplicated transcript (up to 80,000 characters; agents page the rest with `navi_get`). The live call uses the plugin's own `companion-skills/navi-live/navi_live.py`, so its decision scan and echo rules match the companion skill.

## Install Navi first

This plugin reads and controls the **Navi** desktop app. Navi is free and open source (GPL-3.0),
made by GoodLadTom: <https://github.com/GoodLadTom/navi>.

1. Install Navi from its [latest release](https://github.com/GoodLadTom/navi/releases/latest)
   (Windows installer), or on a Mac build it with the one script its README describes.
2. Open Navi once and let it take notes on a call, so its database exists. The plugin looks for it at
   `~/Library/Application Support/com.goodlad.navi/navi.db` on a Mac and
   `%APPDATA%\com.goodlad.navi\navi.db` on Windows. If yours is elsewhere, set "Navi database".

What works with which Navi build:

| Feature | Needs |
| --- | --- |
| Rail panel, reading notes and transcripts, attaching meetings, agent tools, `bb navi`, "Run here", the Python helpers | Any Navi with call notes (the public release reads fine) |
| Start and stop recording from bb, "Coming up" meetings | A Mac Navi build with bb recorder controls. Without it the dropdown says what is missing and recording stays in Navi itself |
| Shared folders, speaker naming, WebVTT matching, "Ask this folder" | A Navi build with the `--library` command, and its path in "Navi library app". Off until you set it |
| Separate speakers | An ElevenLabs API key, and a Navi build that keeps call audio |

## Install

The plugin ships in the **NavAIgate Console** (<https://github.com/skyremote/navaigate-console>). The console's installer adds it with the other console plugins. The Navi app itself is a separate install (see above).

bb builds it on install. It needs bb 0.49 or later. `bb plugin outdated` shows a newer release and `bb plugin update navi` applies it.

## Windows

- Reading meetings, the rail, attaching transcripts, the agent tools and "Run here" work on Windows. The database is read with Node's built-in SQLite, so bb must run on Node 22.13 or later.
- The Navi database defaults to `%APPDATA%\com.goodlad.navi\navi.db`, or `%APPDATA%\com.navaigate.navi\navi.db` for an older install.
- Start and stop recording from bb, "Coming up" meetings and shared folders need the Mac Navi app. On Windows, record in Navi itself.
- The Python helpers (`navi-live`, `navi-intake`) need Python on PATH as `python`.
- "Run here" needs Claude Code's native `claude.exe`. If it is not found, set the Claude Code binary in the plugin settings to its full path.
- Not yet tested on a Windows machine. Report anything that breaks.

## Setup after install

`bb plugin config navi` lists every setting. Only the first one is needed before you file meetings.

| Setting | Default | What to set |
| --- | --- | --- |
| Project for new Navi threads (`project`) | none | The bb project that filing threads and "Ask this folder" threads open in. Until it is set, filing or asking shows a clear error and nothing runs. |
| Filed meeting notes folder (`notesDir`) | `~/Documents/Navi Filed Notes` | Where `navi-intake` files copies of your notes. |
| Navi database (`naviDb`) | Navi's standard data folder | Only if your Navi keeps its database somewhere else. |
| Navi library app (`libraryBinary`) | blank (folders off) | The full path to a Navi build with the `--library` command, for example `/Applications/Navi.app/Contents/MacOS/navi`. An older Navi is never run while this is blank. |
| ElevenLabs API key (`elevenLabsKey`) | blank | Only for "Separate speakers". Stored as a secret. |
| Claude Code program / profile folder | `claude` / blank | For "Run here", if `claude` is not on the PATH or you keep a separate profile. |
| Model and effort for Run here | `sonnet` / `high` | Any model and effort Claude Code accepts. |
| Days the Navi app keeps call audio (`audioKeptDays`) | `7` | The same number as in Navi, so the delete date is right. |
| Start a filing thread when a call ends (`autoFile`) | off | Turn on with `bb plugin config navi set autoFile true`. Each one is an agent run. |

For intake, run `navi-intake` with `--me "<your name as on calendar invites>"` so you are not counted as an attendee. Optional: `--initiatives FILE` for initiative tags and `--teams-dir DIR` for saved Teams transcripts.

## Data

- Navi database: `~/Library/Application Support/com.goodlad.navi/navi.db`, read with `/usr/bin/sqlite3 -readonly`. The Python helpers open it read-only too (`--db` overrides the path).
- Filed copies: front matter (attendees, topics, calendar event) in the filed notes folder. A meeting's `Filed copy` line gives the real path of that file.

## Develop

```sh
npx tsc -p . && node --test lib/*.test.mjs && bb plugin build . && bb plugin reload navi
```

The tests need Node 24 or later. They use a stand-in for the Navi app on a private socket in a temp folder, so they never touch the real recorder or a real calendar.
