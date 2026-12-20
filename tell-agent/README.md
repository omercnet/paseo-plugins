# tell-agent

Send a message from one Paseo agent to another agent or workspace on the same daemon host.

## Demo

https://github.com/user-attachments/assets/93e67f62-67c5-4367-87ce-39da0aba7ebb

## Screenshots

Agent and workspace names are synthetic. Both PNGs were captured from an isolated Paseo test
daemon at 2× pixel density after browser DevTools verified that no private organization names
remained in the rendered page.

### Choose a target

![Tell Agent target picker](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/tell-agent/docs/images/tell-agent-picker.png)

### Compose an instruction

![Tell Agent instruction composer](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/tell-agent/docs/images/tell-agent-compose.png)

## Install

Requires Paseo 0.20.3 or later, for both the daemon and the app.

Install the npm package:

```bash
paseo plugin install npm:@omercnet/paseo-tell-agent
```

Update an npm installation by its plugin ID:

```bash
paseo plugin update tell-agent
```

Updates use the reviewed update flow to show the current and proposed revisions before asking for approval. Add `--check` to preview without applying or `--yes` to skip the approval prompt.

## Use

Run the slash command from an agent composer:

```text
/tell [--interrupt] [--open] <agent or workspace> [:: <message>]
```

For example:

```text
/tell Payments :: Review the authentication change.
```

The target can match an active agent's title or ID, or its project or workspace name. Ambiguous matches must be refined.

- `/tell` alone opens the Tell agent panel. Press Mod+Shift+M (Cmd on macOS, Ctrl elsewhere) or pick "Tell another agent" in the Command Center to open it too. You can change the keys in Settings → Shortcuts.
- `/tell <target>` without a message opens the panel with that target selected. Each target gets its own tab, titled after it.
- `--open` opens the target's chat beside the current one after sending. A target in another workspace opens in the Tell agent panel instead.
- Plugin slash commands do not run while the composer has attachments, and attachments are never forwarded.

The Tell agent pill above each agent composer opens the same picker in a popover. Once a target is selected, the panel shows that agent's live conversation under the form, so you can see what it is doing and watch your message arrive. After sending, a toast says whether the current agent was idle or busy.

`tell-agent` only searches agents connected to the same Paseo daemon host. It does not discover or contact agents on other hosts. Agents in background workspaces are hidden from discovery and get no Tell agent pill.

The plugin asks the source agent to forward the message to the resolved target. The source agent remains responsible for executing that instruction; the plugin does not inject the text directly into the target session.

If the source agent is busy, the instruction steers its running turn, and the agent picks it up at its next step, which can be after its current tool call finishes. Put `--interrupt` first to replace the source agent's current turn instead:

```text
/tell --interrupt Payments :: Stop and review the authentication change.
```

Either choice only applies to the source agent. Its forward to the target is a separate send: Paseo steers it into the target's running turn, or queues it until that turn ends when the provider cannot steer. Queued messages are stored on the host and survive a daemon restart.

How the source agent hears back depends on the Paseo version. Up to 0.21 the forward also asks Paseo to tell the source agent when the target finishes. From 0.22 a forward no longer subscribes the source agent: it hears back when the target replies with `send_agent_prompt`, and gets a finished notice only if it has subscribed to the target with `subscribe_agent`. On every version, a target that already reported back with `send_agent_prompt` sends no extra finished notice.

`tell-agent` refuses to tell a target back while that target still has a message queued for the source agent. Let it arrive first, so the two agents do not keep answering each other. `--interrupt` skips this check.

Closed agents are offered as targets. A closed agent has no live runtime but keeps its record and provider session, and a message to it resumes that session. Archived agents are never offered.

## Trust

Paseo plugins run as trusted, unsandboxed code. Installing this package trusts its code, dependencies, and future updates. Review the package and update preview before approving an installation or update.
