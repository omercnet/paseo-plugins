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

Requirements: Paseo `>=0.20.3` on the daemon and `>=0.20.0` in each app, Node.js 22.18 or newer on the daemon host (Paseo itself needs 22.16 or newer), OMP `18.1.15` or newer, and OMP RPC protocol v2. The app asks once per host before it runs plugin code; approve it to load the OMP UI, or turn the prompt off in General settings.

```bash
paseo plugin install npm:@omercnet/paseo-omp@<version>
paseo plugin ls paseo-omp
```

Open the **OMP** sidebar to review the provider-profile contract, choose which composer pills appear, browse and edit native scalar settings, manage OMP-native plugins, verify runtime health, and generate a bounded support report under **Help**. The same tabs, including Accounts, MCPs, and Composer, are available in the workspace OMP panel, which adds a workspace-only Security tab. Then create an agent and select **OMP**, or **OMP · <profile>** for a named profile. Its optional **MCP** composer control runs OMP-native management commands in the current session; setup questions and authorization stay in that chat timeline, where OAuth can open in a Paseo Browser tab of the workspace (desktop app only) or on the current device. While OMP subagents run, a row under each `task` card in the conversation lists them; turn on **Subagent controls** in the **Overview** tab to steer or stop one of them (OMP 18.4.9 or newer, not on Windows, see [GAPS](docs/omp-feature-research/GAPS.md#gap-1-no-live-omp-commands-from-the-built-in-provider)). Composer pill preferences are shared by clients connected to the same host; normal use requires no other plugin-specific settings.

Open the **Accounts** tab of the **OMP** sidebar to see the logins in OMP's own credential store with their usage and banked resets, add a login through OMP's own sign-in, sign one out, spend a banked reset, and steer OMP's balancing: prefer a login, keep part of its quota in reserve, and set what OMP does at a limit. Each login shows plan and organization badges from its usage report, such as **Business**, **Pro Lite**, **Personal** or an organization name, and the label drops OMP's parenthesized organization once a badge shows it. Steering is written to OMP's own config. See [OMP accounts](docs/configuration.md#omp-accounts).

The quota popover groups recorded limits by provider and OMP account, showing an available recorded email or, when absent, the Copilot account ID (GitHub username) across that account's windows. Duplicate and unnamed accounts receive numbers in opaque account-key order, so changing usage does not swap their numbers; accounts are still displayed by highest usage. Duplicate-name suffixes stay visible when long emails truncate, and a lone unnamed account needs no heading. Copilot accounts also show **GitHub** or **GHE · host**, using the enterprise URL in OMP's recorded account key; unrecognized keys show neither. Badges beside each account name show the plan (such as **Business** or **Pro Lite**) and organization name from OMP's cached usage report for that account; an Anthropic organization named after the account's email shows as **Personal**, and accounts without a cached plan or organization show no badge. Only a server-side SHA-256 hash of the account key reaches the client. **CURRENT PROVIDER** identifies the session's provider, not its active account. Paseo sees an OMP Plugin agent's model only as an opaque id, so the pill and popover ask the agent's live OMP session which provider that model belongs to; a closed OMP Plugin agent shows every provider until its session runs again. Provider summary percentages show the highest recorded usage across that provider's accounts. Reset countdowns a day or more away show days and hours, such as **resets 14d 21h**.

Open the **MCPs** tab of the **OMP** sidebar to list the MCP servers OMP connects to, add one by URL or command, test, enable, disable or remove it, and sign a remote server in through your browser, like **Accounts** does for logins. See [OMP MCP servers](docs/configuration.md#omp-mcp-servers).

- [Install, update, rollback, and local development](docs/installation.md)
- [Configuration and every provider option](docs/configuration.md)
- [Compatibility, limitations, and support](SUPPORT.md)
- [Test matrix and release verification](TESTING.md)
- [Core-provider issue and parity audit](docs/core-provider-issue-audit.md)
- [OMP feature research, decisions and known gaps](docs/omp-feature-research/README.md)
- [Release checklist](docs/release-checklist.md)

The plugin uses public Paseo 0.20 client contracts. It registers no provider of its own: it works on Paseo's bundled `omp` provider and on every provider that extends it.

## Upgrading to 6.0

6.0 removes the plugin's own `omp-plugin` and `omp-plugin-<profile>` providers. The first time a connected app loads the plugin's OMP views or pills, the plugin makes one change to the Paseo config:

- It turns on the bundled `omp` provider, which Paseo ships turned off. It does this once: it records it in `<PASEO_HOME>/plugin-data/paseo-omp/native-omp-enabled.json` and never turns `omp` back on after you turn it off.
- It adds an `omp-<profile>` provider for each named profile, as described in [Named OMP profiles](#named-omp-profiles).
- It removes the `omp-plugin` and `omp-plugin-<profile>` provider entries, and points agent profiles and metadata generation that used them at `omp` or `omp-<profile>`. Their `omp:model:…` model ids are dropped, so they use the default model until you pick one again, and of their launch options only the role models (`smolModel`, `slowModel`, `planModel`), `sessionDir` and `rpcTimeoutMs` are kept.

Some things are not migrated:

- Saved agents on `omp-plugin` or `omp-plugin-<profile>` keep that provider and can no longer run. Their OMP session files are unchanged, so import each session again on `omp` or `omp-<profile>`, for example `paseo import <session-id> --provider omp-work --cwd <project>`. The session id is the part after `_` in the OMP session file name (`<timestamp>_<id>.jsonl`); the file path works too.
- Schedules that name an `omp-plugin` provider fail until you edit their provider by hand.
- The old provider's launch options `command`, `env`, `inheritEnv` and `outputRedaction` have no equivalent on `omp`. Set `command` or `env` on the provider entry in the Paseo config instead; nothing is redacted.

## Named OMP profiles

Each valid profile directory under `~/.omp/profiles/` (or `PI_CONFIG_DIR`) gets a provider `omp-<profile>`, labelled **OMP · <profile>**. It extends `omp` with `OMP_PROFILE` and `PI_CODING_AGENT_DIR` set for that profile. Select it when creating a profile-backed agent. The plugin adds a provider for a new profile, and removes the one it added for a deleted profile, the next time an app loads its OMP views. The entries are ordinary Paseo config: an entry you edit is kept, and an entry whose profile env you change is set back. Paseo provider ids allow only lowercase letters, digits and `-`, so `.` and `_` in a profile name become `-`: `team.prod` gets `omp-team-prod`, labelled **OMP · team.prod**. When two profiles map to the same id, a profile already named like the id keeps it (`team-prod` over `team.prod`) and the others get no provider; the daemon log names them. Add one yourself with `"extends": "omp"`, a `label` and `env.OMP_PROFILE`.

When an agent on `omp` or an `omp-<profile>` provider closes, the plugin stops the persistent Hub services its OMP session started, with `omp ps stop` in the agent's directory and store. It knows only the session the agent last ran, so services started before a rewind or branch keep running; stop them from the Hub. A service that does not stop is counted under **Help** in the support report.

The OMP sidebar and memory panel expose an explicit store selector. Settings, plugins, quota, history, memory and diagnostics use that selection, and profile-agent popovers derive it from the provider ID. OMP-compatible XDG data and state roots are honored when a migrated profile uses them. Default-provider views are labelled **Daemon default store**; changing `providerOptions.command` on the default provider does not make those views profile-aware. Workspace configuration remains project-scoped, with the selected profile supplying inherited settings. Hub records are daemon-wide. The RPCs also accept an explicit absolute `store.agentDir` for custom stores; it is mutually exclusive with `store.profile`.

Profile selection is request-local: concurrent clients cannot change each other's process environment or cached results. Settings edits affect the selected store immediately.

## Paseo provider SDK coverage

The capability inventory is pinned to `@getpaseo/plugin` 0.15.0, with nightly compatibility checks
against the latest and beta channels. Provider capability scoring covers
all 18 entries in the SDK's `PROVIDER_CAPABILITIES`; the separate provider/client SDK table below
also tracks the registration, screen, and sidebar APIs introduced in 0.11. This measures strict SDK surface
coverage, not general product quality.

**Provider capability completeness: 63.9%.** The provider advertises 12 of 18 capabilities (66.7%); eleven are complete and `session.configure` is partial.

Scoring is deliberately mechanical so releases remain comparable:

- **100%**: advertised, implemented end to end, and covered by automated provider tests.
- **50%**: advertised with a meaningful subset, but at least one material SDK operation is rejected.
- **0%**: not advertised; requests are rejected rather than silently approximated.
- Overall completeness is the unweighted arithmetic mean of all 18 SDK capability rows.

| SDK capability | Completeness | Support and gap |
| --- | ---: | --- |
| `prompt.message` | **100%** | Text, structured attachments, optimistic correlation, streaming, and terminal outcomes map to native OMP prompts. Matching terminal request IDs remain authoritative; released OMP builds without them use the ordered compatibility policy described below. |
| `prompt.command` | **100%** | Native command discovery plus structured `compact`, `autocompact`, `handoff`, `steer`, and `follow-up` dispatch. Individual commands can still fail when their documented OMP prerequisites are absent. |
| `prompt.image` | **100%** | Native image blocks for capable models; private bounded temporary files with cleanup for text-only models. |
| `prompt.output_schema` | **0%** | Not advertised. OMP has no equivalent structured-output contract; `outputSchema` fails visibly. |
| `prompt.steer` | **100%** | Native steering with turn ownership, user-message correlation, stale-target rejection, and terminal race handling. |
| `session.archive` | **0%** | Not advertised. Paseo may archive its agent record, but OMP has no native transcript archive operation. |
| `session.can_stop_runtime` | **100%** | Answers Paseo's idle-release safety query. Returns `false` while a turn, permission, revert, configuration change, runtime recovery, active subagent, or OMP background async work is pending, and when OMP does not report a settled state; errors and unknown sessions fail the request, which also keeps the runtime. |
| `session.configure` | **50%** | Live model and thinking changes commit and republish native state. Live approval-mode changes require a new session, and non-empty SDK `settings` are rejected. |
| `session.list` | **100%** | Bounded host-wide and cwd-scoped discovery, search, previews, profile-specific session roots, and cleanup-reservation guards. |
| `session.persistence` | **100%** | Versioned opaque handles, exact resume, import, replay-before-ready, runtime recovery, and cleanup quarantine. Archived agents whose recorded workspace has been removed load read-only from their authorized transcript when Paseo opens them with its `history` purpose, without spawning OMP or connecting MCP servers; interactive create and resume still require the workspace. |
| `session.revert.both` | **0%** | Not advertised because OMP cannot atomically rewind conversation and workspace files. |
| `session.revert.conversation` | **100%** | Native branch-based conversation rewind, replay deduplication, ownership transfer, and failure quarantine. |
| `session.revert.files` | **0%** | Not advertised because OMP does not expose a native file-only rewind contract. |
| `session.subsession` | **100%** | Direct and nested OMP subagents become Paseo child sessions with lifecycle, ancestry, progress, and replay. Paseo's child sessions are read-only, so the provider also publishes a plugin timeline row under each `task` card that steers or stops one running child through OMP's `steer_subagent` and `cancel_subagent` (OMP 18.4.9 or newer) without stopping the parent turn. |
| `session.unarchive` | **0%** | Not advertised; there is no native OMP archive state to reverse. |
| `permission` | **100%** | Typed tool permissions when negotiated, with a bounded generic interaction fallback for OMP 18.1.15. Allow, deny, cancel, timeout, and interruption are covered. |
| `permission.tool_policy` | **0%** | Not advertised. Exact MCP preapproval policy cannot be preserved through OMP `set_host_tools`, so the plugin fails closed instead of broadening access; Paseo 0.18+ also refuses a tool policy itself on a provider without this capability, reporting `tool_policy_unsupported`. |
| `timeline.plugin` | **100%** | Negotiated OMP MCP authorization requests render as interactive, schema-validated cards that can open a workspace-scoped Paseo Browser tab, with an on-device and built-in-notification fallback. |

Provider functionality outside the capability flags is tracked separately:

| Provider SDK surface | Completeness | Implementation |
| --- | ---: | --- |
| Registration metadata and sanitized SVG icon | **100%** | Stable `omp-plugin` identity, label, description, and bundled icon. |
| Strict `providerOptionsSchema` | **100%** | Command, literal environment, names-only profile inherited environment, output-redaction mode, session directory, RPC timeout, and role-model options are validated and normalized. Host-wide inherited names are separately persisted and merged at launch. |
| Availability diagnostics | **50%** | The plugin implements a `checkAvailability` hook with bounded checks that distinguish missing, unrunnable, incompatible, and available OMP runtimes, but Paseo 0.20.3 does not call it. The host uses the `status()` hook below instead, which reuses this probe for the default launch. |
| Catalog cache identity | **100%** | Hash includes effective options, merged host/profile inherited-environment names, settings, scope, cwd, and default command, but never resolves or fingerprints inherited values. |
| Models, modes, and thinking catalog | **100%** | Native catalog is mapped to opaque public model IDs with committed defaults and permission-gated modes. |
| Connection `send` / `onEvent` / `close` lifecycle | **100%** | Request correlation, multi-session ownership, process recovery, teardown, and provider reload/removal are covered. |
| Session launch: cwd, env, system prompt, title, and persistence | **100%** | Complete launch configuration is bounded, validated, forwarded, and re-read on recovery; selected host and profile daemon environment values are resolved only when catalog and session children spawn. |
| MCP server forwarding and host tools | **100%** | Configured MCP tools are discovered, namespaced, labeled, executed, canceled, and bounded. Forwarded tools are namespaced `mcpx__<server>_<tool>`: OMP treats `mcp__` as its own MCP manager's namespace and deletes that whole namespace from the session registry on every `refreshMCPTools`, so a forwarded tool registered under it is accepted and then dropped. Registration races OMP's deferred MCP discovery on every supported release; from 18.9.0 the ordering is deterministic and the tools were always lost. An OMP approval policy or inline-docs glob keyed on the old `mcp__<server>_<tool>` spelling must be re-keyed to `mcpx__<server>_<tool>`; OMP matches approval entries by exact tool name. Caller-scoped Paseo orchestration tools retain their native names, such as `create_agent` and `list_profiles`, so OMP skills can invoke them directly. The MCP composer control delegates native server management to OMP instead of duplicating its profile and workspace precedence. Exact `toolPolicy` remains the separate 0% capability above. Through the same bridge, OMP agents get the optional `serverId` argument on Paseo's host-targeting orchestration tools and the `list_hosts` tool, so they can delegate work to other connected Paseo hosts; the bridged tools execute on the daemon host while OMP stays local. |
| Denied native tools | **100%** | `disallowedTools` becomes an explicit OMP allow-list; unknown names fail closed. |
| Commands and committed session state events | **100%** | Publishes `session.commands`, `session.opened`, `session.config`, `session.ready`, and request completion in protocol order. |
| Built-in timeline snapshots | **100%** | Assistant, reasoning, tools, todos, notifications, errors, compaction, and friendly MCP labels use stable IDs and complete snapshots. OMP emits client-safe PNG/JPEG when possible; validated legacy WebP images render on capable clients with an explicit per-image fallback elsewhere. Timeline images are stored in a private content-addressed cache at `$PASEO_HOME/plugin-data/paseo-omp/images` (256 MiB, 1,024 files, least recently used evicted first) and the renderer fetches them through a plugin RPC, so image items stay within Paseo 0.15's 64 KiB tool call budget. Reopening an agent replays its OMP transcript and restores evicted images; an image that cannot be restored shows as no longer available. |
| Usage reporting | **100%** | Periodic, post-compaction, fallback, terminal, timeout, and recovered-runtime samples publish `session.usage`. |
| 0.11 provider `status()` | **75%** | Registered for the plugin-owned default launch (`OMP_COMMAND` or `omp`, plus the fixed `--profile` wrapper for profile providers), using the bounded `--version`/`--help` probe. Only a missing executable reports `available: false`; slow, failing, or unrecognized probes stay available with a diagnostic. An unexpected internal probe error is not caught here, so the host reports it as unavailable. Available results are shared for 30 seconds; an unavailable result is never remembered, so installing `omp` takes effect on the next host call. The request carries only an optional daemon `launch` and never `providerOptions`, so a per-agent `providerOptions.command` or `env` is invisible. **Breaking since 0.11:** the host gates create, resume, and draft commands/features on this status, so a missing default executable blocks them all, including agents configured with an otherwise valid custom command. Any request `launch` is ignored. |
| 0.11 provider `command` and daemon launch | **0%** | Deliberately not declared. Declaring `command` makes the daemon resolve it against its own `PATH` and reject every `connect` when the default binary is missing. The resulting `launch.env` is the daemon's entire process environment plus overrides, indistinguishable from configured values, so adopting it would defeat names-only `inheritEnv` and the fixed profile store environment. The host never supplies `launch` without a declared `command`; `connect` and `getCatalogCacheKey` do not read it, each pinned by `tests/provider-catalog.test.ts`. Revisit if the host stops gating on the default binary or exposes configured `env` separately from the daemon environment. |
| 0.11 screens and sidebar items | **100%** | The global config surface migrates to `addScreen({ id: "config" })`, preserving legacy links and encoding profile selection in screen params, with one `addSidebarHeaderItem` + `SidebarRow` that opens it. Hub processes appear only in the per-agent composer pill, which lists them and tails logs in a popover; there is no global Hub sidebar row. The legacy static config row and surface were removed with the 0.11 floor. |
| 0.11 usage source | **0%** | Not registered. `server/quota.ts` reads OMP's recorded `usage_history`, not live quota, so there is no live fetcher to register. Upstream Claude and Codex sources fetch live quota for the Anthropic and Codex OAuth credentials in the daemon's default or `OMP_PROFILE` store; other providers and named profiles remain covered only by this plugin's historical quota pill. |

Tracking rules:

1. On every `@getpaseo/plugin` upgrade, diff the SDK's exported `PROVIDER_CAPABILITIES` list and add every new capability here at **0%** before claiming support.
2. Raise a row only when the provider advertises the capability and an observable contract test covers its success and failure boundaries.
3. Keep native-agent limitations at less than 100% even when the adapter itself is complete; do not count undocumented fallbacks as support.
4. Keep the detailed evidence and regression locations in [TESTING.md](TESTING.md); this README is the public progress ledger.

## Compatibility and coexistence

Agents run on Paseo's bundled `omp` provider or a provider extending it, and persist under that provider. The plugin writes `omp-<profile>` entries and turns `omp` on once, as described in [Upgrading to 6.0](#upgrading-to-60); it never changes how the bundled provider runs.

OMP `18.1.15` is the oldest version tested end to end. The direct provider's hard compatibility gate is `rpc-ui` protocol v2: metadata-free legacy ready frames and v1-only runtimes are rejected before a provider session opens because they cannot support the advertised persistence and conversation-rewind capabilities. Typed tool approvals remain capability-gated and fall back as described above. For terminal completion, a matching `agent_end.requestId` is authoritative and mismatches are ignored before state changes. Released OMP 18.2.x builds that omit that field use an ordered fallback requiring a fresh correlated native user entry followed by current-turn assistant activity, an idle non-compacting runtime, and no conflicting permission, tool, steer, or child-session work. Ambiguous events while OMP is active are ignored; unresolved ambiguity after confirmed idle fails only the Paseo turn. This trades a bounded residual same-agent stale-event risk for compatibility with released OMP instead of terminating and lazily restarting the runtime after every later prompt. Paseo clients, including mobile clients inside reconnect grace, do not own or terminate the daemon-managed OMP session.

Paseo 0.20.3 is the minimum supported release. The controlled Docker canary is pinned to official Paseo image `0.20.3@sha256:209528e2e725895c05de3948cc78e517f207334b306b4f491567bbaa4b1faeeb`; nightly SDK checks cover the latest and beta channels. The canary preserves nested provider-subagent ancestry and spawning-tool links, and validates npm-managed plugin sources, platform-owned external URL opening, and whole-item timeline transforms before Overview grouping.

Paseo releases idle resumable agent runtimes after one hour; the agent stays listed as `closed` and the next prompt resumes the same OMP session. The plugin vetoes that release while the session has a running turn, a pending permission, an active subagent, or OMP background async work, and while OMP does not report a settled state (the plugin needs the `hasPendingAsyncWork` and `isSettled` fields in OMP's `get_state`; builds without them are never released). Set `agents.idleRuntimeCleanup: false` in the Paseo config to disable idle release for every provider.

Install, update, disable, or remove `paseo-omp` independently of the bundled provider. Removing the plugin leaves the `omp` and `omp-<profile>` entries in the Paseo config.

## Output and credential boundary

The plugin validates OMP protocol data and bounds public strings and structured values. It does not heuristically redact or rewrite content produced by native OMP, models, or tools. Do not put credentials in prompts or tool output, because that content may be published unchanged after validation and bounding.

`providerOptions.outputRedaction` defaults to `none`, preserving native content subject to those bounds. `configured-values` provides best-effort literal replacement for explicitly supplied credential values and every non-empty daemon value selected through host or profile `inheritEnv`, regardless of its name. It does not detect generated secrets or encoded, transformed, or independently streamed fragments of configured values. Centralized Paseo policy is required when a deployment needs redaction guarantees.

Unexpected or internal launch failures use fixed fallback messages rather than serializing the launch configuration. Explicit public validation errors may include caller-supplied configuration names or values. Deployments that require host-wide content redaction should implement it in a dedicated host or plugin layer rather than this protocol adapter.

## Testing and development

The repeatable Docker canary and every validation command are documented in [TESTING.md](TESTING.md). It covers discovery, modes, text, images, tools, MCP, permissions, steering, interruption, persistence, host-wide and scoped session listing, import, resume, subagents, Hub, usage, plugin RPCs, and conversation rewind.

Use `Deterministic Canary` for picker-label assertions. The optional local Ollama model is exploratory and nondeterministic.

## Support

See [SUPPORT.md](SUPPORT.md) for ownership, escalation boundaries, supported versions, security reporting, and the repeatable OMP RPC compatibility intake process.
