# PR Radar

A Paseo plugin that turns pull requests linked to active workspaces into a viewer-aware delivery queue.

PR Radar combines Paseo workspace and agent state with pull request checks, review status, mergeability, and the current GitHub user's relationship to each pull request. It answers which deliverables need you, which are already being handled, and which are waiting elsewhere.

## Demo

https://github.com/user-attachments/assets/ce0b4d61-59ce-49cf-881e-132db58d3038

## Screenshots

Repository, pull request, workspace, and agent names are rewritten to synthetic values in browser
DevTools before capture. Both PNGs come from an isolated Paseo test daemon at 2× pixel density.

### Wide dashboard

![PR Radar wide dashboard](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/pr-radar/docs/images/pr-radar-github-inbox-wide.png)

### Compact dashboard

![PR Radar compact dashboard](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/pr-radar/docs/images/pr-radar-github-inbox-compact.png)

## What it shows

- Needs you: authored blockers and review requests whose checks have completed.
- Being handled: actionable work with an active Paseo agent.
- Waiting externally: running checks, pending reviews, repository requirements, and external-author work.
- Ready: authored pull requests that are mergeable with settled checks and reviews.
- Viewer labels: `YOURS`, `REVIEW`, and `EXTERNAL`.
- Working-directory tags: `CWD-WORKTREE`, `CWD-BASE`, and `CWD-TBD` (shown on rows and maintained as Paseo workspace/agent labels).
- Draft PRs (DPRs): displayed in a separate collapsible section below regular pull requests.
- Issues tab: switch between `Pull Requests` and `Issues` (authored by you, assigned to you, or in your owned repos) with the same `Start New Agent`, `Open Existing Agent`, `CWD-*` tags, `Copy link`, and `Open Issue` workflow.
- Action cluster on every PR:
  - `Open issues (N)`: opens all linked/closing GitHub issues in your browser when present.
  - `Start New Agent`: available on every PR (orange when a local checkout/worktree exists, brown when `CWD-TBD` and a clone or directory pick is needed). Opens an interactive directory/worktree chooser (supporting incremental typing, GUI selection, `CWD-WORKTREE` vs `CWD-BASE`, and one-click clone + worktree creation), or launches immediately when configured in Settings.
  - `Open Existing Agent`: opens the agent's workspace with a **Pull request** tab for the PR (title, bucket, checks, review and merge state) and the agent's chat beside it. Falls back to opening the agent when this client does not know the workspace yet.
  - `Ask agent` on an idle agent. On a running agent, `Steer agent` adds the request to its current turn and `Queue for agent` sends it after that turn ends.
  - `Open workspace` (opens the workspace on the PR's tab) / `Copy link` / `Open PR`.
- Settings (`PR Radar settings`): configure `sourceCodeDir` (default `~/src`), `defaultCwdMode` (`CWD-WORKTREE` or `CWD-BASE`), `autoLaunchMode` (`prompt`, `existing_only`, or `existing_or_clone`), default agent launch options (profile, provider, model, effort, mode, context mode), and an optional absolute/`~/` routing script path (copy `examples/pr-radar-route.py`, a small example of the stdin/stdout contract, to e.g. `~/.config/pr-radar/route.py` and edit it). The script path and `sourceCodeDir` are read from the saved settings on the server, never from the request. The script must be an executable regular file owned by you or root, in directories that group and others cannot write (a sticky directory such as `/tmp` is fine). Symbolic links on the configured path are checked hop by hop: each link must be owned by you or root, and the directory holding it and that directory's parents must not be writable by group or others. The check reads owners and the classic permission bits only: it does not read macOS extended ACLs (or POSIX ACLs on Linux), so an ACL that grants another user write access to the script or one of its directories is not detected. Review `ls -le` output for such entries yourself. The script runs with a minimal environment and a fixed `PATH` (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, not the daemon's), so an interpreter named with `#!/usr/bin/env` is found only there (a directory in that list is dropped if another user owns it, or if group or others can write it or one of its parents. Homebrew leaves `/opt/homebrew/bin` writable by the `admin` group on many Macs, so `#!/usr/bin/env python3` then finds the root-owned `/usr/bin/python3`. To use Homebrew's interpreter, run `chmod go-w` on `/opt/homebrew/bin` and on any parent that group or others can write; that restores the PATH entry but does not check the interpreter it links to (for example under `Cellar`). A `#!/opt/homebrew/bin/python3` line also works but skips this check: any `admin` member could replace that interpreter); name any other tool by absolute path. If none of those directories passes the check the script is not run and the launch window shows the error. The script's working directory is `/`, not the daemon's, so it should open files by absolute path. The interpreter a `#!` line names is not itself checked. It has a 30 second timeout (time spent waiting for an earlier call counts against it) a 1 MiB output cap, and a 1 MiB cap on the input it is sent (PR text is written by others; an oversize payload is refused and the script is not run, and the launch then goes ahead without routing). One script runs at a time: up to two more calls wait their turn, and further calls are refused while they wait (not on Windows). Its whole process group is killed as soon as the script exits, so a background process it starts does not outlive it unless it detaches itself (`setsid`). When Paseo stops, reloads or disables the plugin, the plugin's cleanup ends a script that is still running (SIGTERM, then SIGKILL after one second) and refuses calls still waiting; the script runs in its own process group, so stopping the plugin process alone would not reach it. A daemon that is killed outright (SIGKILL, a crash) never runs the cleanup, and the script then keeps running until it ends by itself, because nothing is left to time it out. It may set only the `default`, `plan`, `acceptEdits` and `read-only` permission modes and the `contextMode` option; other values are ignored and the launch notice says so. A profile it names is ignored too when that profile sets another permission mode, option or feature value. Directories outside `sourceCodeDir` are refused for clones, checkouts and worktrees. These checks are defense in depth against crafted requests, not a privilege boundary: the settings are the trust source, but any Paseo client can write them.
- GitHub settings: `notifyNeedsYou` (off by default) and `githubHost` (empty by default; see [Notifications](#notifications) and [GitHub Enterprise and login](#github-enterprise-and-login)).
- Checkout backend: `checkoutBackend` (`legacy` by default, or `paseo`). With `paseo`, Start New Agent in `CWD-WORKTREE` lets Paseo create the worktree through `workspaces.create` (PR rows check out the pull request; issue rows get a `pr-radar/<owner>/<repo>/issue-N` branch). PR Radar resolves the base checkout as before, marks the new workspace with `pr-radar.item` metadata only after its directory exists and, for PR rows, its `HEAD` matches the PR head, and reuses that workspace on the next launch of the same row instead of creating a second one. A PR launch is refused when `gh` resolves the base checkout to a different repository (for example a fork picked by `gh repo set-default`), and a newly created PR workspace whose `HEAD` is not the PR head is archived again. Local branches are never deleted on failure: a branch left behind by a failed `worktree.create.after` hook is left in place and named in the error, because another branch created at the same time cannot be told apart from it. The PR head is looked up on `github.com` regardless of `GH_HOST`, and if the workspace list cannot be read to the end, the launch fails instead of creating a possible duplicate. A reused PR workspace is not refreshed; the launch warns when it is not at the PR head. `CWD-BASE` and existing `pr-radar/pr-N` worktrees are unchanged, and `legacy` keeps the current behavior.

#### Routing script labels

A routing script may return `"labels": {"key": "value"}`, and PR Radar puts them on the agent it launches (next to its own `pr-radar.cwd`). The script reads PR text on stdin, so its labels are untrusted and are checked as a whole:

- **Namespaced by default.** A label key is stored as `pr-radar.route.<key>` (`{"kind": "external-review"}` becomes `pr-radar.route.kind=external-review`). The namespaced key must still fit the 128 character key limit.
- **Allowed label prefixes** (setting `routingLabelPrefixes`, empty by default; separated by commas, ASCII spaces, tabs or line breaks, for example `ade.kind` or `ade.`; any other character, such as a no-break space, a byte order mark or an ideographic space, stays inside its entry and makes it malformed, so it can never split one entry into two valid ones). **An empty list protects nothing**: with no prefix, every script label is namespaced and no label counts as a downgrade label. A key that a prefix admits keeps its own name. Everything else stays namespaced. A prefix admits a key that equals it, a key that continues it with `.` or `/` (`ade.kind` admits `ade.kind` and `ade.kind.x`, not `ade.kinder`; `team` admits `team/x`, not `teamx`), and every key under a prefix that itself ends in `.` or `/` (`ade.` admits `ade.anything`). That can include keys other tools treat as control labels, so list the narrowest prefix you trust (`ade.kind` does not admit `ade.lead`) rather than a whole family (`ade.`) unless every key under it is safe for a script to set. A prefix never admits a reserved key, and a prefix that is a root of or extends `pr-radar` or `paseo` (`p`, `paseo-`, `pr-radar/`) or a malformed entry voids the whole setting, so every script label then stays namespaced.
- **Always reserved:** `pr-radar`, `pr-radar.*` (including `pr-radar.cwd`, which PR Radar sets itself, and `pr-radar.route.*`, which only PR Radar writes), `paseo` and `paseo.*`, compared without regard to case. A script cannot set them; naming one is an invalid label.
- **Limits:** at most 16 script labels (PR Radar adds `pr-radar.cwd`, so an agent carries up to 17), keys of letters, digits and `. _ / -` that start with a letter or digit, trimmed non-empty string values of at most 128 characters. A set with more than 64 keys is refused outright. Control characters (Unicode `Cc`), invisible or direction-changing format characters (`Cf`: zero-width characters, bidi overrides and isolates such as U+202A to U+202E and U+2066 to U+2069, the byte order mark), other default-ignorable characters (fillers, variation selectors), line and paragraph separators and lone surrogates are refused in keys and values. Notices quote the rejected keys and list the first five with `and N more`; the Start New Agent window lists every rejected key. Two keys that become the same label (for example after trimming) are both refused.
- **All or nothing, never silent.** If any label is invalid, no label is applied and the launch is blocked on both paths. The start-agent modal shows each rejected key with its reason and disables **Start New Agent**; auto-launch starts nothing and shows the same notice. A label set the script returns therefore either applies or stops the launch. This covers the labels only: if the script itself fails (error, timeout, oversized output, or a result with another invalid field), the modal shows the error and can still launch with your own choices, and auto-launch uses PR Radar defaults, so the script's labels are absent in that case.
- **Temporary fallback rules** (setting `routingLabelFallbacks`, empty by default; add them in the routing script section of the settings). A rule is `{ repository: "owner/name" | "*", until: <ISO-8601 time with a zone>, note?: string }`. While a rule that matches the repository has not expired, a launch with invalid script labels goes ahead without any script label (all or nothing still holds) and shows a warning that names each rejected key and the rule. A rule must end within 7 days: a later one is refused when added, and one already stored with a later end is ignored until its end is within 7 days of the current time, then applies for those last days (the settings show it as ignored until then). A rule whose date does not exist (such as 2026-11-31) is refused when added and never applies. A rule note cannot hold control or invisible characters; any stored rule that fails validation (including an unsafe or over-long note or malformed repository) is dropped on load (fail closed). Expired rules show as expired in the settings. Use a rule to keep working while you fix the script, then remove it. **Upgrading from a release that stored rules before settings version 3 drops them** (any document older than version 3 is stripped of `routingLabelFallbacks` on load, so a rule an intermediate release retired cannot come back after a skipped upgrade); add a rule again if you still need it. **A rule never drops a downgrade label.** A downgrade label is one an Allowed label prefix trusts to keep its own name (for example `ade.kind=external-review`). With an empty Allowed label prefixes list no label is trusted that way, so nothing counts as a downgrade label and a rule may skip every script label (they are all namespaced `pr-radar.route.*`, which means nothing to other tools). If any key the script returned, valid or not, is admitted by a prefix (compared without regard to case, with invisible and compatibility characters normalized away on both the prefix and the key, and reading the prefix setting entry by entry even when one entry voids it), or if any Allowed label prefix is malformed (a look-alike letter, say, which no key can be matched against), or if the script's labels are not a key and value object while a prefix is set, the rule does not apply and the launch stays blocked, on both paths, with a message naming the label. Namespaced `pr-radar.route.*` labels mean nothing to other tools, so the rule may still skip those.

  **What the never-drop guarantee covers.** It covers fallback rules only. It does not cover a routing script that fails: when the script itself errors, times out or prints output PR Radar cannot read, the modal shows the error and still lets you launch, and auto-launch uses PR Radar defaults, both without any script labels, so a downgrade label can be missing. That behavior comes from the routing labels feature and is a separate follow-up. If you rely on a downgrade label, make the script exit cleanly on every input.

  **Whose clock decides.** A rule's end time and the seven day cap are read from the clock of the device that starts the launch, not the host's. The host does not check them. A device with a wrong clock can keep an expired rule alive or end one early, so keep device clocks synced. The Start New Agent window follows the rule as it ends while open, and the launch checks again when you press Start.

When PR Radar checks out or fetches a repository, it runs `git` with a hardened environment: `~/.gitconfig` and the system git config are ignored, repository hooks, filters, credential helpers and transport helpers are neutralized, and GitHub credentials come only from the `gh` CLI (never from git's environment). Network proxies must be provided through the environment (`HTTPS_PROXY`/`http_proxy`/`NO_PROXY` and friends), not through git config.
- Linked workspaces and agents include those in background workspaces. Helpers, meaning background
  agents that Paseo hides from tabs, lists and attention, never appear on a row. They also do not
  count toward its active agents, attention, permission state or the sidebar count.

Paseo supplies normalized workspace pull request status. A daemon-side plugin handler uses the authenticated `gh` CLI to distinguish authored pull requests from review requests. If viewer lookup fails, PR Radar falls back conservatively and does not claim that a row needs the user.

## Sorting

The Sort row applies after the current filters and search. **Needs attention first** is the default:
bucket order, then oldest activity first. **Mergeable first** puts Ready rows first, newest activity
first, then the remaining buckets. **Recently updated** and **Oldest first** order by activity, not
creation time. **Repository** orders by repository name, then PR number.

Activity ties use ascending titles; fully tied rows keep their input order. Missing or invalid
activity times count as the epoch, so they sort first in oldest-first orders and last in newest-first
orders. Sort selection stays local to the open screen and resets on reload, like search and the
time window.

On web, Tab enters the group at the selected option and Tab or Shift+Tab leaves it. Space selects
the focused option. Arrow keys select and focus the next or previous option, wrapping at either end.

## Sidebar row

The sidebar row shows a "needs you" count; pressing the count opens a popover of those pull requests. Pressing one opens PR Radar focused on it (`param.pr`), and the needs-you link filters the queue (`param.filter`), so both survive reload and can be linked. A trailing `+` marks a count that may be incomplete: viewer lookup failed, a pagination or inbox cap was hit, or workspace status was unavailable.

## Workspace rows and agent chats

Each workspace row in the sidebar shows the most urgent PR Radar bucket of its pull requests (`Needs you`, `Ready`, `Being handled` or `Waiting externally`). Hide it from the sidebar's **Show** menu. An agent chat whose workspace has a linked pull request ends with a line showing the PR, its bucket, reason and checks; pressing it opens the PR in PR Radar.

## Notifications

With `notifyNeedsYou` turned on (it is off by default), the daemon sends a notification when a pull request starts to need you: a review request whose checks have finished, or a merge conflict, failing checks or requested changes on your own pull request. It compares each 30-day refresh with the last one, so a PR notifies once per reason, and nothing is sent on the first refresh after install or upgrade. GitHub facts alone decide this, so a blocker an agent is already fixing still notifies. While notifications are on, the 30-day window keeps refreshing every 2 minutes even with no app open. Tapping a notification opens the PR's agent when it has one, otherwise the PR in PR Radar.

## Keyboard shortcuts

| Action | Keys | Where |
| --- | --- | --- |
| Open PR Radar | `Mod+Alt+R` | Anywhere |
| Refresh | `R` | PR Radar |
| Next / previous PR that needs you | `J` / `K` | PR Radar |
| Mark updates seen | `Shift+M` | PR Radar |

`Mod` is Cmd on macOS and Ctrl elsewhere. Change them in Settings > Shortcuts.

## GitHub Enterprise and login

Set `githubHost` (for example `github.example.com`) to send PR Radar's viewer lookups to that host; it is passed to `gh` as `GH_HOST`. Launching an agent for a pull request is refused while a host other than github.com is set, because checkouts and clones use github.com only. When the `gh` login for the host is missing or expired, the radar says so and names the `gh auth login --hostname <host>` command to run on the Paseo host, instead of showing an empty queue.

## Install

Install the published package on the daemon host:

```bash
paseo plugin install npm:@omercnet/paseo-pr-radar
```

Update an npm installation to the latest published release:

```bash
paseo plugin update pr-radar
```

The npm install and update flow requires Paseo `>=0.20.3` (daemon and app) with npm available on the daemon host.


The daemon must have plugins enabled and `gh` authenticated for GitHub viewer-aware triage.

## Develop

```bash
bun install
bun run check
bun run test
bun run test:coverage
bun run typecheck
```

Release Please maintains the version, changelog, component tag, and GitHub release from
Conventional Commits in the monorepo.

The manifest requires Paseo `>=0.20.3` for both the daemon and the app (`requirements.app`): chat footer items arrive in 0.20.3, and actions, workspace row badges and the workspace layout API in earlier 0.19 and 0.20 releases. Development uses the 0.21 CLI, client, plugin SDK, and protocol packages together from the workspace catalog. React `19.1` and React Native `0.81` match the versions supplied by the plugin host.
