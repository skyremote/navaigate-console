---
name: daily-brief
description: >-
  Build the user's daily brief - everything that needs them since the last brief, from whatever
  email, calendar, meeting notes, chat, community and task tools they have connected - as a short
  list of actions, each with three hand-off choices an agent could take. Saves the brief the
  Daily brief page in bb reads. Use when the user says "run my daily brief", "run today's brief",
  "daily brief", "what do I need to do today", "catch me up", "what did I miss", "I've been out,
  what needs me", or when the Daily brief page's "Run today's brief" button starts a chat. Also
  closes the day: "close the day", "end of day check", "what's still open". Read-only against
  every source. Never sends, posts, publishes, or changes a task.
---

# Daily brief

One page that answers "what needs me today?" for the user. It feeds the Daily brief page in bb
(left sidebar), where they tick items off, drag them across a board, and hand them to agents.

Plain words. No em dashes. No emojis. ISO dates. Write in the language and spelling the user
writes in.

Everything this skill tells the page goes through one command, `bb daily-brief`. It works from
any folder in a bb chat. `bb daily-brief help` lists it.

## What it writes

One brief a day, kept by the plugin. Write the brief as JSON to a scratch file (this chat's
`tmp/` folder, or `/tmp`), then hand it over with `bb daily-brief save <full path>`. Never
write into the plugin's own folder. The page turns each item into a to-do item on its own.

## Report progress at every step

The page shows the run live: a percentage and each step with what it read. It can only show
what this skill reports. When the brief is started from the page the chat is hidden and deleted
at the end, so these reports are the only thing the user sees while it runs. Never skip one.

Each report prints a line such as `running: 3 of 9 steps`. If it prints an error instead, fix
the command and report again before moving on.

| When | Command |
|---|---|
| Before anything else | `bb daily-brief start` |
| A step is finished | `bb daily-brief step <id> "<what was read>"`, for example `bb daily-brief step email "41 threads, 6 need you"` |
| A source failed or is not connected | `bb daily-brief fail <id> "<why>"`, for example `bb daily-brief fail community "needs sign-in"`, then carry on |
| The brief is saved (the very last action) | `bb daily-brief finish` |
| The run cannot produce a brief | `bb daily-brief abort "<reason in one sentence>"` |

Step ids, in order: `window` `email` `calendar` `meetings` `chat` `community` `tasks` `sort` `write`.
Report a source the moment it is read, not all at the end. Keep notes under eight words, counts
first. `sort` covers steps 3 and 4 below; `write` covers step 6.

## Step 1. Set the window and see what is connected

Run `bb daily-brief start` first. Then run `bb daily-brief sources`: it prints the user's name
as their messages show it, the address of a community they run (if any), a collector command
(if any), and which of the plugin's own readers are set up (chat transcripts, ClickUp, meeting
transcripts, email threads). When the window is set,
`bb daily-brief step window "since <day and time>"`.

1. Today is the date the user names, else the current date on this machine. Get the time from
   `date`, not from memory (`date +%Y-%m-%dT%H:%M:%S%z`, then put a colon in the offset). The
   plugin stamps the brief's own `generatedAt` when it is saved; yours only needs to be a valid
   time.
2. The window starts where the user says ("since Friday", "since 2026-11-19") if they name a
   start. Otherwise run `bb daily-brief open --json`: the window starts at its `generatedAt`.
   With no earlier brief, go back 5 working days. If the calendar shows the user travelling or
   out on the days just before the window, move the start back to 17:00 on their last working
   day, so time away is never skipped. Never look back more than 10 days; if that cuts anything
   off, say so in the headline.
3. The same command lists the earlier items and whether each is still open. `status` is
   `todo`, `in_progress`, `in_review`, `done`, `canceled` or `gone`. If the command fails, treat
   every earlier item as open.

## Step 2. Read the sources

