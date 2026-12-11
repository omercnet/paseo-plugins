import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  type HubServiceOwners,
  type OwnedHubCleanupResult,
  ownedHubCleanupDependencies,
  stopOwnedHubProcesses,
} from "./hub";
import { isOmpProviderId, resolveListOmpProviders } from "./omp-providers";
import { resolveOmpExecutable } from "./omp-settings";
import type { OmpOperationalFailureReporter } from "./operational-failure-diagnostics";
import { currentOmpEnvironment, ompDaemonDir, ompHubRunDir, withOmpStore } from "./paths";
import { buildStatefulCommandEnv, defaultSpawn, runBounded } from "./provider-diagnostics";

const OMP_PS_KILL_GRACE_MS = 1_000;
const OMP_PS_MAX_OUTPUT_BYTES = 64 * 1024;

/** Stops what `owners` started in `cwd`, through the OMP store the caller selected. */
export type OwnedHubServiceStopper = (
  cwd: string,
  owners: HubServiceOwners,
) => Promise<OwnedHubCleanupResult>;

const stopOwnedServices: OwnedHubServiceStopper = async (cwd, owners) => {
  const executable = await resolveOmpExecutable();
  if (!executable) return { stopped: [], failed: [], complete: false };
  const env = buildStatefulCommandEnv(currentOmpEnvironment());
  return stopOwnedHubProcesses(
    cwd,
    owners,
    ownedHubCleanupDependencies(
      async (args, timeoutMs) => {
        const run = await runBounded(
          defaultSpawn,
          executable,
          args,
          env,
          timeoutMs,
          OMP_PS_KILL_GRACE_MS,
          OMP_PS_MAX_OUTPUT_BYTES,
          cwd,
        );
        return run.outcome === "exited" && run.exitCode === 0 && !run.cleanupFailed;
      },
      process.env.PASEO_OMP_RUN_DIR ?? ompHubRunDir(),
      process.env.PASEO_OMP_DAEMON_DIR || ompDaemonDir(),
    ),
  );
};

/**
 * When an agent on `omp` or a provider extending it closes, stops the persistent Hub services its
 * OMP session started. Paseo emits the hook only after the provider session closed, and the closed
 * agent's persistence handle names the OMP session, which OMP records as each service's owner. A
 * deleted agent can no longer be read by then, so each OMP turn remembers its session id. Only the
 * last session id is known, so services an earlier id started before a rewind or branch are left
 * running. Turn callbacks overlap, so only the agent's latest one that no close followed records
 * its id.
 */
export function registerOmpHubCleanup(
  server: Pick<PluginServerContext, "addHook">,
  report: OmpOperationalFailureReporter,
  stop: OwnedHubServiceStopper = stopOwnedServices,
): () => void {
  const sessions = new Map<string, string>();
  /** Each agent's latest turn callback still reading its session; a newer turn or a close drops it. */
  const latestTurns = new Map<string, symbol>();
  const removeTurn = server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    const turn = Symbol(agent.id);
    latestTurns.set(agent.id, turn);
    try {
      if (!(await isOmpProviderId(paseo, agent.provider))) return;
      const refreshed = await paseo.agents
        .ref(agent.id)
        .refresh()
        .catch(() => null);
      const sessionId = refreshed?.agent.persistence?.sessionId;
      if (sessionId && latestTurns.get(agent.id) === turn) sessions.set(agent.id, sessionId);
    } finally {
      if (latestTurns.get(agent.id) === turn) latestTurns.delete(agent.id);
    }
  });
  const removeClose = server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    const remembered = sessions.get(agent.id);
    sessions.delete(agent.id);
    latestTurns.delete(agent.id);
    try {
      const { providers } = await resolveListOmpProviders(paseo);
      const provider = providers.find((entry) => entry.id === agent.provider);
      if (!provider) return;
      // A rejected read is not a missing agent: fall back to the session of its last turn.
      const refreshed = await paseo.agents
        .ref(agent.id)
        .refresh()
        .catch(() => undefined);
      const sessionId = refreshed?.agent.persistence?.sessionId ?? remembered;
      if (!sessionId) {
        // An unreadable agent is a failed cleanup; a readable one that named no session had none.
        report({
          category: "session-close",
          stage: refreshed === undefined ? "hub-cleanup" : "hub-cleanup-no-session",
        });
        return;
      }
      const owners = new Map([[sessionId, Number.POSITIVE_INFINITY]]);
      const result = await withOmpStore(provider.store, () => stop(agent.cwd, owners));
      if (result.complete && result.failed.length === 0) return;
    } catch {
      // Reported below; a leftover service must never surface as a close error.
    }
    report({ category: "session-close", stage: "hub-cleanup" });
  });
  return () => {
    removeTurn();
    removeClose();
  };
}
