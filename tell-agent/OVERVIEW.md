Tell Agent lets one agent pass a message to another agent on the same Paseo host. From an agent's composer, run `/tell [--interrupt] [--open] <agent or workspace> :: <message>`. The target matches an active agent's title or ID, or a project or workspace name, and the command fails if a name matches more than one agent. Running `/tell` with no arguments, pressing Mod+Shift+M, or using the Tell agent pill opens a picker for choosing a target and writing the message. `/tell <target>` alone opens it with that target selected and its live conversation shown below. Requires Paseo 0.20.0 or later.

## How it works

The plugin does not write into the target's session. It asks the agent you are typing in (the source agent) to forward your message to the target, and the source agent carries that out. If the source agent is busy, the request steers its running turn. Put `--interrupt` first to replace its current turn instead, and `--open` to show the target's chat after sending. The source agent's forward steers the target's running turn, or waits in the target's queue until the turn ends when the provider cannot steer. The plugin refuses to tell a target back while that target still has a message queued for the source agent, so the two do not keep answering each other.

## Reads and sends

- Reads the titles, workspace and project names and IDs of agents on the host you are connected to, and the source agent's message queue.
- Sends your message and the target agent's ID to the source agent over the existing host connection.
- Only agents on the same host are reachable. It reads no files and contacts no other service.