Use whatever the user has. Look at the tools and skills available in this session (MCP
connectors, CLIs, skills) and pick the ones that reach each kind of source below: any mail
service, any calendar, any meeting-notes or transcription tool, any chat app, any community
platform, any task or project tool. Read each one live, in this session, for the window only.
Ask each a narrow question and keep conclusions, not raw text.

**If a collector is set**, run it first (the command `bb daily-brief sources` prints) and save
its output to a scratch file. Use what it returns for the sources it covers, and read the rest
with your own tools.

| Source | Step id | What to look for | How |
|---|---|---|---|
| Email | `email` | Threads in the user's inboxes whose latest message is not from them and asks them for a reply, a decision or an action. Skip newsletters, receipts and automatic notices | Any mail tool the session has (Gmail, Outlook, IMAP, a mail app connector). Open a thread only when the gist is not enough to write the item |
| Calendar | `calendar` | Today's meetings and tomorrow morning's, with who is in them, and anything that needs preparation | Any calendar tool the session has |
| Meeting notes | `meetings` | Calls in the window: what was decided and what the user committed to | Any meeting-notes or transcription tool (Granola, Fireflies, Otter, Zoom, Teams). Read each call's full transcript where one exists, not only the tool's summary: summaries drop prices, dates and conditions |
| Chat | `chat` | Messages in work chats that ask the user for something and have no reply from them. Also their own messages that show an earlier item is settled | Any chat tool (Slack, Teams, WhatsApp, Telegram). If chat transcripts are set up, `bb daily-brief whatsapp <window start>` (an ISO time) prints every chat with its chat id. Skip family and personal talk |
| Community | `community` | Posts and comments in the community the user runs that are waiting on them: unanswered member questions, mentions of them | The community address from `bb daily-brief sources`, with any tool that can read it (Skool, Circle, Discord, a forum). With no address set, report the step as `"not set up"` |
| Tasks | `tasks` | Tasks that are the user's and due today, overdue or blocked. Also tasks closed in the window, which may settle an earlier item | Any task tool (ClickUp, Asana, Linear, Todoist, Jira). If ClickUp is connected, `bb daily-brief clickup <window start>` prints the user's open ClickUp tasks in the order that matters today, then the ones closed since the window started, each with its task id. Open items from the last brief come from step 1 |

For context on an item, use whatever notes, folders or memory the user keeps that this session
can reach. Do not go looking in places the user has not connected.

**If a source is not connected or fails, say so.** Record it in `sources` with `ok: false` and a
short `note` ("not connected", "needs sign-in", "timed out"), and report it with
`bb daily-brief fail <id> "<why>"`. Never fill the gap from memory or an older copy. A source
that is simply empty is not a failure: report it as a step with a note such as "nothing
waiting". If every source fails, `bb daily-brief abort` and stop.

## Step 3. Decide what is an item

An item is something only the user can move. It qualifies when one of these is true:

- Someone is waiting on their reply (`kind: reply`).
- A decision is theirs to make (`kind: decision`).
- Something of theirs is due today or overdue (`kind: due`).
- They committed to it in a meeting, or a meeting today needs preparation (`kind: do`).

Everything else worth knowing goes in `fyi` as one line. Leave out noise entirely.

Then:

- **Merge duplicates.** One ask raised in email and in chat is one item; cite the place the user
  would answer it.
- **Carry forward.** An earlier item that is still open (`todo`, `in_progress`, `in_review`)
  stays in today's brief with the same `id`.
- **Proof of what is done.** For every carried item, look for proof it was settled: the user's
  sent reply is in the email thread, their chat message answers it, the task is closed, a later
  call shows it happened. If you find proof, keep the item and give it
  `evidence: { "text": "They sent the proposal to Sam on 25 Nov.", "source": "Email" }`. The
  text is one sentence that names what you saw and when. The page then moves the item to Check
  for the user to confirm; it never marks it done. Never drop a settled item silently, and never
  write evidence you did not see in a source.
