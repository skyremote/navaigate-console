---
name: navi-intake
description: Copy Navi call notes into the filed notes folder with searchable front matter (meeting type, attendees, initiatives). Use when the user says "run intake", "pull in my meetings", "sync Navi", "file my meeting notes", at the start of any task that needs recent meeting content, or after a day of calls. Read-only against Navi; never overwrites a filed note.
---

# Navi intake

Navi (local call-notes app) saves each call as Markdown in `~/Documents/Navi Notes/` and in a
SQLite database. It has no API. This skill copies new notes into the filed notes folder
(default `~/Documents/Navi Filed Notes`, set with `--out`) and adds front matter so they can be
searched and filtered by meeting type, attendee, and initiative.

Script path: `python3 -I <this skill's base directory>/navi_intake.py ...` (on Windows, `python` in place of `python3`)

Flags: `--out DIR` (filed folder), `--db PATH` (Navi database), `--me "<the user's name as it appears
on calendar invites>"` (left out of the attendee list, so pass it every run), `--initiatives FILE`
(optional JSON of `{label: regex}`), `--teams-dir DIR` (optional folder of saved Teams transcripts).

## Steps

1. **Get calendar facts (main session).** Search the calendar for the date range the new notes
   cover with whatever calendar tool the session has (an Outlook or Google Calendar search, for
   example: query `*`, oldest first, page through all results). Write a JSON file in the scratchpad: a list of events with `subject`, `start`, `end`
   (ISO with offset, e.g. `-08:00`), and `attendees` (display names). Keep only events with at
   least one other person. Do not put it in the filed folder.
2. **Dry run.** `python3 -I <this skill's base directory>/navi_intake.py --dry-run --me "<name>" --hints <file>` and read the table.
   Add `--since YYYY-MM-DD` to limit.
3. **Run it** without `--dry-run`. It skips anything already copied (matched by `navi_id`),
   so it is safe to re-run.
4. **Review flagged notes.** Open any note whose `needs_review` is not empty. Confirm
   attendees and type against the calendar and the note itself, then edit the front matter by
   hand. The script never rewrites a note it already wrote.
5. **Tag topics (main session, judgment step).** For each new note, read only its Summary and
   Key points and add `topics: [a, b, c]` to the front matter, 1 to 4 kebab-case tags, after
   the `initiatives` line. Reuse tags already in the filed notes first (`grep -h "^topics:"`
   over the folder); add a new one only when no existing one fits. Topics are themes, not
   people or meeting types. Do it for notes that lack `topics`; never retag existing ones.
6. **Route the substance** with whatever register or log the user keeps: decisions and risks, and
   initiative detail. Present these as previews first.

## Find a meeting by description

Use when the user points at a meeting in words ("the 2pm with Adam today", "my last call", "the
town hall prep from Friday") instead of a file. The user should never have to run intake or name a path first.

1. **Resolve the description** to a date, a rough time, a person, or a topic.
2. **Search the filed notes first:** front matter (`created`, `title`, `attendees`, `topics`)
   and `navi_live.py --find "<topic>"` or `--prior <name>`. Also check any Teams transcripts
   folder passed with `--teams-dir`.
3. **If it is not there, or the newest filed note is older than the meeting, check the source
   folder** `~/Documents/Navi Notes/` (read-only). Filenames are `YYYY-MM-DD HHMM title.md` and
   **HHMM is the end time**, not the start. Navi's own screen shows the start time, so a call shown
   as 12:53 for 1 h 10 min is filed as 1403.
4. **Answer from the source file right away** when it is the only copy. Then run intake for that
   date so the note is filed and tagged (steps 1 to 5 above, calendar for that date only,
   `--since YYYY-MM-DD`). Do not make the user wait for end of day.
5. **A call still in progress** goes to `navi-live`, not here.
6. **Pick the right depth.** Every note holds the full transcript under `## Transcript`. Answer
   from Summary, Key points, Decisions, and Actions by default. Read the transcript only for
   verbatim wording, attribution, or detail the summary lacks, and say when you did.
7. If two or more notes match, name the candidates (title, date, start time) and take the most
   likely one rather than asking, unless the choice changes the answer.
8. For a transcript-only copy, write the text under `## Transcript` to the scratchpad or a
   file the user names. Navi's Copy button on the Transcript tab copies the summary, so this is the
   workaround.

## What it writes

Front matter keys: `navi_id`, `title`, `type: note`, `source: navi`, `created` (start),
`ended`, `duration_min`, `meeting_type`, `attendees`, `attendee_count`, `initiatives`,
`calendar_event`, `calendar_match`, `calendar_alternatives`, `app`, `needs_review`, and
`teams_transcript` when a saved Teams transcript overlaps. The body is Navi's note unchanged
(summary, key points, decisions, actions, full transcript). Filename: `YYYY-MM-DD-<slug>.md`.
For a `one-on-one` with exactly one other person, a `> Who:` line under the title says who "Them"
is ("Likely" when the calendar match is not high). Never added for groups. Existing notes can be
updated with `--backfill-who` (idempotent).

## How types are decided

Calendar facts first, topic never. More than 10 attendees is `company-org`; exactly one other
person is `one-on-one`; then keywords in the calendar subject (`standup` for stand-up or demo day,
`team` for team meeting, sync, or retrospective); otherwise `working-session`. With no calendar
match it falls back to title keywords and flags the note. `calendar_match` is `high`, `medium`,
`ambiguous`, or `none`. Anything but `high` is flagged.

## Duplicates with Teams transcripts

One source per meeting. Navi's note is the default for the summary, decisions, and actions.
A Teams transcript is the better source for **who said what**, because it carries real speaker
names. When a transcript in `--teams-dir` overlaps a Navi note in time, intake adds
`teams_transcript: "<filename>"` to the Navi note's front matter so the two are linked, not
double-counted. Use the Teams file for attribution and quotes, and the Navi note for the summary.
Reports should cite one or the other for a given meeting, never both.

## Rules

- Never write to Navi's database or folder. Read only.
- Never name Navi in anything the user shares. Cite "meeting notes" with title and date.
- `possible-personal-content` is a keyword flag only. Keep flagged material out of shared artifacts.
- Navi labels speakers only "You" and "Them". Attendee names come from the calendar and are
  the likely attendees, not a verified speaker list. Say so when attributing a statement.
- Apply the confirmed name spellings in the workspace `CLAUDE.md` in summaries, never inside
  verbatim transcript text.
