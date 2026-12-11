# OMP provider parity audit

Validated against the Paseo plugin SDK versions pinned in `package.json` and the real OMP compatibility matrix: high-use historical releases 17.2.15, 17.3.4, 18.0.11, and 18.1.10; minimum supported release 18.1.15; 18.2.0; 18.8.4; and 18.10.1, the newest release covered end to end. The full controlled canary is pinned to official Paseo image `0.20.3@sha256:209528e2e725895c05de3948cc78e517f207334b306b4f491567bbaa4b1faeeb`; the required canary matrix validates OMP 18.1.15, 18.8.4, and 18.10.1.

Classifications:

- **Equivalent**: same consumer-observable behavior is implemented by the `omp-plugin` provider.
- **Unsupported**: OMP has no meaningful native operation for this behavior.
- **Protocol**: Paseo core owns the behavior for every public provider.
- **Blocked**: parity needs the linked narrow public API or core change; the plugin fails visibly or provides the documented partial behavior.

## Evidence matrix

| Inventory behavior | Classification | Evidence |
| --- | --- | --- |
| Binary availability and version diagnostics | **Partial** | The plugin's bounded `checkAvailability` hook (`server/provider-diagnostics.ts`) distinguishes missing, unrunnable, incompatible, and available runtimes without exposing probe output, but Paseo 0.20.3 does not call it and uses the `status()` hook instead. The `status()` hook reports only a missing default executable as unavailable, and `command` is deliberately not declared; `tests/provider-conformance.test.ts` runs the real host registry to pin both (see README). |
| Catalog discovery | **Equivalent** | `server/provider/catalog.ts::discoverOmpCatalog` launches with the normalized profile command, merged host/profile environment policy, parameters, workspace, and timeout settings; selected daemon values are resolved only when the catalog child spawns. |
| Catalog cache identity | **Equivalent** | `getCatalogCacheKey` hashes merged host/profile `inheritEnv` names but never their values or secret-derived fingerprints, plus normalized profile options, profile `settings`, scope, working directory, and the effective default command. Core applies configured `models` and `additionalModels` per profile. |
| Default mode | **Equivalent** | Catalog reports `defaultMode: full`; `full` is always available, while bundled `write`/`ask` modes are advertised only after `permission` negotiation. Covered by `tests/provider-catalog.test.ts` and `tests/provider-options.test.ts`. |
| Create session | **Equivalent** | `OmpProviderSession.open`; ordered `session.opened`, committed `session.config`, and `session.ready` regression. |
| Resume session | **Equivalent** | Versioned plugin persistence validates the native session ID, authorizes cwd against the configured `providerOptions.params.sessionDir`, resumes exactly, and replays before ready. Covered by `tests/provider-persistence.test.ts`, `tests/provider-session-list.test.ts`, and `tests/provider-conformance.test.ts`. History-only loads of a removed workspace follow the host's `agent.session_open` `history` purpose: the plugin hook derives `PASEO_OMP_SESSION_PURPOSE=history` from that purpose only (resume reason, caller-supplied values discarded), the provider replays the authorized transcript without a process, MCP connection, native reservation, or cwd access, and interactive resume keeps failing without the workspace. Covered by `tests/provider-history.test.ts`, the real-filesystem case in `tests/provider-conformance.test.ts`, and the registered-hook case in `tests/server-bundle.test.ts`. |
| List sessions | **Equivalent** | `session.list` consumes profile-scoped `providerOptions` and `settings`, scans the configured session root, and returns separate bounded first- and last-user-prompt previews. |
| Import session | **Protocol** and **Equivalent** | `session.list` plus persistence replay feeds the generic plugin-provider import path and creates an `omp-plugin` agent without changing bundled-provider records. |
| Archive/unarchive | **Unsupported** | OMP has no native archive operation. Neither adapter mutates OMP transcripts; Paseo still archives its own agent record. |
| Working directory | **Equivalent** | Absolute cwd validation, launch forwarding, resume ownership checks, session-list scoping, and host-tool cwd tests. |
| Environment propagation | **Equivalent** | `config-normalization.ts` overlays session env on profile env; `omp-rpc-environment.ts::buildOmpEnvironment` allowlists inherited runtime/provider variables and rejects loader/path injection. |
| System prompts | **Protocol** and **Equivalent** | Core combines agent and daemon prompts before `session.open`; plugin forwards one bounded `--append-system-prompt`. Profile/recovery tests preserve it. |
| Persisted sessions | **Equivalent** | Versioned opaque plugin persistence, transcript reservation, replay, process recovery, and cleanup quarantine regressions are covered by the focused `tests/provider-persistence*.test.ts`, `tests/provider-reservations.test.ts`, `tests/provider-runtime-recovery.test.ts`, and `tests/provider-conformance.test.ts` suites. |
| Ephemeral sessions | **Equivalent** | `persist: false` maps to `--no-session`; runtime loss fails visibly instead of inventing a resume handle. |
| Internal sessions | **Protocol** and **Equivalent** | Metadata generation requests `persistSession: false`; the generic plugin host maps that to `config.persist: false`, then OMP receives `--no-session`. |
| Text prompts | **Equivalent** | Bounded multipart text joins and native prompt lifecycle coverage in `tests/provider-prompts-config.test.ts`. Idle prompts carry native `streamingBehavior: "followUp"`, so an OMP continuation that wins the admission race queues the user message instead of failing with `AgentBusyError`; transport and provider lifecycle regressions live in `tests/omp-rpc-protocol.test.ts` and `tests/provider-steering.test.ts`. Prompt frame sizing shares the serialized request shape and covers the exact inline-image boundary. |
| Image prompts | **Equivalent** | Valid native image models receive image blocks; text-only models receive private content-addressed local files with an aggregate cap and turn/session/failure cleanup. The file path is valid because the direct provider and OMP child share the daemon host. |
| Structured attachments | **Equivalent** | Forge change requests/issues, legacy GitHub forms, text, reviews, and uploaded files render to bounded OMP prompt text; regression in `tests/provider-prompts-config.test.ts`. |
| Optimistic message correlation | **Equivalent** | Native entry lookup, repeated-text occurrence correlation, steering correlation, replay-boundary dedupe, and exactly-one `session.prompt_result` regressions. Bounded branch snapshots rebuild incomplete or evicted replay watermarks; duplicate IDs, surplus matching entries, unavailable snapshots, and count/byte overflow retain local user-message fallback instead of claiming an old entry. |
| Terminal correlation on later turns | **Equivalent with legacy fallback** | `server/provider/session-terminal.ts` owns terminal classification and evidence policy while `OmpProviderSession` retains mutable turn ownership. A matching `agent_end.requestId` is authoritative and a mismatch is discarded before turn state changes. Released OMP builds that omit the field use ordered evidence from the accepted prompt: a fresh branch-correlated native user entry, later current-turn assistant activity, an idle non-compacting runtime, and no conflicting permission, tool, steer, or child-session work. `prompt_result.agentInvoked: false` remains local-only. Active ambiguous terminals are ignored; confirmed-idle ambiguity fails only the Paseo turn without killing the OMP turn, and the source agent can be a child. |
| Streaming assistant text | **Equivalent** | `OmpTimelineProjector` publishes stable complete snapshots with frame coalescing and bounded retained bytes. |
| Streaming reasoning | **Equivalent** | Indexed thinking blocks map to stable `reasoning` items and share stream bounds. |
| `contentIndex` ordering | **Equivalent** | Stable 0→1→0 updates, sparse-index rejection, and 64-block bounds are tested in `tests/provider-streaming.test.ts`. |
| Tool lifecycle | **Equivalent** | Running/update/terminal snapshots, mapped shell/read/edit/write/search/fetch/subagent details, ID reuse defense, terminal cleanup, and announced pre-execution `tool_stream_update` buffering are covered. Post-terminal execution updates remain rejected as upstream protocol violations. |
| Todo lifecycle | **Equivalent** | Todo tool results and reminder/auto-clear events reduce to one stable `omp:todos` item; malformed inputs degrade safely. |
| Compaction events | **Equivalent** | `server/provider/session-compaction.ts` owns manual and automatic compaction lifecycle state; operations retain IDs, distinguish retry/skipped/canceled/failed states, flush streams, and refresh usage. |
| Custom messages | **Equivalent** | Displayable custom and bash-execution messages map to typed or fallback items; `display: false` remains hidden. |
| Advisor messages | **Equivalent** | Advisor notes preserve severity/attribution in stable tool-call blocks; `advisor_yielded` emits completion notice. |
| System notices | **Equivalent** | Native notices and safe passive UI notifications map to bounded notification items; hidden custom notices remain hidden. Negotiated MCP authorization URLs use a schema-validated plugin item, can route through the caller-scoped Paseo `browser_new_tab` tool, and retain a notification fallback. |
| Ask interactions | **Equivalent** | `server/provider/session-permissions.ts` owns select/confirm/input/editor question state, including remote OAuth redirect/code completion, option descriptions, fixed-only rejection, bounded freeform input, native sentinel/follow-up submission, cancellation, timeout, and turn ownership. Allow, deny, cancel, timeout, and interruption remain in the agent timeline. |
| Typed tool permission presentation | **Equivalent** | `server/provider/session-permissions.ts` owns typed approval correlation and lifecycle. OMP `typedToolApprovals: 1` is negotiated reciprocally; strict native request/cancel/response frames are correlated exactly once and mapped from trusted shell/edit/write identity to bounded, content-preserving `kind: "tool"` permissions. Older OMP builds retain generic extension-question path. |
| Slash command catalog | **Equivalent** | Native commands and aliases refresh authoritatively; the bundled `compact`, `autocompact`, `handoff`, `steer`, and `follow-up` commands are always published. |
| Manual `/compact` | **Equivalent** | Uses native `compact`, exposes one loading/completed operation, keeps long requests alive, refreshes usage, and supports interruption. |
| `/autocompact` | **Equivalent** | `on`, `off`, and state-backed `toggle` use native `set_auto_compaction`; invalid or unavailable state fails visibly. |
| `/handoff` | **Equivalent** | Structured command calls native `handoff` with optional instructions and owns a provider turn until native assistant/tool/permission/terminal events settle. |
| `/follow-up` | **Equivalent** | Structured command sends correlated native `follow_up`, requires its acknowledgement, and owns a provider turn rather than publishing an immediate synthetic completion. |
| Native steering | **Equivalent** | `delivery: steer` and `/steer` use correlated native steering, require its acknowledgement, preserve one user row and active-turn ownership, and reject stale/terminal targets. |
| Interrupt | **Equivalent** | Native abort, exactly-one terminal event, in-flight tool/child retirement, permission cleanup, and concurrent-close serialization are covered. |
| Model selection | **Equivalent** | Catalog-backed opaque public IDs map to native provider/model IDs; committed state is re-read after open/configure/recovery. |
| Thinking selection | **Equivalent** | Model-specific effort lists, defaults, runtime changes, invalid selections, and recovery are covered. |
| Mode selection | **Equivalent** | `full`/`write`/`ask` map to `yolo`/`write`/`always-ask`; catalogs and opens expose interactive modes only when `permission` was negotiated, and live changes retain the bundled “new session” constraint. |
| Retry fallback events | **Equivalent** | Fallback telemetry renders bounded status items and triggers committed model/thinking refresh without trusting event strings as state. |
| Context and token usage | **Equivalent** | `server/provider/session-usage.ts` owns sampling, polling, stale-generation rejection, and final deadlines; periodic, post-compaction, fallback, terminal, and timeout samples publish `session.usage`. |
| Native host tools | **Equivalent** | Paseo's caller-scoped MCP endpoint is converted to OMP host tools with workspace identity, progress, cancellation, bounded results, and ownership cleanup. |
| Configured MCP servers | **Equivalent** | stdio/http/SSE transports are opened by the plugin host process, namespaced, paginated, bounded, and passed through OMP's native host-tool API. The agent-scoped MCP composer control invokes OMP's native management commands without copying its discovery or credential state. |
| Subagents | **Equivalent** | Live lifecycle/progress/events create provider-owned child sessions; subscription failure removes the negotiated capability. On any OMP agent the plugin server appends a timeline row under each root `task` card from Paseo's own `sub_agent` tool calls, emptied when they finish. With the host's opt-in subagent controls, a launch-wrap proxy on OMP's JSONL pipe lists every child through `get_subagents` and steers or stops one through `steer_subagent` and `cancel_subagent`. `tests/subagent-controls.test.ts` covers the proxy against a fake OMP process (injection between whole lines, swallowed `paseo-omp-proxy:` answers, pass-through of Paseo's frames and oversized lines, refused commands and tokens, exit codes), the rows with and without the proxy, fixed error messages, and the wrap decisions (off, history, another plugin's wrap, Windows). |
| Nested child timelines | **Equivalent** | Child/grandchild ancestry, stable IDs, live restart, cold transcript replay, terminal states, and cumulative replay bounds are covered. |
| Conversation rewind | **Equivalent** | Only conversation scope is advertised; active-turn/stale-token rejection and branch replay are tested. |
| Native branch transition | **Equivalent** | New native IDs atomically replace persistence/reservation ownership; indeterminate post-branch failures close and quarantine the session. |
| Custom executable command | **Equivalent** | Strict `providerOptions.command` replaces the executable prefix and survives recovery. |
| Custom environment | **Equivalent** | Strict `providerOptions.env` is merged below launch env and survives recovery. Host `inheritEnv` settings and additional bounded `providerOptions.inheritEnv` names are merged and deduplicated before catalog/session spawn, where unshadowed daemon values resolve. Unexpected or internal launch failures use fixed fallbacks rather than serializing launch configuration, while explicit public validation errors may include caller-supplied configuration names or values. |
| Configured output redaction | **Equivalent** | `providerOptions.outputRedaction` defaults to `none`. `configured-values` performs bounded best-effort literal replacement for explicitly supplied credential values and every non-empty value selected through host or profile `inheritEnv`, regardless of its name, across root and nested timelines; generated, encoded, transformed, and independently streamed fragments remain outside its scope. |
| Provider parameters | **Equivalent** | `sessionDir`, `rpcTimeoutMs`, and `smol`/`slow`/`plan` model roles map to native arguments and survive recovery; cold resume authorization scans the normalized configured `sessionDir`. |
| Configured model replacement/additions | **Protocol** and **Equivalent** | Paseo applies profile `models` replacement and `additionalModels` overlays to the profile-specific plugin catalog. |
| Generic denied tools | **Equivalent** | Core forwards a bounded, deduplicated `deniedTools` list; the plugin turns recognized OMP built-ins into an explicit launch allow-list before the process starts and rejects unknown names rather than silently under-enforcing. |
| Strict provider option validation before launch | **Equivalent** | The provider registers `OmpProviderOptionsSchema` for bounded profile `inheritEnv` names and combines them with validated host settings before cache identity, discovery, listing, and launch. |
| Profile settings in provider discovery | **Equivalent** | Core forwards profile settings to catalog, cache-key, and session-list operations; the provider includes them in cache identity without claiming unsupported live OMP settings. |
| Terminal-started OMP session hooks | **Unsupported** | The bundled terminal hook registry contains Claude, Codex, and OpenCode only; OMP exposes no registered terminal activity hook to preserve. |
| Metadata-generation flows | **Protocol** and **Equivalent** | Generic structured generation selects plugin models from catalog metadata and creates non-persisted sessions; provider responses use the existing parse/validation retry loop. |

The output boundary validates protocol shapes and bounds strings, structured values, depth, item counts, nodes, cumulative serialized bytes, and cycles. With the default `outputRedaction: "none"`, it does not heuristically redact or rewrite native OMP, model, tool, or permission content. The optional `configured-values` mode replaces exact configured credential literals on a best-effort basis, but it cannot detect generated secrets or encoded, transformed, or independently streamed fragments. Credentials therefore must not appear in prompts or tool output, and centralized Paseo policy is required for redaction guarantees. Unexpected or internal launch failures use fixed public fallbacks rather than serializing launch configuration, while explicit public validation errors may include caller-supplied configuration names or values. Built-in tool arguments still count against the output budget.

## Integration boundary tests

The provider identity boundary is permanent: `server/provider/registration.ts` registers only `omp-plugin`, while diagnostics recognize both the bundled `omp` provider and this plugin. `tests/server-bundle.test.ts` verifies the packaged server contribution keeps that identity. No test removes, replaces, aliases, migrates, or assumes ownership of the bundled provider.

Run the real Docker host/container ownership boundary test with:

```sh
npm run test:integration:docker
```

The script starts the MCP server as a host process, calls it from a Node container, executes a host tool, and verifies the returned host PID, host working directory, caller agent ID, and workspace ID. Set `PASEO_OMP_DOCKER_IMAGE` to override the default `node:22.22.1-bookworm-slim` image.

Run the equivalent Windows-host/WSL boundary with:

```sh
npm run test:integration:wsl
```

The WSL script skips when `wsl.exe` or WSL Node is unavailable. Set `PASEO_OMP_REQUIRE_WSL=1` to make either condition fatal, as CI does. `PASEO_OMP_WSL_NODE` may override the default `node` executable inside WSL.

Run the full local provider integration canary with:

```sh
npm run test:integration:canary
```

Set `PASEO_CANARY_OMP_VERSION` to exercise another pinned release. The local runner knows the SHA-256 values for every version in the compatibility matrix; an unlisted version requires explicit `PASEO_CANARY_OMP_SHA256_AMD64` and `PASEO_CANARY_OMP_SHA256_ARM64` values. It allocates isolated loopback ports, builds a version-specific image, waits for both services to become healthy, runs the deterministic provider scenarios, prints container logs on failure, and always removes its containers, volumes, and image namespace. CI runs this full canary for OMP 18.1.15, 18.8.4, and 18.10.1 whenever `paseo-omp` changes; all three entries feed the required `CI sentinel` gate and must pass before the supported OMP floor changes.

The Linux real-OMP CI matrix downloads checksummed `omp-linux-x64` assets for OMP 17.2.15, 17.3.4, 18.0.11, 18.1.10, 18.1.15, 18.2.0, 18.8.4, and 18.10.1, verifies each binary's pinned GitHub release SHA-256, and runs `PASEO_OMP_REAL_E2E=1 PASEO_OMP_VERSION=<version> npm test -- tests/provider.real.e2e.test.ts`. The historical entries are the four pre-floor releases with more than 4,000 downloads shown by npm for the seven days ending 2026-09-15; they are compatibility regression probes, not a support commitment. The remaining entries cover the supported floor, 18.2.0, 18.8.4, and 18.10.1. The current entry is the first covered release at or above 18.9.0, where OMP's reclaim of the `mcp__` tool namespace deterministically wins the race against host-tool registration; below 18.9.0 the same reclaim exists and is intermittent. The test uses the real OMP binary and a local deterministic OpenAI-compatible model endpoint, including three sequential prompts on one native session.

`.github/workflows/omp-latest.yml` additionally installs the latest published OMP type packages without changing the repository manifest or lockfile, compiles `tests/omp-sdk-contract.types.ts` through `tsconfig.tests.json`, and runs the full Docker canary against GitHub's floating latest OMP release even if the type contract detects additive API drift. It maintains one rolling `compat-omp-latest` issue: updated with the first SDK and canary error while the lane fails, closed automatically when it passes. The job fails only after reporting, so runtime evidence is retained alongside type drift. It resolves a release tag and derives fresh Linux asset hashes for that execution only. It is advisory and does not add a support promise: only the checksummed matrix entries are pinned compatibility targets.

`.github/workflows/paseo-latest.yml` installs the `@getpaseo/*` SDK packages for each channel in its latest and beta matrix without changing the repository manifest or lockfile, runs the full plugin typecheck and unit suite, and maintains one rolling `compat-paseo-<channel>` issue per channel: updated with the first typecheck and test error while the channel fails, closed automatically when it passes. It is advisory: the pinned catalog remains the release contract.


The controlled canary passed end to end on official Paseo 0.15.0-beta.1 with OMP 18.1.15, 18.8.4, and 18.10.1 on 2026-11-02. In addition to runtime health, catalog, prompts, tools, MCP, permissions, steering, interruption, persistence, Hub, usage, rewind, and plugin RPC coverage, it verified that a direct child has `parentSubagentId: null` and the root task's `toolCallId`, a nested child has its direct parent's public subagent ID and the nested task's `toolCallId`, both children finish as `completed`, and both timelines remain independently fetchable without cross-contamination.

The fixture sets `task.maxRecursionDepth: 2` so this nested scenario stays executable when OMP reduces its default recursion limit.

A separate isolated Paseo 0.11.1 daemon smoke used the deterministic OMP fixture to import and archive a native journal, cold-restart the daemon, remove the working directory, and fetch the archived timeline. The original history and cwd were preserved without unarchiving. Interactive resume still rejected the missing cwd; after restoring it, a send unarchived the agent and resumed interactively with the same opaque persistence handle.

## OMP RPC compatibility intake

Treat every upstream `rpc-ui` change as explicit compatibility work. Do not widen a Zod schema with `passthrough`, `unknown`, or an optional field merely to accept a new frame.

1. Open an issue with the [OMP RPC compatibility template](https://github.com/omercnet/paseo-plugins/issues/new?template=omp-rpc-compatibility.yml). Record exact OMP, plugin, Paseo daemon, and Paseo app versions; the negotiated protocol and capabilities; the smallest reproduction; and sanitized frame shapes. Never attach credentials, private paths, prompts, or transcripts.
2. Reproduce against both the reported OMP revision and the pinned minimum-tested `omp/18.1.15` binary. Classify the change as additive optional, additive required, removed or renamed, type or semantic change, or negotiation change.
3. Compare the affected ready, request, response, or event shape with the strict schemas in `server/provider/omp-rpc-protocol.ts`. Decide whether the plugin can support both contracts without ambiguity. A breaking contract requires an explicit compatibility decision and changelog entry, not silent coercion.

Required drift is release-blocking. If OMP adds a mandatory frame, removes or renames a required method or field, or changes an existing field's meaning, keep the strict parser and make session startup or the active request fail visibly. Do not silently discard the frame, make the requirement optional, or route around negotiation. Resume release work only after both sides have an explicit compatible contract, fixtures, focused regressions, and a real-binary result.
4. Add the changed frame to `tests/fixtures/fake-omp.ts`, then add a focused regression for acceptance, rejection, negotiation, cancellation, and bounds as applicable. Capability changes must cover both reciprocal negotiation and the absent-capability fallback. Typed approval drift must retain the generic extension-question path when `typedToolApprovals: 1` is not negotiated.
5. Run `npm test -- tests/omp-rpc-*.test.ts tests/provider-*.test.ts`, `npm run test:coverage`, and `PASEO_OMP_REAL_E2E=1 npm test -- tests/provider.real.e2e.test.ts` with the candidate OMP binary.
6. Update the minimum-tested version only after the real-binary job is pinned to that release and its SHA-256, the compatibility issue links the evidence, the README, support matrix, CI job name, fixture version, and changelog agree.

The plugin maintainer owns triage and adaptation. Escalate an isolated OMP implementation defect upstream and an isolated Paseo SDK or provider-protocol defect to Paseo, while keeping the cross-project regression in this repository.

## Release publication

`release-please.yml` creates GitHub releases and publishes every released plugin path to npm through trusted publishing. Stable versions use the `latest` distribution tag; prereleases use `next`. npm generates provenance from the GitHub Actions OIDC identity, and the workflow waits for registry propagation before succeeding.

### Stable release channel

The plugin is stable. Stable releases use npm's `latest` distribution tag and the `paseo-omp-v<version>` tag format. Follow the [release checklist](docs/release-checklist.md) for each release candidate.

`release-please-config.json` sets no `versioning` strategy for `paseo-omp`, so Release Please uses conventional-commit bumps and produces stable versions; the repository GitHub releases are published as normal releases from `1.0.0` onward.

Release Please owns package and manifest version updates. Do not edit those versions manually or retag a prerelease as stable.