- **Group.** `Do first`: someone is blocked, money or a client is waiting, or it is needed
  before a meeting today. `Today`: should move today. `Can wait`: no cost to tomorrow.
- **Cap.** At most 12 items and 15 `fyi` lines. If there is more, keep the most pressing and
  say how many were left out in the headline.

## Step 4. Write each item

- `title`: one line that starts with a verb and names the person or thing. "Reply to Sam on
  the video brief", not "Video".
- `why`: one sentence. Who is waiting, or what it blocks, or when it is due.
- `source`: where it came from, in plain words, naming the service when you know it: Gmail,
  Outlook, Google Calendar, Granola, Slack, WhatsApp, Skool, ClickUp, Asana. The page shows the
  service's logo when it knows it, and a plain icon for the kind of source otherwise.
- `who`, `when`, `link`: the person, the date it was raised (`YYYY-MM-DD`), and a link to the
  message, thread, post or task when one exists. Otherwise `null`. Never invent a link.
- `refs`: the records the item came from, so the page can open them itself. Add every one you
  have an id for, and none you would have to guess. The page can open these kinds inside bb
  when the matching reader is set up (see `bb daily-brief sources`); others open at the link:
  - email: `{ "kind": "email", "id": "<thread id>", "account": "<the inbox address>" }`.
  - a call: `{ "kind": "meeting", "id": "<meeting-notes id>", "label": "<call title>" }`.
  - chat: `{ "kind": "whatsapp", "id": "<chat id>" }`, the chat id `bb daily-brief whatsapp`
    prints.
  - ClickUp: `{ "kind": "clickup", "id": "<task id>" }`, the id `bb daily-brief clickup` prints.
  - community: `{ "kind": "skool", "id": "<post address>" }`, for a post in any community.
- `evidence`: `null`, or the proof from step 3.
- `id`: `YYYY-MM-DD-NN`, using the date the item first appeared. Carried items keep theirs. On
  a second run the same day, number new items after the highest number already used for that
  date; an id is never reused for a different item.

**Three hand-off choices per item (`options`).** Each is something an agent can do alone, in a
separate chat, that ends in a draft or a recommendation for the user. They can pick more than
one and edit the wording, so write them as steps that combine, not as rivals.

1. The step the user would most likely want. This one is picked by default.
2. A step that gathers what they need to decide: the history, the people, the open questions.
3. A different kind of help: a lighter version, a follow-up for after they act, or a check
   against the contract, their notes or their task board.

Each has a `label` of two to four words and a `text` of one or two sentences that starts with a
verb, names the output, and names the sources to use. No choice may send, post, publish, or
write to a shared system. Where one of the user's skills fits (a writing-voice skill, an
invoice skill), name it.

## Step 5. Meeting notes

For each call in the window add an entry to `meetings`: `id` (the meeting-notes id, so the page
can open the full transcript), `title`, `date`, `start` (HH:MM, 24-hour, in this machine's local
time: convert from UTC if the tool gives UTC, and convert the date too), `attendees`, a
`summary` of two to four sentences, `decisions`, `actions` (who and what), and `path` (`null`
unless a note file exists locally). Write all of it from the full transcript you read in step
2 where there is one. If a transcript cannot be read, keep the entry with a summary that says
so, leave `decisions` and `actions` empty, and make no item from that call. An action that is
the user's also becomes an item.

## Step 6. Save the brief

