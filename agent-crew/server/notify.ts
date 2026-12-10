import type { PluginHookAgent, PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import type { agentCrewSettingsSchema } from "../shared/settings";

/**
 * Notifies when a subagent asks for permission or its turn fails, while the setting is on. Paseo
 * scopes dedup and rate limits per agent, so one busy crew member cannot starve the others.
 */
export function registerCrewNotifications(
  server: PluginServerContext,
  settings: PluginSettings<typeof agentCrewSettingsSchema>,
): () => void {
  async function notify(agent: PluginHookAgent, title: string, body: string, key: string) {
    if (!agent.parentAgentId || agent.background) return;
    const current = await settings.read();
    if (current.status !== "ready" || !current.values.notifyCrew) return;
    await server.notifications.send({
      title: `${agent.title?.trim() || "Subagent"} ${title}`,
      body,
      key,
      open: { type: "agent", agentId: agent.id },
    });
  }

  // Not awaited: a slow or failing send must never hold up or fail the permission prompt.
  const removePermission = server.addHook("agent.permission.before", async ({ agent, request }) => {
    notify(agent, "needs you", request.title ?? request.name, `permission:${request.id}`).catch(
      () => undefined,
    );
  });
  const removeFailure = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) => {
    if (outcome.kind !== "failed") return;
    await notify(
      agent,
      "failed",
      outcome.error.message,
      `failed:${turnId ?? `${agent.id}:${Date.now()}`}`,
    );
  });
  return () => {
    removePermission();
    removeFailure();
  };
}
