# Add MCP

An **Add MCP** page in bb's left sidebar. Add an MCP server once and every new
Claude Code and Codex chat on this Mac can use it. bb itself has no MCP
settings: each AI reads its own config, so this page writes to both.

Part of [NavAIgate Console](https://github.com/skyremote/navaigate-console) by [NavAIgate](https://navaigate.dev). Install, set-up and licence details are in the repository's main README.

## Install and set up

- Needs bb 0.49 or later. Install from the Console release or from this folder with `bb plugin install .`.
- Needs the AIs you want to add to: the `claude` command (Claude Code) and/or the `codex` command (Codex) installed on the Mac running bb. The page finds them on your PATH and in the usual install folders (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`); an AI that is not installed is reported and skipped.
- No settings and no account. Keys you paste go straight into Claude's and Codex's own config files on this Mac; the plugin never stores them.
- Optional: the "Needs authentication" hint links to the inventory page of the community **MCP Manager** plugin (`https://github.com/sankalpaacharya/bb-mcp-manager`), where an MCP that signs in with OAuth can be re-authenticated. Without that plugin, sign in with `claude mcp` in a terminal instead.

## How to use it

- **Link or command:** type a name, then paste the MCP's link
  (`https://...`) or the command that starts it (`npx -y ...`). Optional
  headers (`Authorization: Bearer ...`) for a link, or keys (`API_KEY=...`)
  for a command.
- **Paste a setup:** paste the JSON from the MCP's docs (`mcpServers`,
  `servers`, or a bare `"name": {...}` fragment) or a `claude mcp add ...`
  line. Several servers in one paste are all added.
- Before you add it, the page shows what will be saved. For a command it
  shows the program and every argument exactly as they will run (so a pasted
  `bash -c "curl ... | sh"` is in plain sight); for a link, the host. Keys and
  headers are listed by name only; their values are never shown.
- Tick Claude chats, Codex chats or both, then **Add MCP**. The page shows
  what was saved and Claude's live status. If it says "Needs authentication",
  sign in from the MCP inventory page (Re-authenticate).
- Open chats do not see a new MCP. Start a new chat.

## What it does under the hood

- Claude: `claude mcp add-json --scope user <name> -` (settings in `~/.claude.json`).
- Codex: `codex mcp add` (settings in `~/.codex/config.toml`). Codex has no
  flag for HTTP headers, so for a link with headers the page appends a
  `[mcp_servers.<name>]` block after backing the file up as
  `config.toml.bak-add-mcp-<time>`, then asks Codex to read it. If Codex
  cannot, the file is put back exactly as it was (or removed again if there
  was none before). Either way the backup is deleted afterwards, because it
  can hold other servers' header secrets. Codex cannot use SSE servers, so
  those are skipped for Codex.
- It never overwrites an MCP that already exists under the same name.
- Recent results (names, link hosts, commands with their arguments, and
  outcomes; never key or header values) are kept in the plugin's own storage;
  Clear empties them. A secret typed straight into a command's arguments,
  rather than as a key, is kept there too, so prefer keys for secrets.

## Develop

```bash
npm ci
npm test          # parser tests (node --test)
npm run check     # tsc
bb plugin build && bb plugin reload add-mcp
```
