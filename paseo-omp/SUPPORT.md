# Support

## Ownership

`@omercnet` maintains the `paseo-omp` package and its release artifacts: the OMP sidebar and panel, composer pills, timeline cards, hooks, and the `omp-<profile>` provider entries it writes. Paseo's bundled `omp` provider, which runs every OMP agent, belongs to Paseo. Support is best effort; no response-time or compatibility SLA is promised.

Report plugin packaging, installation, UI, configuration and compatibility failures with the [paseo-omp bug template](https://github.com/omercnet/paseo-plugins/issues/new?template=omp-plugin.yml). Open **OMP → Help**, refresh the bounded diagnostic report, review it, and paste it into the issue.

After the failure is isolated:

- report an OMP CLI defect to [Oh My Pi](https://github.com/can1357/oh-my-pi/issues);
- report a defect in how Paseo's `omp` provider runs agents, or in the Paseo plugin SDK or loader, to [Paseo](https://github.com/getpaseo/paseo/issues);
- keep plugin, packaging, and cross-project compatibility work in this repository.

Do not put credentials, private repository paths, or session transcripts in an issue. Report vulnerabilities through the [private GitHub Security Advisory form](https://github.com/omercnet/paseo-plugins/security/advisories/new), not a public issue.

## Supported versions

- Paseo: `>=0.20.3` on the daemon and `>=0.20.0` in every app loading the client entry. The client uses 0.20 APIs (declarative composer pills with workspace and agent IDs, actions and keybindings); the chat footer needs a 0.20.3 app and is skipped on older ones.
- OMP: `18.1.15` is the oldest supported release. The Docker canary passes with 18.1.15, 18.8.4, and 18.10.1. Subagent controls need 18.4.9 or newer.
- Plugin release channel: stable. Every known migration requirement is stated in the release notes; review them before upgrading. 6.0 removes the `omp-plugin` provider: see [Upgrading to 6.0](README.md#upgrading-to-60).

## Known limitations

- Agents saved on `omp-plugin` or `omp-plugin-<profile>` are not migrated. Import their OMP sessions again on `omp` or `omp-<profile>`, and edit schedules that name an `omp-plugin` provider by hand.
- Nothing redacts OMP agent output, and Paseo starts `omp` with the daemon's whole environment. The plugin's **Inherited environment** names apply only to the `omp` commands it runs itself.
- `disallowedTools` has no effect on `omp` agents in Paseo 0.20.3 ([getpaseo/paseo#8914](https://github.com/getpaseo/paseo/issues/8914)).
- An `omp-<profile>` entry can be edited to run another store; the plugin restores only its `OMP_PROFILE` and `PI_CODING_AGENT_DIR`.
- Subagent controls need OMP 18.4.9 or newer, do not work on Windows, and stay off for an agent whose launch another plugin already wraps.
- **Open in Paseo Browser** works only in the Paseo desktop app; other clients open the authorization link on the current device.
- The Hub cleanup on close knows only the session an agent last ran, so services started before a rewind or branch keep running.
- OMP commands that Paseo's `omp` provider does not send (goal mode, queued-message edits, and others) are listed in [GAPS](docs/omp-feature-research/GAPS.md).
- Composer pills list workspaces with `includeBackground`, which the client throws on for hosts that do not advertise `features.backgroundWorkspaces`; every supported host (Paseo 0.20.3 and later) advertises it.
- `qwen2.5:0.5b` in the canary's optional `local-model` profile is for exploratory inference only. Use the `Deterministic Canary` model for assertions.
