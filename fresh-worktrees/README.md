# Fresh Worktrees

A Paseo plugin that shows when a worktree falls behind its base, and fast-forwards a clean, explicit
local base branch before Paseo branches off it.

The refresh runs inside the Paseo daemon. The behind indicators run in the app.

## Demo

https://github.com/user-attachments/assets/d0687b37-8292-459d-ad28-7960c193195a

## Screenshots

The repository, remote, branch, and workspace are disposable local fixtures. Both PNGs come from
an isolated Paseo test daemon at 2× pixel density. Browser DevTools rewrites local paths and host
labels and verifies that no private organization names remain before capture.

### Behind indicator

![Fresh Worktrees behind indicator](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/fresh-worktrees/docs/images/fresh-worktrees-behind.png)

### Installed plugin

![Fresh Worktrees plugin settings](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/fresh-worktrees/docs/images/fresh-worktrees-settings.png)

## Behavior

### Creating a worktree

Since Paseo 0.20, a worktree with no explicit base, or with a bare branch name such as `main`, is cut
from the remote-tracking branch (`origin/main`), and Paseo fetches that branch first. The plugin
leaves those requests unchanged. A base picked as a local branch (`refs/heads/main`) is used as-is,
so for those the plugin:

1. Resolves the source repository from the request path or Paseo project.
2. Fetches and prunes the branch's remote without interactive prompts.
3. Verifies the branch is checked out and the source checkout is clean, then fast-forwards it to its
   remote-tracking branch.
4. Leaves the workspace request unchanged, so Paseo forks from the updated local branch.

Explicit checkout and change-request workspaces are unchanged, as are repositories without remotes.
A dirty source checkout, a failed fetch or a non-fast-forward update emits a warning and workspace
creation continues from the existing local branch. Concurrent requests for the same target share
one refresh, and updates are serialized per repository.

Fetches have a 60 second limit and end with `SIGTERM`. When the plugin stops, a running fetch is
left to finish instead of being killed mid-pack, which would leave `tmp_pack_*` files behind.

### Behind indicators

About every five minutes (longer on hosts where a check of every workspace takes a while) the plugin compares each workspace's `HEAD` with the base Paseo recorded for it
(for older workspaces without one, the upstream of the source checkout's current branch).

- **Workspace header:** `Behind · N`. Select it to recheck. On phones and narrow windows it is a row
  of the compact workspace menu (`···`), worded as "Worktree is N commits behind its base".
- **Composer pill:** `Behind · N` above the agent composer. Its popover has **Refresh**, which
  fetches the base and recounts, and **Show commits**, which opens the **Behind commits** tab.
- **Behind commits tab:** the newest 50 commits the worktree is missing, one tab per workspace,
  titled with the current count.
- **Sidebar footer:** "Behind base" shows how many workspaces are behind. Its popover lists them and
  offers **Refresh all**, which fetches each source repository, fast-forwards each clean source
  checkout to its upstream (never a dirty or diverged one, which are skipped and reported), then
  rechecks every listed workspace. Worktree branches are not touched, so they stay listed until you
  rebase or merge.
- **Command:** **Refresh behind workspaces** in the Command Center runs Refresh all. Its default
  shortcut is `Mod+Alt+Shift+R`; change it in Settings → Shortcuts.

## Install

Paseo plugins are trusted, unsandboxed code. Review the source before installing it on the daemon
host.

```bash
paseo plugin install npm:@omercnet/paseo-fresh-worktrees
```

The plugin requires Paseo `>=0.20.0` on both the daemon and the app.

## Develop

```bash
bun install
bun run typecheck
bun run test
```
