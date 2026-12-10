import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAutoOpenClaimHandler } from "./server/auto-open";
import { registerCrewNotifications } from "./server/notify";
import { claimOpenedWorkspaces } from "./shared/auto-open";
import { agentCrewSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(agentCrewSettings);
  server.handle(claimOpenedWorkspaces, createAutoOpenClaimHandler());
  return registerCrewNotifications(server, settings);
}
