# Paseo OMP development

## Protect the user's Paseo instance

The Paseo instance that launched the current agent is production user state. During development:

- NEVER run plugin install, reload, enable, disable, update, or remove commands against the CLI default host.
- NEVER use the default `~/.paseo` home for plugin testing.
- NEVER run a bare `paseo reload`, `paseo restart`, `paseo daemon stop`, or `paseo daemon restart`.
- Unit tests and static checks do not need a daemon. Run them directly.
- Any runtime, integration, or UI check MUST use a dedicated Paseo daemon with its own home and an explicit host on every plugin command.

Omitting `--host` from a plugin command or `--home` from a daemon lifecycle command is unsafe, even when `PASEO_HOST` or `PASEO_HOME` appears to be set.

## Launch the dedicated development daemon

Run this workflow from the `paseo-omp` directory.

1. Install dependencies and typecheck before loading the plugin:

   ```sh
   bun install
   npm run typecheck
   ```

2. Use the worktree-local, ignored home at `$PWD/.paseo-dev`. Create `.paseo-dev/config.json` with:

   ```json
   {
     "version": 1,
     "pluginsEnabled": true,
     "features": {
       "webUi": {
         "enabled": true
       }
     },
     "daemon": {
       "listen": "<tailscale-ip>:0",
       "relay": {
         "enabled": false
       }
     }
   }
   ```

   Use `tailscale ip -4` for `<tailscale-ip>` so a human can open the demo from another device, and `127.0.0.1` only when there is no Tailscale address. `:0` asks the OS for an unused port. Do not copy configuration, plugins, agents, workspaces, or credentials from `~/.paseo`.

   Give OMP its own agent directory and its own `HOME` as well. `PI_CODING_AGENT_DIR` alone is not enough: OMP still reads user-level files from `$HOME/.omp` (plugins, `lsp.json`, `APPEND_SYSTEM.md`) and other tools' folders under `$HOME`, so an agent on the dev daemon would load your real plugins and MCP servers, and UI checks could edit your real `~/.omp`. A fresh directory has no model, and a bare `omp --mode rpc` refuses to start without one, so the Accounts and MCPs tabs show `omp exited with code 1`. Seed one local stub model:

   ```sh
   OMP_DEMO_HOME=$(mktemp -d)
   OMP_DEMO_DIR=$(mktemp -d)
   printf 'providers:\n  localtest:\n    baseUrl: http://127.0.0.1:9/v1\n    apiKey: not-a-real-key\n    api: openai-completions\n    models:\n      - id: stub\n        name: Stub\n        input: [text]\n        contextWindow: 8000\n        maxTokens: 1000\n' > "$OMP_DEMO_DIR/models.yml"
   printf 'modelRoles:\n  default: localtest/stub\n' > "$OMP_DEMO_DIR/config.yml"
   ```

   Pre-seed `$OMP_DEMO_DIR/mcp.json` or other state with whatever the change needs a human to try. Paseo starts `omp` agents with the daemon's whole environment, and the plugin's own `omp` runs get recognized provider credentials such as `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` from it, so launch the daemon from a shell without real keys and use the stub model. For agents that must answer, point `baseUrl` at `canary/mock-llm.ts` (`PORT=<port> bun canary/mock-llm.ts`) instead of the dead port 9.

   Agents run on Paseo's bundled `omp` provider, which Paseo ships turned off. The plugin turns it on the first time an app loads its OMP views; to have it on from the start (for example for `paseo run --provider omp` before opening the app), add `"agents": { "providers": { "omp": { "enabled": true } } }` to `.paseo-dev/config.json`. To try a profile provider, create `$OMP_DEMO_HOME/.omp/profiles/<name>/agent/` with its own `models.yml` and `config.yml`; the plugin adds `omp-<name>` the next time an app loads its OMP views. There is no `omp-plugin` provider any more.

3. Start only that home with the project-pinned Paseo CLI. The config owns the listen, relay, web UI, and plugin settings. If a `.paseo-dev` daemon from an earlier run is still up, `daemon start` returns it unchanged and the new environment never applies; once the human is done with it, stop it first with the command in step 6. Clear every variable that relocates OMP's directories (the same list as `OMP_LOCATION_ENV` in `server/omp-agents.ts`): a profile makes OMP ignore `PI_CODING_AGENT_DIR`, and `PASEO_OMP_AGENT_DIR` or `OMP_AGENT_DIR` make the plugin edit that directory instead. Also clear `CLAUDE_CONFIG_DIR`, which makes OMP load Claude's config and MCP servers, and `PI_CONFIG_FILES`, which overlays other settings files:

   ```sh
   env -u OMP_AGENT_DIR -u PASEO_OMP_AGENT_DIR -u OMP_PROFILE -u PI_PROFILE \
     -u CLAUDE_CONFIG_DIR -u PI_CONFIG_FILES \
     -u OMP_SESSION_DIR -u PI_CODING_AGENT_SESSION_DIR -u PI_CONFIG_DIR \
     -u XDG_CACHE_HOME -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_STATE_HOME \
     HOME="$OMP_DEMO_HOME" PI_CODING_AGENT_DIR="$OMP_DEMO_DIR" \
     npx --no-install paseo daemon start --home "$PWD/.paseo-dev"
   npx --no-install paseo daemon status --home "$PWD/.paseo-dev" --json
   ```

4. Read the actual `listen` value from the status response and keep it as `DEV_HOST`. Use the literal value with `--host` on every plugin command. Do not rely on `PASEO_HOST`.

   Inspect the configured plugin first:

   ```sh
   npx --no-install paseo plugin ls paseo-omp --host "$DEV_HOST" --json
   ```

   If it is absent, install the current checkout. If it exists, require its source to be `directory` and its resolved `path` to equal the current `$PWD`; only then reload it:

   ```sh
   npx --no-install paseo plugin install "$PWD" --host "$DEV_HOST"
   # or, only after confirming the configured path matches this checkout:
   npx --no-install paseo plugin reload paseo-omp --host "$DEV_HOST"
   npx --no-install paseo plugin ls paseo-omp --host "$DEV_HOST" --json
   ```

   A mismatched path or Git source is not this development checkout. Remove that entry from the dedicated host with an explicit `--host`, install `$PWD`, and inspect it again. Do not continue until the isolated instance reports `status: "running"`, no error, and the expected directory path.

5. Exercise UI behavior at `http://$DEV_HOST/`. Select **OMP** (`omp`), or **OMP · <name>** for a profile provider. Create and inspect the test agent only on `DEV_HOST`, in a scratch workspace (for example a fresh `git init` under `/tmp`), not a real project: OMP runs on Bun, which loads a `.env` from the working directory and could set the variables cleared in step 3 again. Verify the agent's recorded provider is the one you meant. Confirm error paths as well as the successful path.

6. Leave the daemon running when you finish, with the plugin installed from `$PWD` and the demo state seeded, so a human can test it. Confirm `plugin ls` still reports `status: "running"` as your last command, then report `http://$DEV_HOST/`, where to click, what is seeded, and the stop command. Run it only when the human says they are done, or to replace the daemon with a fresh one:

   ```sh
   npx --no-install paseo daemon stop --home "$PWD/.paseo-dev"
   ```

Before any daemon or plugin lifecycle command, inspect the command and verify its explicit `--home` or `--host` still points to `.paseo-dev`. The Docker canary in `canary/` is also isolated and remains the preferred full end-to-end regression environment.
