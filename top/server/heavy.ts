import type { PluginNotificationSendInput } from "@getpaseo/plugin/server";
import { formatBytes, formatCores, sessionLabel } from "../shared/format";
import type { Session } from "../shared/usage";

/** Picks the sessions that turned heavy since the last call; staying heavy picks none again. */
export function heavyTransitions() {
  let heavy = new Set<string>();
  return (sessions: readonly Session[]): Session[] => {
    const turned = sessions.filter((session) => session.heavy && !heavy.has(session.agentId));
    heavy = new Set(sessions.filter((session) => session.heavy).map((session) => session.agentId));
    return turned;
  };
}

export function heavyNotification(session: Session): PluginNotificationSendInput {
  const load = `${formatCores(session.cores)} and ${formatBytes(session.rss)} of memory`;
  return {
    title: `${sessionLabel(session)} is heavy`,
    body: `${load}, busiest: ${session.command}`,
    key: `heavy:${session.agentId}`,
    open: { type: "agent", agentId: session.agentId },
  };
}
