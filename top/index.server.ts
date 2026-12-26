import type {
  PluginHandlerContext,
  PluginServerContext,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import { heavyNotification, heavyTransitions } from "./server/heavy";
import { readHostId } from "./server/host-id";
import { createOwnership } from "./server/names";
import { SCAN_EVERY_MS, sessionRules } from "./server/processes";
import { startSampler } from "./server/usage";
import { type TopSettings, topSettings } from "./shared/settings";
import { getUsage } from "./shared/usage";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(topSettings);
  const defaults = topSettings.schema.parse({});
  let config: TopSettings | null = null;
  // Stored settings that no longer validate run as the defaults until the user resets them.
  const apply = (state: PluginSettingsState<typeof topSettings.schema>) => {
    config = state.status === "ready" ? state.values : defaults;
  };
  settings.read().then(apply, () => {
    config = defaults;
  });
  const unsubscribe = settings.subscribe(apply);

  const sampler = startSampler({ rules: () => sessionRules(config) });
  const ownSessions = createOwnership();
  const hostId = readHostId(server);
  // Only handlers receive the daemon API; the heavy-session watcher uses the one they were given.
  let paseo: PluginHandlerContext["paseo"] | null = null;
  server.handle(getUsage, async (_input, context) => {
    paseo = context.paseo;
    const usage = sampler.usage();
    if (!usage.sessions) return { ...usage, hostId: await hostId };
    const own = await ownSessions(context.paseo, usage.sessions, usage.other, config?.sessions);
    return { ...usage, ...own, hostId: await hostId };
  });

  const turnedHeavy = heavyTransitions();
  const watch = setInterval(async () => {
    const usage = sampler.usage();
    if (!paseo || !usage.sessions) return;
    const { sessions } = await ownSessions(paseo, usage.sessions, usage.other, Infinity);
    const turned = turnedHeavy(sessions);
    if (!config?.notify) return;
    for (const session of turned) {
      server.notifications
        .send(heavyNotification(session))
        .catch((error) => console.error("top: heavy-session notification failed", error));
    }
  }, SCAN_EVERY_MS);
  watch.unref();

  return () => {
    clearInterval(watch);
    unsubscribe();
    sampler.stop();
    ownSessions.stop();
  };
}
