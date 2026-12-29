# Paseo OMP plugin

Community OMP integration for Paseo. Agents run on Paseo's bundled `omp` provider and on the `omp-<profile>` providers the plugin adds for named OMP profiles; the plugin adds configuration tabs, composer pills and timeline cards for them. Upgrading from 5.x: see [Upgrading to 6.0](#upgrading-to-60).

> **Stable:** see [Support](SUPPORT.md) for supported versions and known limitations, and review release notes for any migration requirements before upgrading.

## Demo

https://github.com/user-attachments/assets/6d7eff94-cd63-43e1-83ad-642b1b8f75b4

## Screenshots

Both PNGs come from the plugin's isolated Paseo development daemon at 2× pixel density. Browser
DevTools rewrites local filesystem paths and verifies that no private organization names remain
before capture.

### Native plugin manager

![OMP native plugin manager](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-omp/docs/images/plugin-manager.png)

### Typed OMP configuration

![OMP typed configuration editor](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-omp/docs/images/workspace-settings.png)

## Quick start

Requirements: Paseo `>=0.20.3` on the daemon and `>=0.20.0` in each app, Node.js 22.18 or newer on the daemon host (Paseo itself needs 22.16 or newer), and OMP `18.1.15` or newer. The app asks once per host before it runs plugin code; approve it to load the OMP UI, or turn the prompt off in General settings.

```bash
paseo plugin install npm:@omercnet/paseo-omp@<version>
paseo plugin ls paseo-omp
```

