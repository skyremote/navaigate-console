# NavAIgate Console

**The NavAIgate Console for [bb](https://getbb.app), from [NavAIgate](https://navaigate.dev).** (This project was called BB Overlay until 2 November 2026. It now lives at `skyremote/navaigate-console`; the old address still redirects here, so existing installs keep updating.) One sidebar, a Home page and a setup screen where you tick the features you want, plus helpers that show what your agents are doing. Simple and Pro are starting presets for those tick boxes. It comes with an acknowledged, replayable walkthrough over the real controls.

> **In plain words**
>
> - Free to download and use, for yourself or for your own business.
> - Change it as much as you like for your own use.
> - Your team is covered: your employees and contractors, working for you and under your direction, can use and change your copy for your organisation's work, under your licence.
> - Contributions are welcome: you can make a public fork, on GitHub or similar, only to send changes back here as pull requests, and keep it public while they're being reviewed. See [CONTRIBUTING.md](CONTRIBUTING.md).
> - Don't sell it, share copies of it (other than a contribution fork), repackage it as a product, course, template, starter kit or community perk (Skool or anywhere else), or offer it as a hosted service.
> - Keep the NavAIgate name and logo as they are, don't remove the attribution, and don't present it as your own work.
> - Want to do something else with it? Ask first: [navaigate.dev](https://navaigate.dev).
>
> A few parts are under other licences and are not covered by the restrictions above: the brain kit in `extras/brain-selfhost-kit` (MIT, its own LICENSE), the bb Widget iPhone app in `extras/bb-widget` (MIT, its own LICENSE; the two scripts and the quick start beside it are under this repository's licence) and Ray Amjad's three prove-it skills inside Prompt Stack (MIT, see their SOURCE.md). Each plugin's `THIRD_PARTY_NOTICES.md` lists its third-party parts. The PolyForm LICENSE copy in `plugins/prompt-stack` does not cover those skills.
>
> The legal terms are in [LICENSE](LICENSE) (PolyForm Internal Use 1.0.0) and [NOTICE](NOTICE). If this box and those files ever disagree, the files win.

## What you get

- **The Console** (`plugins/console`, bb plugin id `navaigate-skin`): the core of the release since 1.12. A run-sheet sidebar and a Home page, with a **Setup** screen that opens on first run. In Setup you give your name, optionally add other Macs, optionally add a public address and a brain address, and then tick the features you want. The **Features guide** inside the Console lists every feature in plain words and shows where it lives.
- **[Codex Voice](INSTALL.md#codex-voice-optional)** is an optional companion for bb 0.52 or later. Start a Codex thread by speaking, or talk through a chat you already have. You choose what goes into the thread.
- **[Software Factory](INSTALL.md#software-factory-optional)** is an optional companion for bb 0.51 or later. See the threads that are active across your connected machines in a live factory graphic, and open any thread to follow its board, agents, tasks and replay.
- **Local models (optional):** the **Local** orb on the new-chat screen starts a chat on a model that runs on your own Mac, through Ollama or LM Studio, in Claude Code with the skills and agents you tick, or in opencode. The orbs show once **Online or Local on the new-chat screen** is ticked in Setup, and Local chats on Claude Code come with it, unless you saved Setup with them off. You install the runner, opencode and the model yourself, and the two models we test with are under [Main models](INSTALL.md#main-models). "Runs on this Mac" describes the model, and the chat's tools, web fetches and bb's own tools can still reach the network. Tested on one 48 GB Apple silicon Mac. How to set it up: [INSTALL.md, Local models](INSTALL.md#local-models-optional), and a short page with pictures: [Local models](https://skyremote.github.io/navaigate-console/local-models.html).
- **Smaller additions in 1.13:** a colour for any chat in the sidebar, dropping a chat onto a folder of another project, and `/mcp` opening the MCP Manager plugin's page (off until ticked, because it needs that plugin).
- **Simple and Pro are starting presets**, not separate products. Simple ticks a smaller set of features; Pro ticks nearly all of them. You can change any box afterwards, and a box that needs something you have not added yet (a second Mac, a public address, a brain) says what it needs.
- **Helper Desk, Cache Clock, Reflect, Screen Share and the Markdown plugin** (`helper-desk`, `cache-clock`, `reflect`, `screen-share`, `navmotion-skin`) come with both presets.
- **New in 1.17, with both presets:** **Agent Flow** (`agent-flow`) shows what your agents are doing as a live view in the chat: the lead, the work it hands out and the reports that come back. **Inline Images** (`inline-images`) shows images your agents make right under the turn that made them, with a full-size preview and download. **Dock** (`dock`) docks any chat so you can work in several side by side on one page, each with its own message box. **Add MCP** (`add-mcp`, bb 0.49 or later) is a sidebar page where you paste an MCP's link, command or the setup from its docs, and it is saved for every new Claude Code and Codex chat on that Mac.
- **Duo Layout** (`duo-layout`, new in 1.15) comes with both presets. It makes bb work under a finger on an iPhone or an iPhone Duo, with a rail down the right edge, and it does nothing on a Mac with a mouse or trackpad.
- **An iPhone widget (optional):** `extras/bb-widget` is a small app of its own, bb Widget, that puts bb's counts on your home screen. You build it with your own Apple ID. See `extras/bb-widget/QUICKSTART.md`.
- **Google Antigravity (optional):** a small script in `extras/antigravity` adds the Antigravity command line to bb as one more agent, next to the custom agents you already have, so Google's models can run in a bb chat. Which models you get depends on your Google plan, and the Console's own screens don't offer it yet. How to set it up: [INSTALL.md, Google Antigravity](INSTALL.md#google-antigravity-optional).
- **Pro also installs** Fleet (`fleet`), Prompt Stack (`prompt-stack`), Kanban, Finder Links, Daily Brief, Navi and the optional third-party Projects & Sections, Agent Board and Tasks.
- **Daily Brief** (`daily-brief`, new in 1.17, bb 0.49 or later): one page that answers "what needs me today?", built by an agent from whichever mail, calendar, meeting notes, chat, community and task tools you connect, as a list, a board, calls and a week. You tick items off, drag them across the board and hand them to agents. Nothing is pre-filled: Settings, Plugins, Daily Brief takes your name and your sources, and the page says which ones are connected. Closing a ClickUp task when you mark an item done is off until you switch it on.
- **Navi** (`navi`, new in 1.17, bb 0.49 or later): your recorded calls inside bb, with the notes and transcript, attachments for any chat, and read-only tools agents can search. It needs the free Navi app ([github.com/GoodLadTom/navi](https://github.com/GoodLadTom/navi)). With the public Navi app today, reading meetings, attaching them and the agent tools work. Starting a recording from bb, "Coming up" meetings and shared folders need a newer Navi app and show a plain note until then.
- **Fleet** (`plugins/fleet`): one board for every Mac that runs bb, with a box to start work on any of them. It needs a second Mac running bb and a brain (a small database the Macs share); on a single Mac it stays hidden.
- **Prompt Stack** (`plugins/prompt-stack`): tick boxes in a thread's side panel that choose which prompt-stack skills that thread uses. A small Claude Code hook injects the chosen skill cards beside each prompt. The hook is a separate opt-in step (below). It ships Ray Amjad's create, maintain and audit prove-it skills, MIT licensed, with their licence and source notes.
- **The Markdown plugin** (`plugins/navmotion-skin`): live Markdown in the chat box, with an **Md** button, a **Preview** tab on the side and a **+** menu that inserts a table, a checklist or a heading. It also carries the three NavMotion skins and a Skin button.
- **A brain kit** (`extras/brain-selfhost-kit`): everything to run your own brain (structured memory) on a Mac, Linux, Windows or a VPS, and connect Claude Code, Claude Desktop, Cursor and other MCP clients to it. MIT licensed. Nothing in the installer installs it; the Console's Setup screen takes the address once it is running.
- **BB Overlay guide** (`plugins/onboarding`): a first-install invitation and an anchored walkthrough for the Console (and for 1.11 Simple and Pro), with an explicit read acknowledgement at every step, saved pause and resume, completion history and replay from plugin Settings. No video; short spatial transitions with reduced-motion support. It never acknowledges a step on a timer or connects accounts for you.
- **Kept for 1.11 installs:** `plugins/simple` (Simple) and `plugins/workspace` (the Pro Workspace) stay in this repository, so an existing installation keeps updating. Fresh installs use the Console.

### Fresh install or an existing 1.11 setup

- **Fresh install:** the Console on the Simple preset. Add `--edition pro` for the Pro preset and the Pro plugins.
- **Existing 1.11 Simple or Pro:** running the installer again changes nothing about how it looks or what it has. It updates within its pins and prints one line about `--console`. Add `--console` to move to the Console; nothing is uninstalled and no data is deleted. The way the Console is switched on is described in [INSTALL.md](INSTALL.md).
- **A `navaigate-skin` you installed from somewhere else** (for example a local path) is never replaced, reconfigured or given a preset.

## What's inside the 1.11 Pro Workspace

The established Workspace, boards and optional companion tools. This is what an existing 1.11 Pro install has; the Console's own Features guide is the list of what the Console does.


- **NavAIgate Workspace** (`plugins/workspace`)
  - **Home:** a greeting, your daily brief, an Ask box that Jev routes to the right harness, today's calendar, mail that needs a reply, social posts, and how much of each subscription you've used.
  - **Inbox:** every email from your Gmail accounts, read-only. "Sort with Jev" puts each one in a pile (Reply today, Clients, Partners, Billing, Community, Newsletters and more). "Hand to agent" starts a chat that drafts the reply but never sends it.
  - **Calendar:** your Google Calendars as a month view, with your booking links.
  - **The rail:** a run-sheet sidebar with two-line chat rows (model, effort, sub-agents and branch), a colour per project, a NOW card, a harness filter, a Tags dropdown, folders (and folders inside folders), groups that hold whole projects, guide lines that show what sits inside what, "Come back later", and right-click on everything. Navigation icons sit in bb's thin rail on the far left, beside the chat list.
  - **Tabs:** a strip of the chats you have open, with a hover preview and drag to reorder.
  - **Chips under the chat box:** hold a message until the chat's sub-agents finish, start or move a chat on your always-on machine, and see which Claude account a chat runs on.
  - **Usage card:** hover the usage line under the chat box (or focus it and press Enter) for charts of the session and the week since each window opened, a forecast to the reset with a warning before you cross 90%, your burn rate, time to the limit and the chats that used the most. Tabs switch between every Claude, ChatGPT and Cursor account.
  - **To-do and Board:** to-dos linked to chats, which move on their own as the chats start and finish.
  - **Agents panel:** start any agent from `~/.claude/agents` in one click and watch the whole family of chats.
  - **Talk:** the Savvy voice agent on ElevenLabs. Speak to whichever harness chat you have open.
  - **Always-on machine:** right-click a chat and choose "Send to my always-on machine" (a home Mac, mini PC or VPS). The chat carries on there, a cloud on the row shows its status, and a panel shows its progress live. Add the same machine to bb and you can also start chats on it, or move a chat there and back, without leaving this sidebar.
  - **Home or away (optional):** if your files live on a NAS, new chats start on the share at home and on a local copy when you're away.
  - **The NavAIgate theme**, chat charts and link cards.
- **Kanban** (`plugins/kanban`): a board where every card is a chat. Agents move their own cards from Backlog to In progress, Review and Done.
- **NavMotion Skin** (`plugins/navmotion-skin`): three moving skins in the look of NavAIgate's motion films, a Skin button and Markdown in the chat box. Needs bb 0.47 or later.
  - **Skins:** NavMotion Dots (a drifting dot ground), Live (dots while the agent in view is idle, flowing silk while it works, a halo ring when it finishes) and Tunnel (outlines growing out of the centre in dark mode, with plum accents). The ground runs on the graphics card at your screen's full rate and fades out behind the text, so reading stays clean.
  - **Skin button:** in the sidebar footer, every skin one click away, the NavAIgate theme included. A pick applies on every device that opens your bb.
  - **Markdown in the chat box:** bold, italics, code, headings, lists, tables and links format as you type. The Md button opens a Preview tab on the side, and the + menu inserts a table, a checklist or a heading.

### Mods

Six small plugins that change how bb looks and behaves while you work. Each is its own plugin, so you can switch any one off with `bb plugin disable <id>` and back on with `bb plugin enable <id>`. They need bb 0.46 or later.

- **Helper Desk** (`helper-desk`): see what your agents are doing. A side panel shows the lead agent at the top and every sub-agent underneath on its own line, each with a little animated pixel bot in its own colour, its tokens, time, current step and a progress bar. A bar above the chat box tracks the to-do list or the batch of agents. Finished agents clear themselves away after a few seconds, and a History tab keeps every run on the chat you're in.
- **Cache Clock** (`cache-clock`): a countdown above the chat box until your Claude chat's cache goes cold and the next message costs full price again. **Keep warm** sends a small visible ping just before it expires, and **Hand off** has the chat write a full brief and opens a new chat with it, ready for you to send. Nothing hands off on its own.
- **Reflect** (`reflect`): when you tell an agent a lasting rule ("from now on never use hashtags in my posts"), a card asks whether to save it, with one press, to your CLAUDE.md, your own voice or style guide, or your notes tool. No AI, so it costs nothing to run.
- **Screen Share** (`screen-share`): type `/screenshare` before you share your screen or record, and every name, email, phone number and amount in bb turns into a grey bar, on every screen at once, your phone included. The agent still sees the real text.
- **Finder Links** (`finder-links`): click any file or folder path an agent writes in a reply and Finder opens with it selected. Only paths that really exist get the dotted underline, and bb's own file links that point at the wrong folder are repaired so the preview opens the real file. macOS.
- **Duo Layout** (`duo-layout`): bb on an iPhone or an iPhone Duo. On a touch screen a rail down the right edge gives one tap for **Chats**, **New thread**, every page, the **Menu** (New thread, your first eight chats, All chats, then every icon with its title) and a **lock** that stops rows and icons moving under your finger until you unlock it. On the Duo unfolded sideways the rail sits under the clock. A phone button switches the layout off, and a Mac with a mouse or trackpad sees no change.

### Optional: NavMotion Studio

**NavMotion Studio** (`navmotion`) is the dashboard for NavAIgate's navmotion skill, which makes motion films, Shorts, long-form inserts and deck graphics drawn frame by frame in JavaScript canvas. Each project shows its stages, storyboard stills, layout check, live render progress, covers and finished video, and **Approve** or **Request changes** goes straight to the agent working on it. A **New** page starts a project from a brief, and a **Guide** explains how to judge the work.

The skill itself is NavAIgate's internal production tool and is not in this repository, so the installer leaves the Studio out. Without the skill it runs but has nothing to show. If you have the skill:

```sh
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin navmotion
bb plugin config navmotion set bbProjectId <the bb project for new threads>
bb plugin config navmotion set reviewerName <your first name>
```

Details: [plugins/navmotion/README.md](plugins/navmotion/README.md).

Each mod also has its own tab in the right panel: press **+** beside your tabs and pick **Helper Desk**, **Cache clock**, **Reflect**, **Screen share** or **Mods**, a hub that shows every mod's status with a switch for Screen share and an Open button for the rest.

Inspired by Ben AI's Claude Code mods video. The pixel bots are original NavAIgate designs. A related tip for Superwhisper users is in [docs/superwhisper-hook.md](docs/superwhisper-hook.md).

## Install

You need bb installed (0.48 or later, on macOS or Linux), open, and signed in to at least one harness (Claude Code, Codex or Cursor). Then run one command in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/skyremote/navaigate-console/main/install.sh | bash
```

On a fresh machine this installs the Console on the Simple preset, Helper Desk, Cache Clock, Reflect, Screen Share, the Markdown plugin and the guide. For the Pro preset and the Pro plugins use `bash -s -- --edition pro` after the pipe. Reload bb and the Console opens its Setup screen; the guide offers to start once. You explicitly acknowledge each step, and can pause and resume or replay from the plugin's Settings.

If you already run 1.11 Simple or Pro, the same command keeps your setup exactly as it is and updates it within its pins. To move to the Console, add `--console`:

```sh
curl -fsSL https://raw.githubusercontent.com/skyremote/navaigate-console/main/install.sh | bash -s -- --console
```

**Read it first.** It's a good habit to read a script before you pipe it into a shell: [install.sh](install.sh). To see every command it would run without changing anything:

```sh
curl -fsSL https://raw.githubusercontent.com/skyremote/navaigate-console/main/install.sh | bash -s -- --dry-run
```

Safe to run again: it updates what's already there within its own pin, never removes or downgrades anything, leaves disabled plugins disabled, and leaves alone any plugin you installed from somewhere else. Options: `--edition simple|pro`, `--console`, `--dry-run`, `--no-look` (leave theme, navigation and thread-list settings alone), `--no-mods` (skip the helper plugins) and `--pin-folders`. The one thing it offers is Projects & Sections at 0.6.20 or later: `--pin-folders` switches it in place to 0.6.19 and keeps your folders.

**Prefer a bb chat?** Paste: "Run the NavAIgate Console installer: `curl -fsSL https://raw.githubusercontent.com/skyremote/navaigate-console/main/install.sh | bash`. Then open Setup and walk me through it."

### Prompt Stack's Claude Code hook

The Prompt Stack plugin in bb works through a small Claude Code hook. The installer never touches `~/.claude/settings.json`. With `--edition pro` it prints the one command that adds the hook: `plugins/prompt-stack/claude-plugin/install-hook.sh`. The script copies the plugin to `~/.claude/prompt-stack-plugin`, saves a dated backup of `settings.json`, adds one `UserPromptSubmit` entry and leaves everything else alone. Run it again and nothing changes; `--dry-run` shows what it would do and `--remove` takes the entry out. `PROMPT_STACK=off` silences the hook without removing it.

### The brain

The brain kit is in `extras/brain-selfhost-kit` (start with its README and `self-host-your-brain_v2.md`). The installer installs nothing for it. Once your brain is running, enter its address in the Console's Setup screen. The Setup screen takes the name of the bb secret or environment variable that holds the token, never the token itself.

### Install by hand

```sh
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin console
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin helper-desk
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin cache-clock
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin reflect
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin screen-share
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin duo-layout
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin navmotion-skin
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin agent-flow
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin inline-images
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin dock
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin add-mcp
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin paper-slate   # bb 0.50 or later
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin glass         # bb 0.50 or later
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin onboarding
# Pro preset, as well:
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin fleet
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin prompt-stack
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin kanban
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin finder-links
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin daily-brief
bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin navi
bb plugin install git:https://github.com/VKirill/bb-plugin-project-folders.git@v0.6.19
bb plugin install git:https://github.com/aaronphifer/bb-plugin-agent-board.git@semver:^0.6.1
bb plugin install tasks
```

Projects & Sections is pinned to 0.6.19, the last release that runs on standard bb. Later releases need VKirill's own build of bb. Why, and when the pin comes off: [MAINTAINERS.md](MAINTAINERS.md).

The installer then selects **Thread list: NavAIgate rail** (`navaigate-skin/rail`), **Navigation: Rail** and the NavAIgate theme. By hand, choose the same in **Settings, Appearance**.

Not technical? Follow the step-by-step guide in [INSTALL.md](INSTALL.md).

## The Console's Setup screen

Setup opens once on a fresh install, and you can open it again from Settings or the Features guide. Every step except the first can be skipped.

1. **You:** your name.
2. **Machines:** this Mac's name, and optionally other Macs (a name, a role, an SSH alias and a bb address). A second Mac unlocks the features that need two machines, including Fleet. You can also list work that must run on one particular Mac.
3. **Addresses (optional):** a public address for webhooks, and a brain address with the name of the bb secret or environment variable that holds its token.
4. **Features:** two one-click presets, Simple and Pro, and a tick box for each feature, grouped by what it is for. A box whose requirement is not met is greyed and says what it needs; changing any box makes your choice a custom one.
5. **Review and save.** Saving writes your profile only. It does not install, remove or reconfigure any plugin.

The installer can pre-select the preset (`bb plugin config navaigate-skin set preset simple` or `pro`) on a fresh install; Setup uses it as the first choice and you change it there.

Your choices are kept on your computer in `~/.config/navaigate-console/profile.json` (or the path in `NAVAIGATE_CONSOLE_PROFILE`). The file holds no secrets.

## Set up (first run, 1.11 Pro Workspace)

This section is for the 1.11 Pro Workspace. In the Console, use the Setup screen above.

Open **Home**. Until you finish setting up, Home shows the Set up wizard. You can reopen it any time from **Set up** in the sidebar, or with **Workspace: set up** in the command palette.

1. **You:** your first name, used in greetings and by your agents.
2. **Your work:** two to five areas of your work and life, each with a one-line description. Jev uses them to tag email and route requests.
3. **Your tools:** your own API keys. Every one is optional, and each has a Test button:

   | Key | Powers | Get it |
   | --- | --- | --- |
   | Composio | Inbox, Calendar, Hand to agent. Connect Gmail and Google Calendar in Composio first | [platform.composio.dev](https://platform.composio.dev) |
   | Jev (TypeSafe) | Inbox sorting, Ask box routing | [typesafe.ai](https://typesafe.ai) |
   | ElevenLabs | Talk (voice agent) | [elevenlabs.io](https://elevenlabs.io/app/settings/api-keys) |
   | Calendly | Booking links on Calendar | [calendly.com](https://calendly.com/integrations/api_webhooks) |
   | Blotato | Social and Audience on Home | [blotato.com](https://my.blotato.com/settings) |

4. **Always-on machine** (optional): its SSH host, and optional storage at home.

Everything is saved on your computer only, in `~/.config/navaigate-workspace/` (`profile.json`, and `keys.env`, readable only by you). Nothing is sent to NavAIgate.

## The always-on machine

Any machine that stays on and that you can reach over SSH with a key: a Mac at home, a mini PC, or a VPS.

1. On that machine, install bb, sign in to the harnesses you use, and install these same plugins.
2. Run `bb connect` there once, so you get a `getbb.app` link to watch its chats from your laptop or phone.
3. Make sure `ssh <host> true` works from your laptop without a password prompt. Tailscale makes this easy from anywhere.
4. Enter the host in Set up and press **Test SSH**.

Then right-click any chat and choose **Send to my always-on machine**. The plugin writes a hand-off brief from the conversation, copies over any laptop-only files the chat mentions, and starts the chat there. Your agents can drive it too, through the bundled `always-on` skill: `always-on send`, `list`, `show`, `tell` and `pull`, plus `fetch`, `push` and `put` when you've set up storage at home.

**Run on it from this bb (optional).** In bb, open **Settings, Machines** and add the always-on machine with the same name you gave it in Set up. Two chips then appear under the chat box:

- **Run on** *your machine* on the new-chat screen: the next chat runs on that machine, in the project's folder there, but stays in your sidebar. If the project has no folder there yet, the chip offers to add one at the matching path (your home folder maps to its home folder; storage at home is the same path on both).
- **Move to** *your machine* in a chat: stops the chat here, pushes the current git branch (uncommitted changes only if you agree, on a separate `teleport/<chat>` branch, so your own branch and files don't move), starts the chat again there from a brief of the conversation, and archives this one so you can restore it. **Bring it back** does the reverse. bb cannot copy a chat between machines, so the new chat starts from the brief, not the full history.

This computer has to stay awake while you do this, because it is the bb server the other machine reports to.

## Requirements and costs

- bb 0.48 or later, on macOS. The always-on machine can be macOS or Linux. Linux as the main computer is not tested yet, but 1.1.0 removes the macOS-only assumptions we knew about.
- Your own subscriptions: Claude Code, Codex or Cursor for the harnesses, plus any of the services above you choose to connect. Each one bills you directly.

## Companion plugins

The installer adds two plugins made by other people. They are not part of the NavAIgate Console and not ours: both are MIT-licensed, and they install from their own repositories, so they keep their own updates and their own licences.

| Plugin | Author | Licence | What it adds here |
| --- | --- | --- | --- |
| [Projects & Sections](https://github.com/VKirill/bb-plugin-project-folders) (`project-folders`) | VKirill | MIT | Real folders in the rail, folders inside folders, and "Move to folder" |
| [Agent Board](https://github.com/aaronphifer/bb-plugin-agent-board) (`agent-board`) | aaronphifer | MIT | A live board of every agent and sub-agent in a chat tree |

It also uses two plugins built into bb: **Tasks** (To-do and the Board; bb ships it but it's opt-in, so the installer adds it) and, if you use it, **Account Pooler** (per-account usage in the dock and the Claude account chip; add your accounts with `bb pool`).

If a companion is missing, the rest still works. Its feature shows greyed out with the line that installs it, for example "Move to folder" says "Install project-folders to use folders", and the last step of Set up lists every companion as installed or missing, with a Copy button for its install line.

## If you already use 1.11

- **Nothing changes unless you ask.** Running the installer again keeps your Simple or Pro setup, its look, its plugin sources and everything you turned off. It updates what is installed, within its pins, and prints one line about `--console`.
- **Updated plugins you already have.** Helper Desk, the Markdown plugin (NavMotion Skin) and the others update through the normal update, as before.
- **Move to the Console with `--console`.** The installer saves your current thread list, navigation and theme (in `~/.config/bb-overlay/before-console`, kept for your reference only; nothing reads it back), installs the Console, reloads it, and only then switches the look and turns your old Simple or Pro core off. If any step fails it puts your previous settings back and leaves the old core running. Your old core is turned off, never uninstalled, and no data is deleted. Setup starts on the Pro preset if you came from 1.11 Pro, and on the Simple preset if you came from 1.11 Simple. Pass `--edition simple|pro` as well to choose the preset yourself.
- **Going back.** The old core is still installed. Turn it on with `bb plugin enable navaigate-simple` (or `navaigate-workspace`) and choose its thread list and theme in **Settings, Appearance**; the saved values above show what you had.
- **Your own `navaigate-skin`.** If you installed a `navaigate-skin` from another source, it is left alone, with or without `--console`.
- **Fleet and Prompt Stack** are new plugins. An existing Pro install does not gain them by itself; add them with `bb plugin install` (see Install by hand), or run the installer with `--edition pro` (together with `--console` if you are moving over). Moving to the Console with `--console` alone installs the Console and the helpers, and adds none of the plugins you left out of 1.11.

## What's new in 1.19.0

- **[Software Factory](INSTALL.md#software-factory-optional)** shows active threads across your connected machines, three stations at a time. Both presets leave it off until you install it.
- [Read the 1.19.0 release notes](docs/releases/1.19.0.md).

## What's new in 1.18.0

- **[Codex Voice](INSTALL.md#codex-voice-optional)** lets you send the last request, the full transcript or a summary. Both presets leave it off until you install it.
- [Read the 1.18.0 release notes](docs/releases/1.18.0.md).

## What's new in 1.17.3

- **Glass** (`glass`, bb 0.50 or later): an optional theme with two colours, Glass and Glass Purple. The sidebar, the top bar and the side panels are glass panes on a soft colour backdrop, and each page sits on a floating card. Installing it never changes your theme; pick it in **Settings > Appearance > Palette**.
- Full notes: `docs/releases/1.17.3.md`.

## What's new in 1.17.2

- **Helper Desk** removes the floating mascot and animated card avatars. Live agent status, the composer taskbar, History and Team are still available.
- Full notes: `docs/releases/1.17.2.md`.

## What's new in 1.17.1

- **Faster pages:** Home, Calendar, the Inbox page and the Board open at once with what they showed earlier in this bb session, then update. Saved answers stay in memory only, and the Board takes no changes until its fresh list arrives.
- **Paper and Slate** (`paper-slate`, bb 0.50 or later): an optional theme, warm paper by day and slate by night. Installing it never changes your theme; pick it in **Settings > Appearance > Palette**.
- Full notes: `docs/releases/1.17.1.md`.

## What's new in 1.17.0

- **Six new plugins:** Daily Brief, Navi, Dock, Inline Images, Agent Flow and Add MCP. Each uses your own accounts and settings. Daily Brief can discover compatible local sources from your existing setup.
- **The Console:** Home has tabs (Health, Usage, Social Media, Email, Work, Money). **BB Health** shows your NavFit sleep, recovery, strain and food from your own NavFit server, and it is off until you tick it in Setup. A Gemini row joins the usage cards while Antigravity runs.
- **Newer versions:** Finder Links 0.2 (every path opens Finder, Option-click opens bb's preview), Screen Share 0.3 (more kinds of detail hidden, and names learned from Apple Mail once you switch that on), Helper Desk 0.3, Reflect 0.2 (you choose where each saved rule goes), Fleet 0.4 (your brain's address is a setting, with more than one route).
- Full notes: `docs/releases/1.17.0.md`.

## What's new in 1.16.0

- **A widget for your iPhone's home screen**, as its own small app, **bb Widget** (`extras/bb-widget`). It shows how many chats are working on your Mac, how many need you and the top chat, and a tap opens bb. You build it with your own Apple ID, and one script does that.
- **Set-up you can follow.** `bash install.sh --widget` (or `extras/bb-widget/mac-setup.sh`) does the Mac half, `extras/bb-widget/phone-install.sh` builds the app and puts it on your phone, and `bb duo-layout widget` is a checklist that tells you the next step and checks your public address. The one step no script does is opening that address, on purpose. Start with `extras/bb-widget/QUICKSTART.md`.
- **Duo Layout 0.5:** on the iPhone Duo unfolded, bb now opens on the Menu, with New thread, your chats and every page with its title on the left and the rail on the right, and it comes back to that after a reload.
- The widget part is off until you switch it on. Full notes: `docs/releases/1.16.0.md`.

## What's new in 1.15.0

![bb on an iPhone Duo, unfolded: the Menu with titles on the left and the rail under the clock on the right](docs/img/duo-layout-iphone-duo.png)

- A new plugin, **Duo Layout**, for bb on an iPhone or an iPhone Duo. It puts a rail down the right-hand side, where your thumb already is, with Chats, New thread, every page bb has, a Menu and a lock, and each one is a single tap.
- On the Duo unfolded and sideways the rail sits in the strip under the clock and the battery ring, so the chat gets the whole width beside it, and bb's own icon column on the left gives its room to your chats.
- The **Menu** puts a title on every icon and starts with New thread and your first eight chats. The **lock** stops chat rows and icons lifting or dragging under your finger, and one tap unlocks it when you do want to drag.
- It switches itself on when the screen is a touch screen, a phone button at the foot of the rail switches it off, and bb on a Mac with a mouse or trackpad is exactly as it was. I've used it on my own iPhone Duo and my iPhone, and we've tested it on bb 0.49 and on a clean, standard bb 0.50.1, so tell us what your phone does. Full notes: `docs/releases/1.15.0.md`.

## What's new in 1.14.1

- Google Antigravity can be added to bb as an agent with one script, `extras/antigravity/add-to-bb.sh`, and that's how Gemini 4 Neon runs in a bb chat. It keeps the custom agents you already have, and on our Mac bb didn't need a restart.
- Nothing in the Console or the other plugins changed. The Console's own screens don't offer Antigravity yet, and the command line is the only way we've tested starting a chat on it.
- How to set it up: [INSTALL.md, Google Antigravity](INSTALL.md#google-antigravity-optional). Full notes: `docs/releases/1.14.1.md`.

## What's new in 1.14.0

- Local chats on Claude Code are on by default and not experimental any more, with a tick list for your skills and agents (the Local loadout) and a **Most used** button.
- A smaller and faster start: on a clean, standard bb 0.49 a new chat starts at about 14,600 tokens where 1.13.0 started the same chat at about 25,800, and its first words came after about 72 seconds with the model not in memory, and a long answer no longer gets sent again after five minutes.
- In 1.13.0 a project's own Claude settings could send a Local chat on Claude Code to another address, and 1.14.0 closes that, so a Local chat doesn't read a project's CLAUDE.md any more.
- The two models we test with are under [Main models](INSTALL.md#main-models). Full notes: `docs/releases/1.14.0.md`.

## What's new in 1.13.1

- Fleet now installs from Git on standard bb. In 1.13.0 it stopped with `Could not resolve "@get-bb/plugin-sdk"`, because bb installs a Git plugin without its development packages and Fleet needs the SDK to build.
- If the installer with `--edition pro` stopped on Fleet, run it again, and then choose **Navigation: Rail**, **Thread list: NavAIgate rail** and the NavAIgate theme in **Settings, Appearance** and pick Simple or Pro in Setup, because the second run leaves those alone. If Fleet is already running for you, there's nothing to do.
- Full notes: `docs/releases/1.13.1.md`.

## What's new in 1.13.0

- You can now run a model on your own Mac from the new-chat screen, so you tick **Online or Local on the new-chat screen** in Setup, pick the **Local** orb and a model from Ollama or LM Studio, and the chat goes through opencode and writes its own title on your Mac. A fresh Simple install leaves that box unticked, and if you finished Setup before 1.13 it's ticked after the update, with Online still chosen until you pick Local.
- **Load** and **Unload** sit under the orb with a light that shows what's in memory, and on a Mac with less than 40 GB of memory **Load** doesn't ask LM Studio for the 65,536-token window and tells you why.
- Local chats on the Claude Code harness are experimental and off until you tick them in Setup, and they only take models that can call tools and run with a 65,536-token window, and they start in Accept Edits. To be straight about the speed, the first reply took about 2.5 to 4 minutes on our own bb build, and about 12 minutes in our standard bb 0.49 test with the Mac busy, because the first prompt needed more than 5 minutes to read and a request with no reply after 5 minutes is sent again, so any Mac that needs that long to read it can see the long first reply, and we haven't fixed that yet. Follow-ups in the same sitting took 9 to 32 seconds, and a follow-up after the chat's session had closed took as long as a first reply.
- If opencode runs the chat, your skill list goes into the first prompt, up to 200 skills, so from about 90 skills the Local orb shows a note with your count and an estimated size, and the fix today is to move the skills you don't use out of `~/.claude/skills` and `~/.agents/skills`.
- Chat colours in the sidebar, dropping a chat onto another project's folder, and `/mcp` opening the MCP Manager page (it needs that plugin and it's off until you tick it).
- bb's plugin list still says 0.35.0 for the Console after the update, because bb updates it by commit, and the release number is in `RELEASE_SOURCES.json`.
- Step by step with screenshots: [Local models](https://skyremote.github.io/navaigate-console/local-models.html). Set up and limits: [INSTALL.md, Local models](INSTALL.md#local-models-optional). Full notes: `docs/releases/1.13.0.md`.

## What's new in 1.12.5

- Home has a new Usage card: one sphere of liquid for each subscription (Claude, Codex, Cursor), filled to what is left, or to what is used with the Used switch. A plan read on two machines is one sphere.
- Hover or tap a sphere for its burn rate, which window runs out first at that rate, and every window it has. A subscription in use burns, and the flames grow with the burn rate.
- Full notes: `docs/releases/1.12.5.md`.

## What's new in 1.12.4

- The Stash now only takes chats that are not in a folder. A chat you filed into a folder, or one that works in a folder's directory, stays in that folder however long it sits.
- Chats the Stash had already taken out of folders go back to them once, the first time the Console runs after the update. You can still stash any chat by hand.
- Full notes: `docs/releases/1.12.4.md`.

## What's new in 1.12.3

- The Quota retry tab on a chat no longer shows a blank page. It says when no retry is waiting, explains what BB does at a usage limit, and shows BB's last retry decision for that chat in plain words.
- Full notes: `docs/releases/1.12.3.md`.

## What's new in 1.12.2

- The Console now installs on a clean machine. In 1.12.0 and 1.12.1 a fresh install could stop with "NavAIgate Console: install failed", because two files needed a part of the BB plugin toolkit that a normal install doesn't have. Run the install line again to finish it.
- On one machine without Fleet, the usage card uses the machine name from your profile and no longer lists it a second time as "Unavailable".
- The Daily peak bars stop at 28 pixels wide, so a few days of readings no longer draw big ovals.
- Full notes: `docs/releases/1.12.2.md`.

## What's new in 1.12.1

- The project has a new home: `github.com/skyremote/navaigate-console` (it was `skyremote/bb-overlay`). Every install line in this README, INSTALL.md and the website now uses the new address. The old address still redirects, so an install you made earlier keeps updating without you doing anything, and running the installer again recognises it as ours.
- The product is called the NavAIgate Console. The plugin ids, the saved folders under `~/.config/bb-overlay`, and the guide's name in Settings are unchanged, so nothing on your machine moves.

## What's new in 1.11.0

- **Simple is real:** a separate lightweight package supplies the approved quiet sidebar while BB owns the conversation, files, terminal, diffs and Side Chat. No Workspace backend integrations or background services are created by Simple.
- **Pro stays Pro:** no redesign of the existing Workspace or personal skin. Upgrades retain appearance, tabs, local plugin sources and disabled extras.
- **Guided onboarding for both:** coach marks follow real controls, each step requires an explicit read check, pause/resume is saved and Settings can replay a new run. No videos; polished transitions respect reduced motion.
- **Edition-aware installer:** fresh defaults to Simple, `--edition pro` chooses the established full setup, updates preserve the current edition. Optional plugins are never uninstalled; no automatic re-enabling of disabled helpers.
- Requires BB 0.48 or later. Existing Pro Set up remains separate from the tour and handles optional connections.

## What's new in 1.10.1

- Fresh installs keep navigation icons in the thin rail on the far left, with chats beside them. The workspace no longer registers its old Navigate list, which bb's Automatic setting could choose above the chats.
- The installer explicitly selects `navigation/rail` on bb 0.47 or later, including when it keeps a personal NavAIgate theme. `--no-look` leaves all appearance preferences alone.
- Already installed? Run the installer again, or run `bb settings ui set sidebar.navigationProvider navigation/rail`, then reload bb. In the UI: **Settings → Appearance → Navigation → Rail**. Keep **Thread list → NavAIgate rail**; it is a separate setting.

## What's new in 1.10.0

- **NavMotion Skin**, a new plugin: three moving skins (Dots, Live and Tunnel), a Skin button in the sidebar footer, and Markdown in the chat box with a live Preview tab. The motion runs on the graphics card at your screen's full rate, costs bb's main thread nothing, and stops if your system asks for reduced motion.
- The installer adds it on bb 0.47 or later and leaves your theme as it is. Pick a skin from the Skin button, and pick NavAIgate there to go back.

## What's new in 1.9.0

- **NavMotion Studio** (optional, see above): a dashboard for the navmotion motion-film skill, with project cards, storyboard stills with layout guides, live render progress, covers in three sizes, a video player that seeks, Approve and Request changes that reach the agent, a New page and a Guide. The installer does not add it.

## What's new in 1.7.2

- **Helper Desk**, **Cache Clock** and **Screen Share** each have a page in bb's left rail, so you can open them in one click from anywhere.
  - **Agents** (Helper Desk): every chat with agents running right now, each as its lead card with the agent tree, then the runs that finished in the last day. Click a chat to open it with Helper Desk showing.
  - **Cache clock**: your Claude chats that replied in the last six hours, the ones about to go cold first, each with its countdown, Keep warm and Hand off.
  - **Screen share**: the on/off switch, the preview and your people and company lists, as a full page.
- A new rail page starts under **More** in the rail. To pin it, open **Customise rail** and tick it. The installer doesn't change your rail for you.
- The right-panel tabs from 1.7.1 work as before.

## What's new in 1.7.1

- Every mod now has its own tab in the right panel's **+** menu, next to Helper Desk.
- **Screen share** tab: a big on/off switch, a preview of what gets hidden, and the people and company lists you can edit.
- **Cache clock** tab: a countdown ring, how much is cached, Keep warm with a log of each ping, the cache lifetime switch, and Hand off.
- **Reflect** tab: the rule waiting to be saved, a list of the rules you've saved and where they went, a "Test a sentence" box, and where each save button writes.
- **Mods** hub (part of Helper Desk): one row per mod with its live status, a switch for Screen share and an Open button for each tab.
- Cache clock and Reflect have their own icons on their tabs instead of a lightning bolt.

## What's new in 1.7.0

- Four mods, each its own plugin you can switch off on its own: **Helper Desk**, **Cache Clock**, **Reflect** and **Screen Share** (see [Mods](#mods)). The installer adds them on bb 0.46 or later; `--no-mods` skips them.
- Helper Desk: the lead agent and its sub-agents as a live tree with animated pixel bots, a to-do or batch bar above the chat box, finished agents that clear away, and a History tab per chat.
- Cache Clock: the cache countdown, Keep warm, and a hand-off to a new chat that only happens when you press it.
- Reflect: one-press saving of the rules you give your agents, with no AI involved.
- Screen Share: `/screenshare` hides names, emails, phone numbers and amounts across bb, on every screen at once.

## What's new in 1.6.0

- A chat's sub-agents now fold away under it. A chat with sub-agents starts folded, with a small chevron on its "done/total" chip; click the chip to show or hide them, press Right or Left on the focused row, or right-click the chat for **Show sub-agents** / **Hide sub-agents**. Clicking the title still opens the chat.
- Folded, the chip shows a spinner while a sub-agent works and a red dot when one needs you, and those sub-agents peek out on their own, then fold away again once they finish (unless you opened the chat). Sub-agents of sub-agents follow the same rule.
- Open or folded is remembered per chat and follows you across windows. Right-click the rail for **Expand all** and **Collapse all**. Rows grow in and fold away smoothly, and stay still if your system asks for reduced motion.

## What's new in 1.5.0

- Hover the usage line under the chat box for a moment, or focus it and press Enter, and a usage card opens on the account that chat runs on. Small tabs switch to any other Claude, ChatGPT or Cursor account.
- It shows the session with the time to its reset and a forecast ("On track: about 64% used when the session resets", or "Hits 90% at 20:00, 11 min before it resets"), the weekly windows (including model-specific ones such as Fable), and charts of this session and this week (this month for Cursor) with 75% and 90% marks and a dotted line to the reset. Point at the chart for the time and % of any reading.
- Burn rate over the last 30 minutes, time to the limit and which window resets first, and the three busiest chats by share of tokens. That last part is an estimate, and the card says so: providers do not report usage per chat, so each finished turn's tokens are counted against the account the chat's session uses.
- A background service records each account every 3 minutes from cached readings only, so it never asks the providers for more than bb already does (Cursor every 15 minutes), and keeps two weeks. Forecasts start after a few readings.

## What's new in 1.4.0

- Each chat in the rail now has two lines: its title, then the model and effort it runs on ("Opus · High", or "Codex · GPT-6.1 Sol · High" for other harnesses), how many of its sub-agents have finished ("2/7") and its git branch as a small chip (hidden outside a git repo).
- The mark on the left says what a chat needs: a green tick when it finished and you have not read it, a gold question mark when it waits for an answer, a red mark on an error, a pause mark while a message is queued, and your come-back-later flag. A gold spinner on the right shows it is working.
- Each project has its own colour, a dot on its heading and a bar down its chats. Right-click the heading and choose **Colour** to change it. A **New chat** row sits at the top of the list.
- Prefer the old look? Right-click the rail or a project heading and choose **Compact rows** for one line per chat with the harness and time.
- The harness filter shows each harness as its logo and count, with the name in a tooltip, so nothing is cut short in a narrow sidebar.
- Works on bb 0.46.1: the Navigate row no longer needs a hook bb removed.

## What's new in 1.3.0

- The top of the sidebar takes far less room. bb's navigation (New thread, Search threads, Board, Automations, plugin pages, More) now sits under a **Navigate** row: click it, or press **⌘⇧B**, to fold the list to that one line, and the NOW card, filters and sections move up. It remembers your choice. Right-click the row for **Hide navigation entirely**, and right-click the rail for **Show navigation** to bring it back. The rows are still bb's own, so clicks, the "…" menus, More and reordering work as before.
- Tags are one **Tags** button beside Select, showing "Tags · 2" while a filter is on. It opens a dropdown with every tag, its colour and how many chats carry it. Tick several to see chats with any of them; **Clear**, **New tag…** and **Manage tags** (rename, recolour, delete) are in the same menu. While a filter is on, the active tags show as small chips you can remove.
- The harness filter (All, Claude, Codex, Cursor) is one compact row, with the active one in gold.

## What's new in 1.2.3

- The installer now checks the Projects & Sections you already have. If it's 0.6.20 or later, or it follows a version range (so bb keeps offering 0.6.20 and later as updates), it warns and offers to switch you to 0.6.19, pinned. Your folders are kept, because bb keeps a plugin's data when it is removed. Say yes when it asks, or run it with `--pin-folders` to switch without asking.
- `--help` now works when you run the script from a file, and the checklist lines up.
- [MAINTAINERS.md](MAINTAINERS.md) explains why Projects & Sections is pinned, when to lift the pin, and how to test the installer on a throwaway bb.

## What's new in 1.2.2

- Folders install on standard bb. From 0.6.20 on, Projects & Sections needs VKirill's own build of bb, so the old `^0.6.0` line found nothing it could install. The installer now installs 0.6.19, the last release that runs on standard bb, pinned, and never updates a copy you already have; the install line behind the greyed-out "Move to folder" and the Set up check is pinned to it.
- The installer now updates a workspace and Kanban you installed from the other NavAIgate edition (BB Overlay or the members' edition). Before, it kept them on their old version.
- Set up now has a Companions check on its last step: Projects & Sections, Agent Board, Kanban and Tasks, each shown as installed, turned off or missing, with the line that installs it and a Copy button, plus the one command that installs everything.

## What's new in 1.2.0

- One command now installs everything, including folders and the agent board. `install.sh` installs the workspace, Kanban, Projects & Sections, Agent Board and bb's Tasks, turns on the NavAIgate theme and rail, and prints a checklist. It's safe to run again and never removes anything.
- "Move to folder" no longer disappears when Projects & Sections isn't installed: it shows greyed out with "Install project-folders to use folders", and clicking it copies the install line.

## What's new in 1.1.1

- The licence now welcomes contributions: a public fork is allowed for sending pull requests back here, and [CONTRIBUTING.md](CONTRIBUTING.md) has the terms. It also covers your team: your employees and contractors can use your copy for your organisation's work. Nothing changes in the plugins themselves.

## What's new in 1.1.0

- Runs on bb 0.46. bb 0.46 removed the sidebar-header slot, which left the whole workspace blank on a fresh install of 1.0.1. The NavAIgate sidebar mark now only appears on bb versions that still have that slot.
- Set up saves with any number of keys, from none to all five. Before, entering fewer than five keys failed and lost your name and areas too.
- A tab strip of the chats you have open, with a hover preview (title, state, harness and last activity) and drag to reorder.
- Guide lines in the rail, folders inside folders, and groups that hold whole projects (and other groups), with drag and drop and right-click.
- "Send when sub-agents finish": a message waits until the chat's sub-agents are done, then sends itself. It survives a reload.
- The Claude account chip: which pooled account a chat runs on, the weekly and session use of each, and the failover order.
- Run on and Move to your always-on machine, when it is also a machine of this bb.
- Every chat the plugin starts (Home, Inbox, Calendar, Social, Agents) runs in Full access.
- Background jobs stop at once when the plugin reloads (also in 1.0.1).
- Linux fixes: the Audience cards find Chrome, Chromium, Brave or Edge on Linux (or the browser named in `NAVAIGATE_BROWSER`), the plugin keeps your own PATH so it can find `bb` and `ssh`, and the storage mount path no longer defaults to a macOS-only `/Volumes/`.

## Updating

Run the installer again; it updates everything it installed. Or one at a time:

```sh
bb plugin update navaigate-skin      # the Console
bb plugin update fleet
bb plugin update helper-desk
```

Use `navaigate-simple` or `navaigate-workspace` in place of `navaigate-skin` if you still run a 1.11 core. Updating the Console never changes your Setup choices.

---

Made by [NavAIgate](https://navaigate.dev). "NavAIgate" and the NavAIgate logo are trademarks of NavAIgate GmbH & Co. KG and are not licensed for any other use. See [NOTICE](NOTICE).
