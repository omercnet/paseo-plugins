# Release checklist

This checklist prepares a `paseo-omp` release. It does not authorize publication. A maintainer must explicitly approve the tested package before any push, tag, GitHub release, or npm publication.

## Release identity

- [ ] Release Please proposes the expected next stable version from the previous release.
- [ ] Package and tag names are `@omercnet/paseo-omp` and `paseo-omp-v<version>`.
- [ ] The plugin registers no provider. Agents run on Paseo's bundled `omp` and the `omp-<profile>` entries the plugin writes.
- [ ] Paseo requirement remains the reviewed range, currently `>=0.20.3` (daemon) and `>=0.20.0` (app).
- [ ] The OMP versions in the `omp-canary` CI matrix, `scripts/test-canary.ts` checksums, README, SUPPORT and TESTING agree.

## Required gates

- [ ] `npm run check`
- [ ] `npm run typecheck`
- [ ] `npm run test:coverage`; coverage meets the thresholds in `vitest.config.ts`.
- [ ] `npm run test:integration:install`
- [ ] Docker canary matrix passes on the exact release candidate.
- [ ] The canary host image is on the newest Paseo line in the requirement range, and the manual acceptance below was run in the Paseo app of that line, because the canary client is not the app.
- [ ] GitHub Actions syntax and release-configuration schemas pass.

## Required manual acceptance

- [ ] Maintainer installs the exact `npm pack` candidate into an isolated Paseo daemon (see [AGENTS.md](../AGENTS.md)).
- [ ] On a home with 5.x `omp-plugin` config, the first load turns `omp` on, writes `omp-<profile>` entries, and moves agent profiles and metadata generation to native ids.
- [ ] Maintainer verifies the OMP sidebar and workspace panel tabs, composer pills, timeline cards (rule notices, MCP authorization, LSP, generated images, `ast_edit`), Subagent controls with the setting on, the session limit, and Hub cleanup on close.
- [ ] **Open in Paseo Browser** on an MCP authorization card opens a workspace tab in the desktop app.
- [ ] Maintainer confirms the known limitations are acceptable for release.
- [ ] Maintainer explicitly authorizes publication after testing. Silence or prior approval for development is not release authorization.

## Accepted limitations

These may remain only when called out in `SUPPORT.md`, `CHANGELOG.md`, and the GitHub release notes:

- Agent output is not redacted, and Paseo starts `omp` with the daemon's whole environment.
- `disallowedTools` has no effect on `omp` agents until Paseo passes it to OMP ([getpaseo/paseo#8914](https://github.com/getpaseo/paseo/issues/8914)).
- Subagent controls are opt-in, need OMP 18.4.9 or newer, and do not work on Windows.
- **Open in Paseo Browser** works only in the desktop app.
- Saved `omp-plugin` agents and schedules are not migrated.
- The tiny Ollama model is exploratory and is not a deterministic oracle.

## Release notes

The release notes must include:

1. Support statement, compatibility range, and any migration requirements.
2. Verification totals from the exact release commit.
3. Known limitations above.
4. Install, upgrade, rollback, support, and security-reporting links.
5. Artifact provenance verification command.

## Publication boundary

Release Please may prepare metadata. Publication must use npm trusted publishing from the immutable release commit. Never retag a prerelease commit as stable.
