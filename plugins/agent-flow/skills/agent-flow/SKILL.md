---
name: agent-flow
description: Render a native live view of recorded agent work, delegations and workflow progress inside BB chat.
---
# Agent flow

When asked to show live agent activity or a delegation flow, put this directive on its own line in an assistant message:

::agent-flow{}

It reads the enclosing thread. It does not spawn agents or send messages. The user can also open Agent flow from the thread header or thread panel menu.

The view shows the latest recorded turn, with recent conversation updates, tools, native delegations, workflow agent states and linked child threads. It refreshes every three seconds while mounted. Pause freezes updates. Motion can be switched off, and reduced-motion preferences are respected. Linked child threads are shown as linked; their briefs/results are not inferred. Repeated recorded calls to one agent are labelled rounds, not automatically described as review loops. Unknown provider activity stays generic. Do not claim that an idle state proves task success.

Read-only diagnostic: `bb agent-flow show <thread-id>`.
