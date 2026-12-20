Fresh Worktrees tells you when a worktree has fallen behind its base, and keeps an explicit local base branch current before Paseo branches off it.

Since Paseo 0.20, a new worktree without an explicit base, or with a bare branch name such as `main`, is cut from the remote-tracking branch, and Paseo fetches that branch first. The plugin leaves those requests alone. When you pick a local branch as the base (`refs/heads/main`), Paseo uses it as-is, so the plugin runs `git fetch --prune` and fast-forwards that branch with `git merge --ff-only`. It does this only when the branch is checked out in the source checkout and the checkout has no uncommitted changes. A dirty checkout, a failed fetch or a non-fast-forward gets a warning, and the workspace is created from the existing branch.

About every five minutes, and less often on hosts with many worktrees, it compares each worktree's `HEAD` with the base Paseo recorded for it and shows `Behind · N` in the workspace header and as a pill above the agent composer. The pill's popover can refresh the count and open a **Behind commits** tab that lists the commits the worktree is missing. A sidebar footer row lists every behind workspace and offers **Refresh all**, also available as the **Refresh behind workspaces** command and the `Mod+Alt+Shift+R` shortcut. It fetches each source repository and fast-forwards each clean source checkout, skipping dirty or diverged ones. It never modifies worktree branches.

Fetches run up to 60 seconds and are never cut short mid-pack when the plugin stops, so they do not leave `tmp_pack_*` files behind.

Setup: `git` on the daemon host. The plugin runs `git` there with the daemon's environment and contacts the repository's remote on each fetch. Requires Paseo >=0.20.0.
