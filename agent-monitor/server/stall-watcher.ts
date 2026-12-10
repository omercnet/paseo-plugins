import type {
  PluginHookAgent,
  PluginHookContext,
  PluginServerContext,
  PluginSettings,
} from "@getpaseo/plugin/server";
import { type monitorSettingsSchema, stalledAt } from "../shared/monitor-settings";

type Paseo = PluginHookContext["paseo"];

/**
 * Notifies once per turn when a running agent goes quiet for the configured minutes. Paseo already
 * notifies on finished, errored and permission attention; a turn that stops making progress is the
 * one attention state it does not report. Each turn arms a timer that re-reads the agent when it
 * fires, so activity in between pushes the deadline out instead of notifying.
 */
export function watchStalls(
  server: PluginServerContext,
  settings: PluginSettings<typeof monitorSettingsSchema>,
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  // Bumped whenever a turn ends or a new one starts, so a check already awaiting settings or a
  // refresh drops its result instead of notifying or re-arming for a turn that is over.
  const generation = new Map<string, number>();
  let disposed = false;
  const stop = (agentId: string) => {
    clearTimeout(timers.get(agentId));
    timers.delete(agentId);
    generation.set(agentId, (generation.get(agentId) ?? 0) + 1);
  };
  const minutesIfOn = async () => {
    const state = await settings.read();
    return state.status === "ready" && state.values.notifyStalled ? state.values.stallMinutes : 0;
  };
  const schedule = (agent: PluginHookAgent, paseo: Paseo, delayMs: number) => {
    stop(agent.id);
    timers.set(
      agent.id,
      setTimeout(() => void check(agent, paseo).catch(() => {}), delayMs),
    );
  };
  const check = async (agent: PluginHookAgent, paseo: Paseo) => {
    timers.delete(agent.id);
    const turn = generation.get(agent.id);
    const minutes = await minutesIfOn();
    const snapshot = minutes > 0 ? (await paseo.agents.ref(agent.id).refresh())?.agent : null;
    if (disposed || generation.get(agent.id) !== turn || snapshot?.status !== "running") return;
    const deadline = stalledAt(snapshot, minutes);
    // A pending permission holds the clock; look again once a full window has passed.
    if (deadline === null) return schedule(agent, paseo, minutes * 60_000);
    if (Date.now() < deadline) return schedule(agent, paseo, deadline - Date.now());
    await server.notifications.send({
      title: snapshot.title ?? agent.title ?? "Agent",
      body: `No activity for ${minutes} minutes while running`,
      key: `stalled:${agent.id}`,
      open: { type: "agent", agentId: agent.id },
    });
  };

  const stopBefore = server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    if (agent.background) return;
    const minutes = await minutesIfOn();
    if (minutes > 0) schedule(agent, paseo, minutes * 60_000);
  });
  const stopAfter = server.addHook("agent.turn.after", async ({ agent }) => stop(agent.id));
  return () => {
    disposed = true;
    stopBefore();
    stopAfter();
    for (const agentId of [...timers.keys()]) stop(agentId);
  };
}
