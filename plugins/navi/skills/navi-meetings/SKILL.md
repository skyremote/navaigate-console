---
name: navi-meetings
description: Work with the user's Navi meeting notes inside bb. Use when a message carries an attached Navi meeting or live call, when the user asks about a call, a person they met with, or what was decided, or when they ask to act on a meeting (follow-up email, decisions, tracker rows, brief, wins, compare calls).
---

# Navi meetings in bb

Navi records the user's calls on this machine. The Navi plugin reads them for you. It never writes to Navi.

## What you have

| Tool | Use |
| --- | --- |
| `navi_search` | Find meetings by words in title, attendees, topics, or summary. Returns ids. |
| `navi_get` | Read one meeting. `part`: `summary`, `transcript` (60,000-character windows, page with `offsetChars`), or `full`. Use id `live` for the call recording now. |
| `navi_live` | The call recording now: decision scan, typed notes, transcript so far. `lastMin` for the recent part, `since` (mm:ss) for only new lines. |
| `navi_folder_context` | Only in a thread started with "Ask this folder". Passages from that folder's meetings, each tagged `[note <id> · mm:ss]`. Cite answers as (note <id>, mm:ss). |

From a shell, `bb navi list|show|live|status` does the same.

An attached meeting arrives as context starting with `# Meeting:`. It already holds the notes and the transcript. Do not fetch it again unless the context says the transcript was truncated.

## Rules

- **Speakers.** "You" is the user. "Them" is everyone else on the call. Navi does not separate other speakers, so never guess who said a "Them" line. A line that carries a name was named by the user (or matched from a transcript the user confirmed); trust it. Attendees come from the calendar match. If attribution matters, say what you would need (the Teams transcript for that meeting).
- **Preview first.** Emails, log entries, tracker rows, brief items, and wins entries are previews. Nothing goes to a tracker, Slack, email, a shared doc, or a shared file until the user says yes.
- **Never name the tool** in anything the user shares. Cite "meeting notes, <title>, <date>".
- **Names.** Use the confirmed spellings in the workspace `CLAUDE.md` if it has a names list. Leave verbatim transcript text as it is.
- **Filed copy.** A filed meeting has a copy in the filed notes folder (default `~/Documents/Navi Filed Notes`) with attendees and topics. "Not filed yet" means `navi-intake` has not run for it. Offer to run it; do not file it silently.

## Actions and how to do each

| the user asks | Do |
| --- | --- |
| Follow-up email | Draft it to the attendees. Preview only |
| Log decisions and risks | List them as a preview of entries for the user's decisions and risks log. Write nothing until the user says yes |
| Tracker rows | Match actions and decisions to existing rows in the user's tracker. Show the rows you would add or change; write nothing |
| Add to brief | Pull wins, decisions, escalations, resources, and roadblocks for the user's next brief. Preview only |
| Log wins | Propose short entries for the user's wins log. Add only on yes |
| Compare with last call | `navi_search` for the previous meeting with the same people or topic, then what changed, what is still open, what slipped |
| Prep from past calls | `navi_search` for earlier meetings with the people or topic, then what was decided last time and what is still open |
| Catch me up (live) | `navi_live`, then covered so far, decisions, open questions, actions with owners. Short enough to read mid-call |
