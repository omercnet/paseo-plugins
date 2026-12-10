Agent Crew adds an Explorer panel that shows the managed agents in a workspace as a parent and child tree, so you can see which agent is working, which needs you, and which failed. Pick a row to read and answer that agent's chat beside the tree. Archived agents are left out.

## What it can change

Selecting a row, opening an agent, and expanding rows only change the view. The embedded chat sends what you type to that agent, as its own tab would. Every other action that changes an agent asks for confirmation first: a follow-up to an idle or waiting agent, a message to a running agent (steer by default, or queue it until the turn ends, or interrupt the turn), detaching a child from its parent, archiving an agent (this can also archive its descendants in the same workspace, and the dialog says which), and archiving every finished subagent at once. Allow and Deny answer one pending permission request each, from buttons next to the chat or in the request details. Nothing is approved automatically.

A summary of a parent agent's subagents appears under its chat, with a button that opens the panel focused on that agent. **Open Agent Crew** (Mod+Shift+Y) and **Next agent that needs you** (Mod+Alt+Y) are also in the Command Center, and their keys can be changed in Settings > Shortcuts.

## Settings and reads

The plugin reads the daemon's agent and workspace lists through the plugin SDK, up to 2,000 agents, and refreshes on live updates plus a timer. Its own code makes no network requests. **Auto open** is off by default. When on, the panel opens once for each new workspace, and the workspaces already opened are recorded in `plugin-data/agent-crew/auto-open.json` under the Paseo home directory. **Notify about subagents** is off by default. When on, the daemon sends a notification when a subagent asks for permission or its turn fails.

## Limits

- Managed Paseo agents only. A provider's own subagents are not visible to plugins.
- Past 2,000 agents the panel warns that agents may be missing. Agents with no workspace appear only under a visible parent.

Supports Paseo >=0.20.3, for both the daemon and the app.
