import type { PluginAgentCommandContext } from "@getpaseo/plugin/client";
import { getWorkspaceBead, getWorkspaceBeads } from "../shared/beads";
import { beadPrompt, buildBeadsView } from "./beads-view";

/**
 * Puts the workspace's top ready bead in the agent's composer and focuses it. Nothing is sent: the
 * user reviews the text first. A rejection shows as the Command Center's error toast.
 */
export async function draftReadyBead({
  rpc,
  workspace,
  agent,
  composers,
}: PluginAgentCommandContext): Promise<void> {
  const snapshot = await rpc(getWorkspaceBeads, { workspaceId: workspace.id });
  if (snapshot.state !== "ready") throw new Error(snapshot.message ?? "Beads is unavailable.");
  const [next] = buildBeadsView(snapshot.issues).lanes.ready;
  if (!next) throw new Error("This workspace has no ready beads.");
  const { detail } = await rpc(getWorkspaceBead, { workspaceId: workspace.id, issueId: next.id });
  if (!detail) throw new Error(`${next.id} is no longer available.`);
  const [composer] = composers({ agentId: agent.id });
  if (!composer) throw new Error("This agent is no longer running.");
  composer.insertText(beadPrompt(detail));
  await composer.focus();
}
