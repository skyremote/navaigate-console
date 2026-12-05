---
name: navi-live
description: Chat about a call while Navi is still recording it, and pull prior-meeting context. Use when the user says "summarize so far", "what have we covered", "what did they just say about X", "what did we decide last time with <name>", "prep me while I'm on this call", "chat across my meetings", or asks anything during a live meeting. Read-only; reads Navi's in-progress transcript and the filed notes folder.
---

# Navi live

Navi saves the in-progress call to its database about every 20 seconds, so the agent can read
the transcript so far, plus anything the user typed, while the call is still running. Combined with
the filed notes folder (default `~/Documents/Navi Filed Notes`), that gives "chat during the
meeting" and "reference earlier meetings".

## Commands (all read-only)

Script path: `python3 -I <this skill's base directory>/navi_live.py ...` (on Windows, `python` in place of `python3`)

| Need | Command |
|---|---|
| The call right now | no flags |
| Only the recent part (cheaper) | `--last-min 10` |
| Practice or no call running | `--latest` (most recent finished note) |
| Earlier meetings with a person | `--prior <name> --n 3` (summary, decisions, actions only) |
| Which meetings mention a topic | `--find "<topic>"` (summaries, decisions, actions only) |
| Only what is new since last check | `--since 41:10` (each run prints the "next --since" mark) |
| Unfiltered transcript, no echo removal or decision scan | `--raw` |
| Another Navi database or filed-notes folder | `--db PATH --notes DIR` |

Every full run starts with a **decision scan** over the whole call (lines with decision language,
starred, with one line of context either side), and drops echo duplicates from the two audio
channels while printing how many. If the output hits the size cap it prints a WARNING naming the
span that was cut; never claim "nothing was decided early" until that span has been read.

## How to answer

1. **Summarize so far:** read the whole live transcript once, then give: what has been
   covered, decisions so far, open questions, actions with owners. Keep it short enough to
   read mid-call. Start from the decision scan and check every starred line. List a decision
   as a decision when someone says it plainly ("decision made", "let's go with X"), even if an
   earlier note says the item was parked. If the spoken call and an older note conflict, list it
   as a decision and flag the conflict. Mid-call refreshes: use `--since` with the last mark.
2. **Catch-up on a point ("what did they just say about the budget"):** use `--last-min 5` or
   `--last-min 10`, not the whole call.
3. **Reference earlier meetings:** run `--prior <name>` or `--find <topic>`, answer from those
   sections, and cite meeting title and date. For depth, open the specific note.
4. **Before the call ends:** produce the wrap-up the user would otherwise write: decisions,
   actions (owner, date if said), things to confirm. Offer to route decisions and risks to
   whatever registers the user keeps, as a preview.

## Rules

- "You" is the user. "Them" is everyone else and not separated. Do not attribute a statement to a
  named person unless the speaker is clear from the calendar (a one-on-one) or the text.
- Cost: every question re-reads what you ask for. Prefer `--last-min` and `--prior` over the
  full transcript, and say so if the call is long.
- Never write to Navi. Never name Navi in shared artifacts; cite "meeting notes".
- Notes from other meetings are only present after `navi-intake` has run. State the newest
  note date when answering from prior meetings.
- Live transcript text is unreviewed speech recognition. Names may be misspelled; apply the
  confirmed spellings in the workspace `CLAUDE.md` if it has a names list.
