import type { PluginHookContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { ompProvidersFromConfig } from "./omp-providers";
import { OmpPublicError } from "./security";

/** Agents whose session is open or opening. A closed or failed agent holds no OMP process. */
const OPEN_STATUSES: ("initializing" | "idle" | "running")[] = ["initializing", "idle", "running"];

/**
 * Refuses an interactive open of an OMP agent while `maxSessions` other OMP agents (any provider
 * that is `omp` or extends it) have open sessions. A throwing `agent.open.before` hook fails the
 * open before the provider starts.
 */
export async function assertOmpSessionCapacity(
  request: Pick<PluginSessionOpenRequest, "agentId" | "provider" | "purpose">,
  { paseo }: Pick<PluginHookContext, "paseo">,
  maxSessions: number,
): Promise<void> {
  if (request.purpose !== "interactive") return;
  const { config } = await paseo.config.get();
  const omp = new Set(ompProvidersFromConfig(config.providers).map((provider) => provider.id));
  if (!omp.has(request.provider)) return;
  let open = 0;
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      includeBackground: true,
      filter: { statuses: OPEN_STATUSES },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent } of page.entries) {
      if (agent.id !== request.agentId && omp.has(agent.provider)) open += 1;
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  if (open >= maxSessions) {
    throw new OmpPublicError(
      `OMP session limit reached (${maxSessions} open sessions). Archive idle OMP agents or raise the session limit in OMP → Overview.`,
    );
  }
}
