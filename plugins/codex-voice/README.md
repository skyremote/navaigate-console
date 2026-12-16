# Codex Voice for BB

Talk through a problem in BB and choose what goes into the chat. Start a thread by voice or ask about the work already in progress. This community plugin by NavAIgate uses the native Codex app server and the ChatGPT sign-in on your BB host. It needs no separate API key or speech service.

![Codex Voice after a discussion about a calendar review](./screenshots/call.png)

## Install

Use BB 0.52 or later. On the machine running the BB server, install a compatible Codex CLI and sign in with ChatGPT. Check `codex --version` and `codex login status` there. Your account needs access to native realtime voice. The protocol is experimental. Testing used Codex CLI 0.177.1 on macOS. Remote browsers need HTTPS, WebRTC and microphone permission.

**BB Community** — Once the listing is available, search for **Codex Voice** in BB’s Community plugins or run `bb plugin install codex-voice@bb-community`. Check the publisher and source before confirming. Community plugins run with the host's permissions.

**NavAIgate distribution** — Codex Voice works alongside NavAIgate Console and can also run on its own. For the source ZIP, extract it to a permanent folder on the BB host. With Node and npm available, open that folder in a terminal and run

```sh
npm ci --omit=dev --omit=optional --ignore-scripts
bb plugin install .
```

Keep that folder in place while BB uses the local plugin. Use one installation source at a time. To disable or remove the plugin, use BB’s Plugins settings. This does not change the bundled Codex provider.

## Using the control

1. Open **New thread** and select **Codex**, or open an existing Codex chat. Press **Codex Voice** above the composer and allow the microphone on the device running the browser.
2. Wait for **Listening**, then speak. Use **Mute** to pause microphone input and **End call** to release it. Leave the tab in the foreground. Hiding the page, switching away from this thread or changing the provider ends the call.
3. Pick one of the actions below once speech has been transcribed. In **New thread**, the first send starts the thread with your selected project, environment, model and permissions and ends the call. While Codex is working in an existing chat, BB can add the message to the current turn or queue it. A sent or queued receipt confirms BB accepted it. If delivery is uncertain, check the thread and draft before retrying.

| Action | What BB receives |
| --- | --- |
| **Send full transcript** | All completed turns of this voice call in order, labelled You and Codex. Tap **Transcript** to preview the exact message. |
| **Summarise and send** | A short recap from a separate read-only Codex agent. Only the recap is posted. You can cancel while it is being generated. |
| **Send last request** | Just the latest completed thing you said. |
| **Edit request** | A separate editable copy. Press **Send to Codex** to submit it. Tick **Include the conversation for context** to preview and include the other completed voice lines from when the editor opened. |

The full transcript and summary use the completed turns at the moment you tap. You can finish a partial request yourself in the editor. **Include the conversation for context** adds the other completed turns from this call only.

**Drafts** — In existing threads, direct sends leave your text and attachments alone. In New thread, a non-empty box changes the buttons to **Add last request**, **Add full transcript** and **Summarise and add**. Review the combined draft and press BB's normal Send button. If you type while a summary is running, the plugin leaves that new draft alone. You can add the cached summary afterwards.

**End call** releases the microphone. The transcript and both sharing options remain available until **Done**, **New call** or leaving the thread. Keep the panel open while a summary is running. Navigating away cancels an unfinished summary. Nothing is posted on hang-up.

## Scope and data flow

- Select Codex in the composer. For an existing thread, the underlying provider must also be Codex. The plugin opens an ephemeral, read-only Codex voice session in an empty temporary directory. It never resumes the working thread as a second writer.
- New thread starts without a timeline, working directory context or unsent draft. Starting or ending a call alone creates no BB thread. One New thread call can run at a time per host. Changing projects or providers closes the panel and cancels pending summaries.
- The server reads this thread’s recent BB timeline. It includes visible user and assistant text, including previous progress messages folded under completed turns. It skips work rows, tool results, system prompts, agent-to-agent inputs, attachments, other threads and unsent drafts. Code blocks and common credential patterns are filtered on a best-effort basis. Ordinary chat text still goes to Codex.
- The initial window is at most 24 timeline segments, 40 messages, 5,000 UTF-8 bytes per message and 20,000 bytes total. Older material may fall outside it. New visible messages from the same chat update the call. Voice does not see your screen or automatically read the project files.
- The browser negotiates audio directly with Codex over WebRTC. BB’s plugin RPC carries signalling and text, scoped by a random call ID and the thread ID when there is one. The plugin keeps the call in memory. OpenAI processes the call and the supplied text. Your account limits and retention settings apply. Messages you add to a draft or send are handled by BB as normal.
- Codex realtime V3 can delegate questions to its native reasoning model. Both sides receive the recent text. Only the newly created ephemeral thread receives injected history. Tool access, configured MCP servers, apps, hooks and shell access are disabled in that session. Execution in the working thread uses the user’s normal BB settings.
- The server sends captions in batches of up to 24 and releases acknowledged lines. The browser keeps the whole call in memory, including turns beyond the first batch. Individual turns over 64,000 characters end the call with a warning. A full transcript is a normal BB text message, subject to the host's message size limit.
- **Summarise and send** starts its own ephemeral Codex app-server session with the same ChatGPT sign-in and restrictions. It receives only the completed voice turns, with a 180,000-character limit on the serialised input. It has no BB tools. The plugin checks the panel is still open before submitting the recap. A failed summary never falls back to sending the transcript. The provider may count summarisation towards Codex usage.
- A lost client lease expires after 30 seconds, checked every 5 seconds. Shutdown requests a native stop and closes the child process. The plugin never requests a microphone on page load.

## Development

The tested host has BB 0.52.0, plugin SDK 0.6.255 and Codex CLI 0.177.1. The native realtime methods are experimental. A compatible CLI must be on the BB server’s PATH and signed into ChatGPT. Use HTTPS for a remote BB browser. A browser or network that blocks WebRTC can prevent calls.

With Node 22.15 or newer and the BB CLI on the host, run the following from the plugin directory.

```sh
npm ci --ignore-scripts
npm run check
bb plugin install .
```

For subsequent changes, run `npm run check` and `bb plugin reload codex-voice`. Reloading the plugin ends its calls. To disable it, use BB’s Plugins settings. No changes to the bundled Codex provider or other voice controls are required.

The automated tests use the public BB plugin harness, simulated microphone streams and protocol doubles. They never use the live account. A live acceptance check also needs a signed-in host. In a test chat, give Codex a distinctive word, start a call, ask for the word without repeating it, then ask a follow-up about a new text message. Check the actual audio, transcript, mute, hang-up and navigation cleanup. For an isolated send check, intercept the BB thread send request before delivery. Verify the thread, mode and exact text of the latest request, the edited request with optional context, the full transcript and the summary. Check the summary with a correction and an unresolved decision. Repeat the test after hang-up. Confirm an existing draft is preserved on success and failure.
