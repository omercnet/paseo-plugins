import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";

/**
 * Arranges a PR's workspace: its detail panel, with the agent's chat beside it when there is one.
 * Returns false when this client does not know the workspace yet (layout commands throw then), so
 * the caller can fall back to plain navigation.
 */
export function openPrWithAgent(layout: PluginWorkspaceLayout, pr: string, agentId?: string) {
  try {
    layout.open({ panelId: "pr", params: { pr } });
    if (agentId) {
      layout.open(
        { panelId: "paseo/agent", params: { agentId } },
        { placement: { type: "beside" } },
      );
    }
    return true;
  } catch {
    return false;
  }
}
