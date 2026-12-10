import { type PluginClientContext, PluginWorkspaceUnavailableError } from "@getpaseo/plugin/client";
import { buildCrewForest, loadAgents, nextAttentionAgent } from "./crew";

const IN_EXPLORER = { placement: { type: "explorer" } } as const;

/** Actions with their Command Center rows and default keys, editable in Settings > Shortcuts. */
export function addCrewActions(client: PluginClientContext): () => void {
  const removers = [
    client.addAction({
      id: "open",
      title: "Open Agent Crew",
      icon: "Network",
      context: "workspace",
      run: ({ workspaceLayout }) => {
        workspaceLayout.open({ panelId: "crew" }, IN_EXPLORER);
      },
    }),
    client.addAction({
      id: "open.focused",
      title: "Open crew for this agent",
      icon: "Network",
      context: "agent",
      run: ({ agent, workspaceLayout }) => {
        workspaceLayout.open({ panelId: "crew", params: { rootAgentId: agent.id } }, IN_EXPLORER);
      },
    }),
    client.addAction({
      id: "attention.next",
      title: "Next agent that needs you",
      icon: "BellRing",
      context: "workspace",
      run: async ({ paseo, workspace, workspaceLayout }) => {
        const { entries } = await loadAgents(paseo);
        // Only agents of this workspace: its layout cannot open another workspace's agent.
        const nodes = buildCrewForest(entries, workspace.id).filter(
          ({ entry }) => entry.agent.workspaceId === workspace.id,
        );
        const layout = workspaceLayout.get();
        const focused = layout.tabs.find((tab) => tab.id === layout.focusedTabId);
        const current = focused?.panelId === "paseo/agent" ? String(focused.params.agentId) : null;
        const next = nextAttentionAgent(nodes, current);
        if (!next) return;
        try {
          workspaceLayout.open({ panelId: "paseo/agent", params: { agentId: next.agent.id } });
        } catch (error) {
          // The workspace closed while the agents loaded: nothing left to open into.
          if (!(error instanceof PluginWorkspaceUnavailableError)) throw error;
        }
      },
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Shift+Y" }),
    client.addKeybinding({ action: "attention.next", combo: "Mod+Alt+Y" }),
    client.addCommandCenterItem({
      id: "open-crew",
      action: "open",
      keywords: ["agents", "subagents", "orchestration", "delegation", "workers", "workspace"],
    }),
    client.addCommandCenterItem({
      id: "open-focused-crew",
      action: "open.focused",
      keywords: ["agents", "subagents", "crew", "children"],
    }),
    client.addCommandCenterItem({
      id: "next-attention",
      action: "attention.next",
      keywords: ["agents", "permission", "failed", "needs input", "attention"],
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
