# Testing

The plugin runs no provider of its own. Agents run on Paseo's bundled `omp` provider and on the `omp-<profile>` providers the plugin writes into the Paseo config, so these tests cover what the plugin adds around them: the config migration, the OMP views and pills, the timeline rows, the hooks, and the packaged install. How Paseo's `omp` provider talks to OMP is Paseo's code and Paseo's tests.

There are four layers. Each runs from the `paseo-omp` directory after `bun install` at the repository root.

## Unit tests

```sh
npm run check
npm run typecheck
npm test
```

`npm test` runs every `tests/*.test.ts` and `*.test.tsx` file with Vitest. Server tests call the RPC handlers, hooks and file readers directly against temporary directories and a scripted `omp` runner (`fakeOmp` in `tests/fake-omp-config.ts`); client tests render the screens and pills with happy-dom. `tests/setup/paseo-home.ts` points `PASEO_HOME` at a temporary directory so no test writes into the real `~/.paseo`. No test needs a daemon, Docker or a real OMP binary.

`tests/omp-provider-config.test.ts` covers the config patch the plugin applies: turning `omp` on once, creating, reconciling and removing only the `omp-<profile>` entries it recorded in its state file (across a plugin restart too), reporting entries it did not create, keeping profile ids out of the `omp-plugin` namespace, and moving `omp-plugin` provider entries, agent profiles and metadata generation onto the ids discovery gives their profiles. `tests/omp-providers.test.ts` covers how a provider id resolves to an OMP store from the daemon env, `omp`'s entry and its own, with OMP's `--profile` rules. `tests/server-bundle.test.ts` bundles the server entry and checks that nothing from `@oh-my-pi/` ends up in it, and that the bundle registers its RPCs.

CI runs `check`, `typecheck` and the unit tests on Ubuntu, macOS and Windows (`omp-platform` in `.github/workflows/ci.yml`). Windows skips `tests/server-bundle.test.ts`.

## Coverage

```sh
npm run test:coverage
```

Runs the unit tests with V8 coverage over the shipped sources. `vitest.config.ts` fails the run below 89% of lines or 85% of functions. CI runs it on Ubuntu.

## Install smoke

```sh
npm run test:integration:install
```

`scripts/test-package-install.ts` packs the plugin, installs the tarball with `npm install` into an empty directory outside the workspace, and checks that:

- only production dependencies were installed, and `yaml` (the one runtime dependency) loads;
- Paseo's own plugin compiler (`@getpaseo/server`'s `compilePlugin`) builds both entries from the installed copy;
- the compiled server bundle loads and exports a contribution function, with `zod` and `@getpaseo/plugin` supplied by the host as the daemon does.

This catches a missing dependency or a file left out of `files`, which workspace hoisting hides from the unit tests. CI runs it on Ubuntu.

## Docker canary

```sh
npm run test:integration:canary
PASEO_CANARY_OMP_VERSION=18.10.1 npm run test:integration:canary
```

`scripts/test-canary.ts` builds `canary/Dockerfile`: the official Paseo `0.20.3` image (pinned by digest), the packed plugin installed as a directory plugin, and a checksum-pinned OMP Linux binary. `canary/compose.yml` starts it next to a deterministic OpenAI-compatible mock model (`canary/mock-llm.ts`) on random local ports, runs `canary/smoke.ts` against the daemon, prints the daemon log on failure, and removes the containers and image. Set `PASEO_CANARY_OMP_VERSION` to a version listed in `scripts/test-canary.ts`, or to any release together with `PASEO_CANARY_OMP_SHA256_AMD64` and `PASEO_CANARY_OMP_SHA256_ARM64`.

The image seeds a 5.x configuration: an `omp-plugin` provider entry, a `daemon.agentProfiles` entry and an `agents.metadataGeneration` entry on `omp-plugin` with an `omp:model:` id, and an OMP profile named `canary`. The smoke then checks, in order:

1. The plugin loads and registers, and its health probe reports the pinned OMP version with `rpc-ui` support.
2. `paseo-omp.list-providers` returns `omp` and `omp-canary` (store `canary`), and `paseo-omp.list-stores` lists the profile. Afterwards the Paseo config has `omp` turned on, an `omp-canary` entry extending `omp` with `OMP_PROFILE=canary`, no `omp-plugin*` entries, and the agent profile and metadata generation on `omp` without the old model id.
3. Both providers become available without a daemon restart, and `omp` lists the mock model.
4. An agent on `omp` and one on `omp-canary` each complete a turn against the mock.
5. With the session limit set to 2 and those two agents open, opening a third OMP agent is refused with `OMP session limit reached`.
6. An agent whose turn calls OMP's `task` tool gets the plugin's subagent strip row.
7. An agent starts a Hub service through OMP's `hub` tool; the service is listed and its log tails, and deleting the agent stops it.
8. The memory, config and quota RPCs answer.

The daemon log must not contain `paseo-omp: could not update the OMP providers`.

CI runs the canary on every pull request that touches the plugin, for OMP 18.1.15, 18.8.4 and 18.10.1 (`omp-canary` in `ci.yml`). `.github/workflows/omp-latest.yml` runs it nightly against the latest OMP release and keeps one `compat-omp-latest` issue open while that fails. `.github/workflows/paseo-latest.yml` runs typecheck and the unit tests nightly against Paseo's `latest` and `beta` SDK packages and tracks failures in `compat-paseo-<channel>` issues.

The optional `local-model` compose profile adds Ollama with `qwen2.5:0.5b` for exploratory runs. It is not deterministic; assert only against the `Deterministic Canary` model.

## Manual checks

UI changes and anything the canary cannot see (the Electron-only **Open in Paseo Browser** action, Subagent controls, composer pills) are checked by hand on an isolated development daemon. Follow [AGENTS.md](AGENTS.md) for the setup; never use the default Paseo home.

## Release publication

`release-please.yml` creates GitHub releases and publishes every released plugin path to npm through trusted publishing. Stable versions use the `latest` distribution tag and the `paseo-omp-v<version>` tag format; prereleases use `next`. npm generates provenance from the GitHub Actions OIDC identity, and the workflow waits for registry propagation before succeeding. Follow the [release checklist](docs/release-checklist.md) for each release candidate.

Release Please owns package and manifest version updates. Do not edit those versions manually or retag a prerelease as stable.
