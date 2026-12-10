import type { PluginAgentCommandContext } from "@getpaseo/plugin/client";
import { loadAgents, placement, title } from "./agents";
import { parseTellArguments, resolveMessageTarget, sendTell } from "./messaging";

export const TELL_PANEL_ID = "tell-agent";
const USAGE = "Usage: /tell [--interrupt] [--open] <agent or workspace> [:: <message>]";

export async function handleTellCommand({
  args,
  agent,
  paseo,
  workspaceLayout,
}: PluginAgentCommandContext & { args: string }) {
  if (!args.trim()) {
    workspaceLayout.open({ panelId: TELL_PANEL_ID, params: { agentId: agent.id } });
    return;
  }
  const parsed = parseTellArguments(args);
  if (!parsed) throw new Error(USAGE);
  const { entries } = await loadAgents(paseo);
  const resolution = resolveMessageTarget(entries, agent.id, parsed.target);
  if (resolution.kind === "none") {
    const hint = parsed.message === null ? ` ${USAGE}` : "";
    throw new Error(`No active agent matches “${parsed.target}”.${hint}`);
  }
  if (resolution.kind === "ambiguous") {
    const examples = resolution.entries
      .slice(0, 3)
      .map((entry) => `${title(entry)} (${placement(entry)})`)
      .join(", ");
    throw new Error(`More than one agent matches “${parsed.target}”: ${examples}. Refine it.`);
  }
  const target = resolution.entry.agent;
  const panel = { panelId: TELL_PANEL_ID, params: { agentId: agent.id, target: target.id } };
  if (parsed.message === null) {
    workspaceLayout.open(panel);
    return;
  }
  await sendTell(paseo, agent.id, resolution.entry, parsed.message, parsed.interrupt);
  if (!parsed.open) return;
  // A target in another workspace has no tab here; the panel shows its chat instead.
  workspaceLayout.open(
    target.workspaceId === agent.workspaceId
      ? { panelId: "paseo/agent", params: { agentId: target.id } }
      : panel,
    { placement: { type: "beside" } },
  );
}
