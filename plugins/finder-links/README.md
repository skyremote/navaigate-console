# Finder Links

Part of [NavAIgate Console](https://github.com/skyremote/navaigate-console) by [NavAIgate](https://navaigate.dev). Install, set-up and licence details are in the repository's main README.

Click a file or folder path in an agent's reply to show it in Finder. Paths only become clickable once the mod has checked that they exist.

## What you get

- A path in inline code (absolute, `~/`, or a name relative to a folder mentioned earlier in the chat) gets a dotted underline. Click it and Finder opens on your Mac with the file selected, or the folder open in its own window.
- bb's own file links open Finder too, including links bb pointed at the wrong folder (bb guesses the project root). Option-click a bb file link to open bb's preview instead.
- Folders named earlier carry across the whole chat, so a later reply can name just a file. A shortened name (`..._v4_core.png`, or `v4_core.png` for `Deck_v4_core.png`) finds the one real file that ends that way.
- Files the agent wrote into the chat's own storage (previews and artefacts) are found as well.
- Finder opens on the Mac running bb, including when you view bb remotely in a browser.
- Drag across a path to copy it as before. Only a plain click opens it.

## Install and settings

- Needs bb 0.46 or later on macOS (it uses Finder). Install from the Console release or from this folder with `bb plugin install .`.
- Works with no setup.
- Optional setting **Mirror folders** (`mirrors`, empty by default): one pair per line, `folder = other folder`, for example `~/Local copy = /Volumes/Share`. A path missing under one side is tried under the other, handy when you keep a local copy of a network share. Set it with `bb plugin config finder-links`.

## How it works

The frontend reads the paths in each reply and asks the plugin's server which exist; nothing else is marked. Relative names are tried against folders mentioned earlier in the chat (newest first), then the chat's working folder, then the chat's own storage, each also under its mirror. Every check gives up after 1.5 seconds, so an unreachable share never freezes the chat. Nothing leaves your machine.

## Develop

`npm ci`, `npm run check`, `npm test`, `bb plugin build && bb plugin install "$PWD" --yes`.
