# Queens

A cross-platform Queens logic game for Paseo. Play from the global sidebar or open the compact composer mini-game while agents work in the background.

## Demo

https://github.com/user-attachments/assets/f6b55c27-9608-4d08-b91f-f7e3562f217f

## Screenshots

These screenshots use synthetic workspace and agent names on an isolated Paseo daemon.

### Full game

![Queens full game with an 8×8 puzzle](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/queens/docs/images/queens-wide.png)

### Compact 14×14 board

![Queens compact layout with a 14×14 hard puzzle](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/queens/docs/images/queens-compact.png)

### Composer mini-game

![Queens composer pill and playable popover](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/queens/docs/images/queens-composer.png)

## What it does

- Provides a global **Queens** sidebar surface and Command Center entries to open Queens and go to the next puzzle.
- Opens a linkable screen with a `puzzle` parameter and a puzzle-specific title. The screen keeps the old `queens` sidebar ID, so saved links remain valid.
- The 0.11 sidebar shows the current attempt's solved status and distinct unassisted puzzle completion records. Only the first 256 records are kept, so the count stops growing there. Resetting an attempt clears its solved status without removing completion records.
- On web, press the Queens sidebar row and copy the screen URL to link the current puzzle; the screen keeps that title and URL while you play on, and a reload returns to the linked puzzle. A link such as `param.puzzle=queens-8x8-hard-13` selects its size, difficulty, and puzzle after reload. Missing or malformed parameters open the saved game; unavailable puzzle IDs show an error with Try again and Open saved puzzle.
- Adds a **Queens** pill above the composer of every open agent tab.
- Opens a playable anchored popover on wide layouts and a compact sheet on mobile.
- Supports 5×5 through 14×14 boards at Beginner, Easy, Medium, and Hard levels.
- Stores progress, completion records, selected size, and difficulty in host-scoped settings.
- Shares progress and undo history between the full surface and composer mini-game.
- Shows the number of running agents with their provider icons, and notifies you when they all become idle. Agents in background workspaces count; hidden helper agents (Paseo 0.16 background agents) do not.

## How to play

Place exactly one queen in every row, column, and colored region. Queens may not touch, including diagonally.

- Tap or click once to place or remove an X.
- Double-tap or double-click to place or remove a queen.
- Drag from an empty square to mark multiple Xs.
- Drag from an X to erase multiple Xs.
- Use **Hint**, **Undo**, and **Reset** when needed.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Mod+Alt+Q | Open Queens |
| N | Next puzzle |
| H | Hint |
| U | Undo |

N, H and U work only while a Queens game is open in the screen or the composer popover. Change any of them in **Settings → Shortcuts**. Mod is Cmd on macOS and Ctrl elsewhere.

## Puzzle catalog

The catalog contains 97,184 curated puzzles across 40 size and difficulty combinations. Puzzle layouts, classifications, and solutions are sourced from the public [Queens Ultimate](https://queensultimate.com/) puzzle corpus.

The compact groups live in an unlisted, revision-pinned [GitHub Gist](https://gist.github.com/omercnet/652af12e2640979ba7fb5dc5adddde42). The Paseo daemon fetches only the selected group, verifies its SHA-256 digest, and caches it for the session. Opening a size and difficulty for the first time therefore requires network access to `gist.githubusercontent.com`.

The importer validates every public index and source chunk, then writes the 40 upload payloads and a manifest to `/tmp/queens-curated-gist` by default:

```bash
npm run import:puzzles
```

After uploading those files to an unlisted Gist, regenerate the pinned runtime manifest with the immutable Gist revision:

```bash
QUEENS_GIST_ID=<gist-id> \
QUEENS_GIST_REVISION=<revision-sha> \
npm run import:puzzles
```

## Install

Install the published npm package on the daemon host:

```bash
paseo plugin install npm:@omercnet/paseo-queens
```

Update an npm installation:

```bash
paseo plugin update queens --check
paseo plugin update queens
```

Paseo asks you to approve the plugin once per host before its code runs. Then open **Queens** from the sidebar or Command Center, or press the **Queens** pill above any agent's composer for the mini-game.

## Develop

Use an isolated Paseo home and explicit host. Never reload this development checkout against your default daemon.

```bash
bun install
bun run check
bun run typecheck
bun run test

paseo daemon config set daemon.listen 127.0.0.1:6802 --home /tmp/queens-dev
paseo daemon config set daemon.relay.enabled false --home /tmp/queens-dev
paseo daemon config set features.webUi.enabled true --home /tmp/queens-dev
paseo daemon config set pluginsEnabled true --home /tmp/queens-dev
paseo daemon start --home /tmp/queens-dev
paseo plugin install "$PWD" --host 127.0.0.1:6802
```

Release Please owns package versions, changelog generation, component tags, and GitHub releases.

## Requirements

- Paseo daemon and app `>=0.20.0`
- Plugins enabled on the target daemon
- React Native-compatible Paseo client on web, desktop, iOS, or Android

## License

MIT. See [LICENSE](./LICENSE).