1. Write the JSON to a scratch file. Shape:

   ```json
   {
     "date": "YYYY-MM-DD",
     "generatedAt": "ISO time with offset",
     "coversFrom": "ISO time with offset",
     "headline": "One sentence: the most important thing about today.",
     "sources": [{ "name": "Gmail", "read": "41 threads", "ok": true, "note": null }],
     "items": [{
       "id": "YYYY-MM-DD-01", "group": "Do first", "kind": "reply",
       "title": "", "why": "", "source": "Gmail", "who": null, "when": null, "link": null,
       "refs": [{ "kind": "email", "id": "<thread id>", "account": "you@example.com" }],
       "evidence": null,
       "options": [{ "label": "", "text": "" }, { "label": "", "text": "" }, { "label": "", "text": "" }]
     }],
     "fyi": [{ "title": "", "source": "", "link": null }],
     "meetings": [{ "id": "<meeting-notes id>", "title": "", "date": "", "start": null, "attendees": [], "summary": "", "decisions": [], "actions": [], "path": null }]
   }
   ```

   `group` is exactly `Do first`, `Today`, or `Can wait`. `kind` is `reply`, `decision`, `due`,
   or `do`. A source's `read` is a short count that fits on a chip, 28 characters at most
   ("41 threads", "9 tasks"), not a description of the search. List all six kinds of source, in
   the order of the steps, each named by the service you read (or the kind, for one that is not
   connected, with `ok: false` and the note "not connected").
2. Save it: `bb daily-brief save <full path to the file>`. It checks the brief and either
   prints `OK` or lists every problem. Fix what it lists and save again. The page shows nothing
   from a brief that does not pass.

## Step 7. Report

Run `bb daily-brief step write "<n> items"` and then `bb daily-brief finish`. Nothing may come
after `finish` except the reply below: when the brief was started from the page, the chat is
deleted seconds later.

Reply in the chat with at most eight lines: the headline, how many items are in each group, any
source that failed or is not connected and what it means, and how many items were carried
forward. End by saying the Daily brief page has the list.

## Fill a past week

The page's Week view can ask for a week that no brief reaches back into ("Fill this week"). The
prompt names the week's Monday and Sunday. This is a record of what happened, not a list of
what needs the user, so it makes no items.

1. `bb daily-brief start`, then `bb daily-brief step window "week of <Monday>"`.
2. Read only that week: the calls in it (with full transcripts where the meeting-notes tool has
   them), the chats (`bb daily-brief whatsapp <Monday 00:00> <next Monday 00:00>` if chat
   transcripts are set up, else the chat tool you have), and what was closed in the task tool
   (`bb daily-brief clickup <Monday 00:00>` if ClickUp is connected). Report `meetings`, `chat`
   and `tasks` as steps. Report `email`, `calendar` and `community` as steps with the note
   "not read for a past week".
3. Write one file: `"date"` is the week's Sunday, `"fill": true`, `"coversFrom"` is the Monday
   at 00:00, `"items": []`, `meetings` as in step 5 above, and up to 15 `fyi` lines for what
   else mattered (a task closed, a decision made in a chat). The headline is one sentence on
   what the week was about.
4. `bb daily-brief save <file>`, `bb daily-brief step write "week filled"`, `bb daily-brief finish`.

A week fill never becomes "the last brief": the next daily brief's window ignores it.

## Close the day

When the user asks to close the day:

1. Read the items and their state: `bb daily-brief open`.
2. Show two short lists: **Check** (an agent finished, the user has not ticked it) and **Still
   open**.
3. Ask which are done. Mark only the ones the user names: `bb daily-brief done <item id>`.
4. Everything else carries into tomorrow's brief on its own.

If the user has switched on "Close the ClickUp task when an item is done" in the plugin's
settings, marking an item done has a follow-up the page does by itself: it logs the time and
closes the item's ClickUp task (a hidden agent finds the task when the brief did not name one).
Do not close tasks yourself. `bb daily-brief log` shows what was marked done and what became
of each task; read it when the user asks what they closed.

## Rules that cannot bend

- Read-only. No message, reply, post, page, calendar entry or task is created or changed by
  this skill. The one write is `bb daily-brief save`.
- Never mark an item done unless the user says so.
- Never invent an ask, a date, a name, or a link. If the sources do not say, leave it out.
- A failed or missing source is reported, never papered over.
- Keep it cheap: a collector first if there is one, then narrow questions. The one thing never
  trimmed is the meeting transcript.
