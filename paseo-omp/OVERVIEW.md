OMP adds an OMP sidebar, a workspace panel, composer pills and timeline cards for agents on Paseo's bundled `omp` provider. Choose **OMP** when creating an agent, or **OMP · <profile>** for a named OMP profile; the plugin adds those `omp-<profile>` providers to the Paseo config and turns `omp` on the first time it runs.

## Setup

- Paseo >=0.20.3 on the daemon and >=0.20.0 in each app, with Node.js 22.18 or newer on the daemon host (Paseo itself needs 22.16 or newer).
- The app asks once per host before it runs a plugin's code. Approve the prompt to load the OMP screens and pills; a General setting turns the prompt off.
- OMP 18.1.15 or newer on the daemon host.
- Named OMP profiles appear as separate `OMP · <profile>` providers that extend `omp`.

## What the sidebar and panel do

- Edit OMP settings and project configuration for the default store or a named profile.
- Manage OMP's own plugins, and view quota history, memory, hub processes and a support report.
- List the logins in OMP's own credential store, add or sign one out, spend a banked reset, and steer how OMP balances agents across them, from the **Accounts** tab.
- List the MCP servers OMP connects to, add, test, enable, disable or remove them, and authorize a remote server through your browser, from the **MCPs** tab.
- See which OMP rules apply (watch, always applied, rulebook, turned off) and the file each comes from, from the read-only **Rules** tab.
- An **MCP** composer pill runs OMP's MCP management in the current session, with authorization prompts shown in the chat. **Hub**, **Memory** and **Quota** pills show hub processes, local memory and per-account quota last recorded by OMP; Paseo's Usage view shows live quota for the accounts it can read. Turn each pill on or off in the **Composer** tab. With OMP 19.8.3 or later and Subagent controls on, a **Brief** pill saves OMP's local continuation brief of the session without a model call and shows where it was saved. On the same versions, a **Session** pill lists which of plan mode, advisors and extended context are on, and a **Plan mode** pill switches OMP's plan mode with `/plan on` or `/plan off`; Paseo still shows and answers plan approvals, and Fast keeps Paseo's own toggle.
- When a newer OMP is available, a line at the end of each OMP agent's chat says so and opens **Diagnostics**, where it installs. The line needs a Paseo app 0.20.3 or newer; older apps skip it.
- **Open OMP** has a keyboard shortcut, Mod+Shift+O by default, which you can change in Settings, Shortcuts.
- While OMP subagents run, a row under each `task` card in the conversation lists them. With **Subagent controls** turned on in the OMP **Overview** tab, each row can steer its subagent with a message or stop it after confirmation, from the agent's next open. Controls need OMP 18.4.9 or newer, are not available on Windows, and stay off for an agent whose launch another plugin already wraps.
- When an OMP rule fires during a turn of an agent on Paseo's bundled `omp` provider, a notice under that turn names the rule and the text it matched. The plugin reads this, best effort, from the end of the agent's OMP session file, which that provider does not report.
- When an agent on Paseo's bundled `omp` provider calls OMP's `lsp` tool for diagnostics, the call shows as a card grouped by file with an icon per severity. Output the plugin does not recognize keeps the original row.
- When an agent on Paseo's bundled `omp` provider generates an image with the `generate_image` tool of OMP before 19.9, the row shows the image with a Download button on web and desktop. The plugin reads the saved `omp-image-*` file from the daemon host's temp directory, so the image is gone once the host cleans that directory.
- When an agent on Paseo's bundled `omp` provider previews an OMP `ast_edit` rewrite, the call shows as a read-only diff card per file. It is built from the preview text and does not apply or discard anything; OMP's follow-up `xd://resolve` or `xd://reject` write stays a separate row. A preview the plugin cannot parse keeps the original row.
- When an agent on the bundled `omp` provider edits several files in one `edit` call with OMP's default edit mode, the call shows as a read-only card with each file's diff, where Paseo would otherwise show a raw row. Long diffs and paths are cut to fit the card. Single-file edits, and edits in OMP's `hashline` mode, keep Paseo's own diff row.
- OMP agents can call Paseo's orchestration tools with the optional `serverId` argument and `list_hosts` to delegate work to other connected Paseo hosts.
- The **Session limit** setting on the Overview tab refuses to open another OMP agent while that many already have open sessions.

## Upgrading from 5.x

The plugin's own `omp-plugin` provider is gone. Its provider entries are removed, and agent profiles and metadata generation that used it now use `omp` or `omp-<profile>`. A reference to a profile that no longer has a provider is left as it is and reported. Saved `omp-plugin` agents are not migrated: their OMP session files are unchanged, so import each session again on `omp` or `omp-<profile>`, for example with `paseo import <session-id> --provider omp`. Edit schedules that name `omp-plugin` by hand.

## Reads and sends

- Writes the Paseo config: once to turn `omp` on, and whenever OMP profiles appear or go, to add or remove the `omp-<profile>` entries it created. It never changes an entry it did not create.
- Runs the `omp` command on the daemon host for accounts, MCP servers, plugins, model refresh, health checks and Hub cleanup. Agents themselves run on Paseo's `omp` provider.
- Reads OMP's settings, configuration, session transcripts, quota history, memory and hub state on the host, and writes OMP's settings file when you edit settings in the panel.
- Reads the accounts in OMP's credential store, and signs logins in or out and spends banked resets, only by running the `omp` command. It never reads a credential file or sees a token.
- Nothing redacts agent output, so do not put credentials in prompts or tool output.
- Opens only http and https links, through Paseo.

## Limits

Compared with the removed `omp-plugin` provider: agent output is not redacted, Paseo starts `omp` with the daemon's whole environment, `disallowedTools` has no effect (a Paseo gap), and an attached image reaches only models that accept images. Subagent controls are opt-in, need OMP 18.4.9 or newer, and do not work on Windows. **Open in Paseo Browser** works only in the desktop app.
