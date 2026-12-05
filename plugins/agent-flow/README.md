# Agent Flow

A bb plugin that shows what your agents are doing, as a live animated view
inside the chat: the lead agent, the work it hands to other agents, workflow
tasks, and the reports that come back.

Needs bb 0.46 or later (plugin SDK 0.6.49 or later). There is nothing to sign
in to and nothing to set up: install it and open it from any chat.

## What it does

- **Three ways to open it:** the Agent flow button in the thread header, the
  Agent flow action in the thread panel menu, or an agent writing
  `::agent-flow{}` on its own line in a reply, which renders the view inline.
- **Flow view:** the lead agent with each delegated agent branching off it,
  nested delegations under their parent, and each agent's state (working,
  waiting, complete, failed, interrupted, idle) and report.
- **Conversation view:** a timeline of the latest turn's updates, tool use,
  commands, file changes and delegations, with details that expand in place.
- **Workflows and child threads:** workflow tasks show as agents, and up to
  eight linked child threads appear with their real state.
- **Repeat rounds:** when the lead goes back to the same agent, the card says
  "Round 2", "Round 3" and so on.
- **Motion that means something:** signals travel down the wires while work is
  pending and back up when a report returns. A Motion switch turns it off, and
  the system reduced-motion setting is respected. Pause freezes updates.
- **A `bb agent-flow show <thread-id>` command** that prints the same snapshot
  as JSON, for checking from a terminal.
- **An `agent-flow` skill** that tells agents when to show the view. bb loads it
  into agent threads automatically.

## What it never does

It only reads what bb already recorded. It never starts, stops or messages an
agent. Idle is shown as idle, never as success. A child thread's brief is not
guessed. Raw command arguments are not requested or shown, but recorded tool
output can still contain project data, exactly as in the original chat.

## Settings

None. It refreshes every three seconds while open (less often when the tab is
hidden) and keeps the work bounded: the latest turn, up to 60 events, 24
agents and 8 child threads.

## Install from source

```
npm install
bb plugin build
bb plugin install .
```

## Develop

```
npm run check   # typecheck
npm test        # model, server and view tests
npm run build   # bb plugin build
```

`model.ts` turns bb's timeline into events and agents, `server.ts` builds the
snapshot and the CLI command, `app.tsx` and `flow.css` draw the views, and
`skills/agent-flow/SKILL.md` is the agent instruction. It uses only the public
plugin SDK: no page injection and no outside server.

## Licence

See `LICENSE`.