Open the **OMP** sidebar to set the session limit and Subagent controls, choose which composer pills appear, browse and edit native scalar settings, manage OMP-native plugins, verify runtime health, and generate a bounded support report under **Help**. The same tabs, including Accounts, MCPs, and Composer, are available in the workspace OMP panel, which adds a workspace-only Security tab. Then create an agent and select **OMP**, or **OMP · <profile>** for a named profile. Its optional **MCP** composer control runs OMP-native management commands in the current session; setup questions and authorization stay in that chat timeline, where OAuth can open in a Paseo Browser tab of the workspace (desktop app only) or on the current device. While OMP subagents run, a row under each `task` card in the conversation lists them; turn on **Subagent controls** in the **Overview** tab to steer or stop one of them (OMP 18.4.9 or newer, not on Windows, see [GAPS](docs/omp-feature-research/GAPS.md#gap-1-no-live-omp-commands-from-the-built-in-provider)). Composer pill preferences are shared by clients connected to the same host; normal use requires no other plugin-specific settings.

Open the **Accounts** tab of the **OMP** sidebar to see the logins in OMP's own credential store with their usage, banked resets and purchased Codex credits, add a login through OMP's own sign-in, sign one out, spend a banked reset, and steer OMP's balancing: prefer a login, keep part of its quota in reserve, and set what OMP does at a limit. Each login shows plan and organization badges from its usage report, such as **Business**, **Pro Lite**, **Personal** or an organization name, and the label drops OMP's parenthesized organization once a badge shows it. Steering is written to OMP's own config. See [OMP accounts](docs/configuration.md#omp-accounts).

The quota popover groups recorded limits by provider and OMP account, showing an available recorded email or, when absent, the Copilot account ID (GitHub username) across that account's windows. Duplicate and unnamed accounts receive numbers in opaque account-key order, so changing usage does not swap their numbers; accounts are still displayed by highest usage. Duplicate-name suffixes stay visible when long emails truncate, and a lone unnamed account needs no heading. Copilot accounts also show **GitHub** or **GHE · host**, using the enterprise URL in OMP's recorded account key; unrecognized keys show neither. Badges beside each account name show the plan (such as **Business** or **Pro Lite**) and organization name from OMP's cached usage report for that account; an Anthropic organization named after the account's email shows as **Personal**, and accounts without a cached plan or organization show no badge. Only a server-side SHA-256 hash of the account key reaches the client. **CURRENT PROVIDER** identifies the session's provider, not its active account; it is the part of the agent's `<provider>/<model>` id before the slash. Provider summary percentages show the highest recorded usage across that provider's accounts. Reset countdowns a day or more away show days and hours, such as **resets 14d 21h**.

Open the **MCPs** tab of the **OMP** sidebar to list the MCP servers OMP connects to, add one by URL or command, test, enable, disable or remove it, and sign a remote server in through your browser, like **Accounts** does for logins. See [OMP MCP servers](docs/configuration.md#omp-mcp-servers).

- [Install, update, rollback, and local development](docs/installation.md)
- [Configuration](docs/configuration.md)
- [Compatibility, limitations, and support](SUPPORT.md)
- [Tests and release verification](TESTING.md)
- [OMP feature research, decisions and known gaps](docs/omp-feature-research/README.md)
- [Release checklist](docs/release-checklist.md)

The plugin uses public Paseo 0.20 client contracts. It registers no provider of its own: it works on Paseo's bundled `omp` provider and on every provider that extends it.

## Upgrading to 6.0

6.0 removes the plugin's own `omp-plugin` and `omp-plugin-<profile>` providers. The first time a connected app loads the plugin's OMP views or pills, the plugin makes one change to the Paseo config:

- It turns on the bundled `omp` provider, which Paseo ships turned off. It does this once: it records it in `<PASEO_HOME>/plugin-data/paseo-omp/provider-state.json` and never turns `omp` back on after you turn it off.
- It adds an `omp-<profile>` provider for each named profile, as described in [Named OMP profiles](#named-omp-profiles).
- It removes the `omp-plugin` and `omp-plugin-<profile>` provider entries, and points agent profiles and metadata generation that used them at `omp` or at the provider of that profile, using the same id it gives the profile (`omp-plugin-team.prod` becomes `omp-team-prod`). Their `omp:model:…` model ids are dropped, so they use the default model until you pick one again, and of their launch options only the role models (`smolModel`, `slowModel`, `planModel`), `sessionDir` and `rpcTimeoutMs` are kept.
- An `omp-plugin-<profile>` reference whose profile is gone, or whose profile has no provider the plugin made, is left exactly as it is, provider entry included, and reported as a conflict. Point it at another provider yourself, or recreate the profile.

Some things are not migrated:

- Saved agents on `omp-plugin` or `omp-plugin-<profile>` keep that provider and can no longer run. Their OMP session files are unchanged, so import each session again on `omp` or `omp-<profile>`, for example `paseo import <session-id> --provider omp-work --cwd <project>`. The session id is the part after `_` in the OMP session file name (`<timestamp>_<id>.jsonl`); the file path works too.
- Schedules that name an `omp-plugin` provider fail until you edit their provider by hand.
- The old provider's launch options `command`, `env`, `inheritEnv` and `outputRedaction` have no equivalent on `omp`. Set `command` or `env` on the provider entry in the Paseo config instead; nothing is redacted.

## Loop status and controls

On OMP 19.8.7 or newer, the Session pill shows loop status from OMP and opens its controls when Subagent controls are attached to the agent. Start arms a loop for the next prompt with an iteration limit from 1 to 1000. Stop sends `/loop off`; it prevents repeats without aborting the current turn.

The view also shows limits and conditions set in OMP. Active limits cannot be edited: OMP treats `/loop N` on an enabled loop as a stop, so Start is hidden until the loop is off. Duration limits, shell conditions, inline prompts, reset mode, and pause/resume controls are not offered.

## Goal status and controls

On OMP 19.8.7 or newer, the Session pill shows `Goal: <status>` while the session has a goal, and its view shows the objective and token and time use. With Subagent controls attached it offers Pause, Resume and Drop, sent as `/goal pause`, `/goal resume` and `/goal drop`.

Starting a goal, `/goal set`, `/goal budget` and `/guided-goal` take free text or an interview, so they stay in the composer. Before 19.8.7, OMP sends `/goal` text to the model, so the controls are not offered there.

## Named OMP profiles

Each valid profile directory under `~/.omp/profiles/` (or `PI_CONFIG_DIR`) gets a provider `omp-<profile>`, labelled **OMP · <profile>**. It extends `omp` with `OMP_PROFILE` and `PI_CODING_AGENT_DIR` set for that profile. Select it when creating a profile-backed agent. The plugin adds a provider for a new profile, and removes the one it added for a deleted profile, the next time an app loads its OMP views. Paseo provider ids allow only lowercase letters, digits and `-`, so `.` and `_` in a profile name become `-`: `team.prod` gets `omp-team-prod`, labelled **OMP · team.prod**. `omp-plugin` and `omp-plugin-*` are the old provider's ids, so a profile named `plugin` or `plugin-<name>` gets `omp-profile-plugin` or `omp-profile-plugin-<name>` instead. When two profiles map to the same id, a profile already named like the id keeps it (`team-prod` over `team.prod`) and the others get no provider.

The plugin only changes entries it created. It records their ids in `<PASEO_HOME>/plugin-data/paseo-omp/provider-state.json`, puts back their label, `OMP_PROFILE` and `PI_CODING_AGENT_DIR` when they change, keeps everything else you set on them, and removes them, edited or not, when their profile goes. An entry it did not create is never changed or removed, even when it has the id a profile would get: that profile gets no provider. Add one yourself with `"extends": "omp"`, a `label` and `env.OMP_PROFILE`. Each conflict (a profile left without a provider, or an `omp-plugin` reference left unmigrated) is logged once in the daemon log, returned by the `paseo-omp.list-providers` RPC as `conflicts`, and counted as `providers.conflict_count` in the support report. If `provider-state.json` is unreadable the plugin stops changing the config and logs why; after you delete it, the plugin treats every existing `omp-<profile>` entry as yours.

Ownership is by id. If you delete an entry the plugin created and write your own under the same id, take that id out of `provider-state.json` first, or the plugin keeps putting its label and store env back. When two profiles map to one id (`a.b` and `a_b` both want `omp-a-b`), neither gets it and both are reported; a provider the plugin already made for one of them is left as it is.

When an agent on `omp` or an `omp-<profile>` provider closes, the plugin stops the persistent Hub services its OMP session started, with `omp ps stop` in the agent's directory and store. It knows only the session the agent last ran, so services started before a rewind or branch keep running; stop them from the Hub. A service that does not stop, and a closed agent whose OMP session the plugin could not find, are counted under **Help** in the support report.

The OMP sidebar and memory panel expose an explicit store selector. Settings, plugins, quota, history, memory and diagnostics use that selection, and an agent's popovers use the store OMP opens for its provider, resolved as OMP does from the daemon's environment under `omp`'s `env` under the entry's `env`, and the entry's `command`, else `omp`'s: the last `--profile` before a bare `--`, else `OMP_PROFILE`, else `PI_PROFILE`; an empty or `default` profile means none, and then `PI_CODING_AGENT_DIR`, else `~/.omp/agent`. A provider that lands in the store the daemon's own environment selects uses the daemon default. A relative `PI_CODING_AGENT_DIR` also falls back to the daemon default, because OMP resolves it against each agent's directory. OMP-compatible XDG data and state roots are honored when a migrated profile uses them. Views without a profile are labelled **Daemon default store**. Workspace configuration remains project-scoped, with the selected profile supplying inherited settings. Hub records are daemon-wide. The RPCs also accept an explicit absolute `store.agentDir` for custom stores; it is mutually exclusive with `store.profile`.

`PASEO_OMP_AGENT_DIR` and `OMP_AGENT_DIR` move only the plugin's own reads and edits. Paseo's `omp` provider does not read them, so agents keep running in the store described above; set `PI_CODING_AGENT_DIR` to move both.

Profile selection is request-local: concurrent clients cannot change each other's process environment or cached results. Settings edits affect the selected store immediately.

## What 6.0 gives up

The `omp-plugin` provider was the plugin's own OMP client. Paseo's `omp` provider now runs every OMP agent, so these went with it:

- **Output redaction.** `outputRedaction: "configured-values"` replaced configured credential values in agent output. Nothing rewrites agent output now; keep credentials out of prompts and tool output.
- **Environment allowlist.** `omp-plugin` passed OMP only a fixed list of provider credentials plus the names you selected. Paseo starts `omp` with the daemon's whole environment, plus the `env` of the provider entry. **OMP → Overview → Inherited environment** now applies only to the `omp` commands the plugin runs itself, such as account sign-in and model refresh. A plugin can add variables to an agent's environment but cannot remove the daemon's, so to keep a variable from agents, start the Paseo daemon without it.
- **Denied tools.** Paseo reads `disallowedTools` for `omp` but does not pass it to OMP, so it has no effect ([getpaseo/paseo#8914](https://github.com/getpaseo/paseo/issues/8914), still the case in Paseo 0.20.3). Turn tools off in OMP's own settings, for example from **OMP → Configuration**.
- **A fixed store per profile provider.** `omp-plugin-<profile>` always ran in its profile. An `omp-<profile>` entry is ordinary Paseo config: the plugin puts `OMP_PROFILE` and `PI_CODING_AGENT_DIR` back on the entries it created when they change, but a `command` with `--profile` on the entry wins, and an `OMP_PROFILE` in the daemon's environment beats a `PI_PROFILE` or `PI_CODING_AGENT_DIR` an entry sets.
- **Images for text-only models.** `omp-plugin` saved an attached image to a temporary file the agent could read. Paseo sends images only to models that accept them.
- **OMP commands Paseo does not send**, such as goal mode or removing a queued message. See [GAPS](docs/omp-feature-research/GAPS.md#gap-1-no-live-omp-commands-from-the-built-in-provider).

Some features changed rather than went away:

- **Subagent controls** (steer and stop a running subagent) are off by default. Turn them on in **OMP → Overview**; they need OMP 18.4.9 or newer, do not work on Windows, and apply from each agent's next open. See [Subagent controls](docs/configuration.md#subagent-controls).
- **Open in Paseo Browser** on an MCP authorization card works only in the Paseo desktop app. Other clients open the link on the current device.
- **Session limit** is enforced by a hook when an agent opens. See [Session limit](docs/configuration.md#session-limit).

## Compatibility and coexistence

Agents run on Paseo's bundled `omp` provider or a provider extending it, and persist under that provider. The plugin writes `omp-<profile>` entries and turns `omp` on once, as described in [Upgrading to 6.0](#upgrading-to-60); it never changes how the bundled provider runs. How agents talk to OMP (modes, permissions, resume, rewind, subagent child sessions) is Paseo's `omp` provider, so its limits are Paseo's.

OMP `18.1.15` is the oldest version tested. The Docker canary runs plugin features on native `omp` with OMP 18.1.15, 18.8.4 and 18.10.1, and nightly against the latest OMP release. Paseo 0.20.3 is the minimum supported release; the canary uses the official Paseo image `0.20.3@sha256:209528e2e725895c05de3948cc78e517f207334b306b4f491567bbaa4b1faeeb`, and nightly checks run typecheck and the unit tests against Paseo's latest and beta SDK packages.

Install, update, disable, or remove `paseo-omp` independently of the bundled provider. Removing the plugin leaves the `omp` and `omp-<profile>` entries in the Paseo config.

## Output and credential boundary

Nothing redacts what OMP agents produce: Paseo's `omp` provider publishes it, and the plugin's timeline cards only change how some of it is displayed. Never put credentials in prompts or tool output.

The `omp` commands the plugin runs for account sign-in and model refresh get only OMP's provider credential variables plus the names in **OMP → Overview → Inherited environment**. See [Credentials and environment](docs/configuration.md#credentials-and-environment).

## Testing and development

[TESTING.md](TESTING.md) describes the unit tests, coverage, the packaged-install smoke, and the Docker canary that runs the plugin against native `omp` and a deterministic mock model. [AGENTS.md](AGENTS.md) sets up an isolated development daemon.

## Support

See [SUPPORT.md](SUPPORT.md) for ownership, escalation boundaries, supported versions, and security reporting.
