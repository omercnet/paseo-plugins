import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import { ompProvidersFromConfig } from "./omp-providers";
import { OmpPublicError } from "./security";

type Paseo = PluginHookContext["paseo"];

/** Agents whose session is open or opening. A closed or failed agent holds no OMP process. */
const OPEN_STATUSES: ("initializing" | "idle" | "running")[] = ["initializing", "idle", "running"];

/**
 * How long an admitted open holds its slot before Paseo lists the agent. Paseo lists an agent only
 * after its provider session started, and a failed open runs no hook that could release the slot.
 * OMP gets 20 s to report ready, so a live launch is listed well within this, and a failed one
 * blocks its slot for at most a minute.
 */
export const OMP_SESSION_RESERVATION_MS = 60_000;

class OmpSessionLimitReached extends OmpPublicError {}

async function listOpenOmpAgents(paseo: Paseo, omp: ReadonlySet<string>): Promise<Set<string>> {
  const open = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      includeBackground: true,
      filter: { statuses: OPEN_STATUSES },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent } of page.entries) {
      if (omp.has(agent.provider)) open.add(agent.id);
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return open;
}

/**
 * Refuses an interactive open of an OMP agent while `maxSessions` other OMP agents (any provider
 * that is `omp` or extends it) hold a session: the ones Paseo lists as open, plus admitted opens
 * Paseo does not list yet. Checks run one at a time so concurrent opens cannot pass together. The
 * limit is a soft guard: when the config, the setting, or the agent list cannot be read, the open
 * goes ahead.
 */
export function registerOmpSessionLimit(
  server: Pick<PluginServerContext, "addHook">,
  readMaxSessions: () => Promise<number>,
  now: () => number = Date.now,
): () => void {
  /** Admitted opens Paseo does not list yet, by agent id, with when their slot lapses. */
  const reservations = new Map<string, number>();
  let tail: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.catch(() => undefined);
    return result;
  };

  const admit = async (agentId: string, provider: string, paseo: Paseo) => {
    const { config } = await paseo.config.get();
    const omp = new Set(ompProvidersFromConfig(config.providers).map((entry) => entry.id));
    if (!omp.has(provider)) return;
    await serialized(async () => {
      const maxSessions = await readMaxSessions();
      const listed = await listOpenOmpAgents(paseo, omp);
      const time = now();
      for (const [id, expiresAt] of reservations) {
        if (expiresAt <= time || listed.has(id)) reservations.delete(id);
      }
      reservations.delete(agentId);
      const open = [...listed].filter((id) => id !== agentId).length + reservations.size;
      if (open >= maxSessions) {
        throw new OmpSessionLimitReached(
          `OMP session limit reached (${maxSessions} open sessions). Archive idle OMP agents or raise the session limit in OMP → Overview.`,
        );
      }
      // A listed agent reopening keeps the slot it already holds.
      if (!listed.has(agentId)) reservations.set(agentId, time + OMP_SESSION_RESERVATION_MS);
    });
  };

  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.purpose !== "interactive") return;
    try {
      await admit(request.agentId, request.provider, paseo);
    } catch (error) {
      if (error instanceof OmpSessionLimitReached) throw error;
      console.error(
        `paseo-omp: could not check the OMP session limit for agent ${request.agentId} (${request.provider}); opening it anyway`,
        error,
      );
    }
  });
  const removeClose = server.addHook("agent.close.after", async ({ agent }) => {
    reservations.delete(agent.id);
  });
  return () => {
    removeOpen();
    removeClose();
  };
}
