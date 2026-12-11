OMP adds an OMP sidebar, a workspace panel, composer pills and timeline cards for agents on Paseo's bundled `omp` provider. Choose **OMP** when creating an agent, or **OMP · <profile>** for a named OMP profile; the plugin adds those `omp-<profile>` providers to the Paseo config and turns `omp` on the first time it runs.

## Setup

- Paseo >=0.20.3 on the daemon and >=0.20.0 in each app, with Node.js 22.18 or newer on the daemon host (Paseo itself needs 22.16 or newer).
- The app asks once per host before it runs a plugin's code. Approve the prompt to load the OMP screens and pills; a General setting turns the prompt off.
- OMP 18.1.15 or newer on the daemon host, speaking RPC protocol v2. Older runtimes are rejected.
- Named OMP profiles appear as separate `OMP · <profile>` providers that extend `omp`.

## What the sidebar and panel do

- Edit OMP settings and project configuration for the default store or a named profile.
- Manage OMP's own plugins, and view quota history, memory, hub processes and a support report.
- List the logins in OMP's own credential store, add or sign one out, spend a banked reset, and steer how OMP balances agents across them, from the **Accounts** tab.
- List the MCP servers OMP connects to, add, test, enable, disable or remove them, and authorize a remote server through your browser, from the **MCPs** tab.
- See which OMP rules apply (watch, always applied, rulebook, turned off) and the file each comes from, from the read-only **Rules** tab.
- An **MCP** composer pill runs OMP's MCP management in the current session, with authorization prompts shown in the chat. **Hub**, **Memory** and **Quota** pills show hub processes, local memory and per-account quota last recorded by OMP; Paseo's Usage view shows live quota for the accounts it can read. Turn each pill on or off in the **Composer** tab.
- When a newer OMP is available, a line at the end of each OMP agent's chat says so and opens **Diagnostics**, where it installs. The line needs a Paseo app 0.20.3 or newer; older apps skip it.
- **Open OMP** has a keyboard shortcut, Mod+Shift+O by default, which you can change in Settings, Shortcuts.
- While OMP subagents run, a row under each `task` card in the conversation lists them. With **Subagent controls** turned on in the OMP **Overview** tab, each row can steer its subagent with a message or stop it after confirmation, from the agent's next open. Controls need OMP 18.4.9 or newer, are not available on Windows, and stay off for an agent whose launch another plugin already wraps.
- When an OMP rule fires during a turn of an agent on Paseo's bundled `omp` provider, a notice under that turn names the rule and the text it matched. The plugin reads this, best effort, from the end of the agent's OMP session file, which that provider does not report.
- When an agent on Paseo's bundled `omp` provider calls OMP's `lsp` tool for diagnostics, the call shows as a card grouped by file with an icon per severity. Output the plugin does not recognize keeps the original row.
- When an agent on Paseo's bundled `omp` provider generates an image with OMP's `generate_image` tool, the row shows the image with a Download button on web and desktop. The plugin reads the saved `omp-image-*` file from the daemon host's temp directory, so the image is gone once the host cleans that directory.
- When an agent on Paseo's bundled `omp` provider previews an OMP `ast_edit` rewrite, the call shows as a read-only diff card per file. It is built from the preview text and does not apply or discard anything; OMP's follow-up `xd://resolve` or `xd://reject` write stays a separate row. A preview the plugin cannot parse keeps the original row.
- OMP agents can call Paseo's orchestration tools with the optional `serverId` argument and `list_hosts` to delegate work to other connected Paseo hosts.
- The **Session limit** setting on the Overview tab refuses to open another OMP agent while that many already have open sessions.

## Upgrading from 5.x

The plugin's own `omp-plugin` provider is gone. Its provider entries are removed, and agent profiles and metadata generation that used it now use `omp` or `omp-<profile>`. Saved `omp-plugin` agents are not migrated: their OMP session files are unchanged, so import each session again on `omp` or `omp-<profile>`, for example with `paseo import <session-id> --provider omp`. Edit schedules that name `omp-plugin` by hand.

## Reads and sends

- Runs the OMP command as a process on the daemon host. Its output is passed to Paseo as produced, apart from validation and length limits.
- Reads OMP's settings, configuration, session transcripts, quota history, memory and hub state on the host, and writes OMP's settings file when you edit settings in the panel.
- Reads the accounts in OMP's credential store, and signs logins in or out and spends banked resets, only by running the `omp` command. It never reads a credential file or sees a token.
- With the default output redaction, nothing is redacted, so do not put credentials in prompts or tool output. The optional `configured-values` mode replaces configured credential values on a best-effort basis.
- Opens only http and https links, through Paseo.

## Limits

Structured output schemas, archive and unarchive, revert of files, and exact MCP tool pre-approval are not supported, and requests for them fail visibly. Changing the approval mode of a running session needs a new session.
