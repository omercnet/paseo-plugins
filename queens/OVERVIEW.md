Queens is a logic puzzle you can play while agents work. Place one queen in every row, column and colored region, with no two queens touching, even diagonally. It adds a **Queens** sidebar surface and Command Center entries, plus a **Queens** pill above each agent's composer that opens a playable popover (a sheet on mobile).

## Setup and network

Requires Paseo >=0.20.0 for both the daemon and the app, and the package declares Node 24 or later for the daemon host. Paseo asks you to approve the plugin once per host before its code runs.

Puzzle data is fetched from a revision-pinned GitHub Gist on `gist.githubusercontent.com`. The daemon downloads only the size and difficulty you open, verifies it against a SHA-256 digest and keeps it for the session. The first open of each puzzle group needs network access. The fetched content is puzzle data, not code.

Progress, hint use and completion records are saved in host-scoped plugin settings, so the sidebar surface and the composer game share one saved game.

## Shortcuts

**Mod+Alt+Q** opens Queens. While a game is open, **N** goes to the next puzzle, **H** gives a hint and **U** undoes the last move. Change them in Settings → Shortcuts.
