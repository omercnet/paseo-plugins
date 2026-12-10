import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createContextModeActionHandlers } from "./server/actions";
import { collectContextModeAnalytics } from "./server/analytics";
import { resolveContextModeBinary } from "./server/binary";
import { createContextModeHandlers } from "./server/handlers";
import {
  createClaudeVersionCheck,
  injectContextModeOnOpen,
  launchInjectionCandidate,
  markForLaunchInjection,
  readProviderOverrides,
} from "./server/integration";
import { createContextModeKnowledgeHandlers } from "./server/knowledge";
import { getContextModeDoctorReport } from "./shared/actions";
import { getContextModeAnalyticsDashboard } from "./shared/analytics";
import { getContextModeIntegrationAudit, getContextModeStatus } from "./shared/contracts";
import {
  fetchAndIndexContextMode,
  indexContextModePath,
  purgeContextModeKnowledge,
  resumeContextModeSession,
  searchContextModeKnowledge,
} from "./shared/knowledge";
import { contextModeSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(contextModeSettings);
  const claudeVersion = createClaudeVersionCheck();
  const handlers = createContextModeHandlers(settings, { claudeVersion });
  const knowledgeHandlers = createContextModeKnowledgeHandlers(settings);
  const actionHandlers = createContextModeActionHandlers(settings, { claudeVersion });
  server.handle(getContextModeStatus, handlers.status);
  server.handle(getContextModeIntegrationAudit, handlers.audit);
  server.handle(getContextModeAnalyticsDashboard, async (_input, context) =>
    collectContextModeAnalytics({
      providers: await readProviderOverrides(context.paseo),
      resolveVersion: async () => {
        const status = await handlers.status({ fresh: false }, context);
        return status.state === "ready" ? status.version : null;
      },
    }),
  );
  server.handle(searchContextModeKnowledge, knowledgeHandlers.search);
  server.handle(indexContextModePath, knowledgeHandlers.indexPath);
  server.handle(fetchAndIndexContextMode, knowledgeHandlers.fetchAndIndex);
  server.handle(resumeContextModeSession, knowledgeHandlers.resume);
  server.handle(purgeContextModeKnowledge, knowledgeHandlers.purge);
  server.handle(getContextModeDoctorReport, actionHandlers.doctor);
  const stopCreate = server.addHook("agent.create.before", async ({ request }) =>
    markForLaunchInjection(request),
  );
  const stopOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // Runs on every open of a marked agent: a failure here must skip the injection, not fail the open.
    try {
      if (!launchInjectionCandidate(request)) return;
      const current = await settings.read();
      if (current.status !== "ready" || !current.values.autoInject) return;
      const binary = await resolveContextModeBinary(current.values, { paseo });
      if (binary.state !== "found") return;
      return await injectContextModeOnOpen(request, current.values, binary.launch, {
        providers: await readProviderOverrides(paseo),
        claudeVersion: (provider) => claudeVersion(paseo, provider),
      });
    } catch (error) {
      console.error("[context-mode] skipped injecting on open:", error);
    }
  });
  return () => {
    stopOpen();
    stopCreate();
  };
}
