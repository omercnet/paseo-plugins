import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Session } from "../shared/usage";

/** The client package is a development dependency, so the host's own SDK entry supplies the type. */
type PaseoApi = PluginHandlerContext["paseo"];

/** Re-reading every agent, archived ones included, is not free, so it is done sparingly. */
const FULL_REFRESH_MS = 30_000;
/** A session whose agent is not yet known may be a brand new agent; look again, but not constantly. */
const EARLY_REFRESH_MS = 5000;
/** Only the first ever fetch is waited for, and not forever. */
const FIRST_FETCH_TIMEOUT_MS = 3000;
/** A read that has not settled by now is abandoned and cancelled, so a hung daemon cannot block later reads. */
const REFRESH_LIFETIME_MS = 20_000;
/**
 * Archived agents far outnumber live ones and the daemon rebuilds the whole list for every page, so
 * they are read this rarely; the reads in between list only unarchived agents.
 */
const ARCHIVED_REFRESH_MS = 10 * 60_000;
const PAGE_SIZE = 200;
export const MAX_PAGES = 25;
export const MAX_SESSIONS = 10;

interface Load {
  cores: number;
  rss: number;
}

interface Entry {
  title: string | null;
  workspaceId: string | null;
  provider: string;
}

interface Known {
  agents: Map<string, Entry>;
  workspaces: Map<string, string>;
}

interface Page<T> {
  entries: T[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

/**
 * The daemon pages its lists, and an agent left off the first page must still be recognised. Aborting
 * ends the read even when the daemon never answers the page in flight, which is then ignored.
 */
async function collect<T>(
  signal: AbortSignal,
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
) {
  const aborted = new Promise<never>((_, reject) => {
    const cancel = () => reject(new Error("Daemon read cancelled"));
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  const entries: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await Promise.race([fetchPage(cursor), aborted]);
    entries.push(...result.entries);
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return entries;
}

/**
 * The process scan sees every readable process /proc lists, including agents that belong to other
 * daemons on the same machine. This keeps only the sessions of agents this daemon knows, names them
 * with the user's own agent and workspace names, and folds everything else into `other` so the
 * numbers still add up to the processes that were scanned.
 *
 * The daemon's lists are read in the background and shared between callers, so a slow daemon never
 * holds up the readings. Only the very first read is waited for, for a few seconds at most. Until
 * then, and whenever the lists have never been available, no session can be shown as this host's and
 * all of its load is reported as other load. Once read, a failed refresh keeps the last lists. A read
 * that outlives `REFRESH_LIFETIME_MS` is cancelled and replaced by the next one, and whatever the
 * abandoned read later returns is discarded. `stop` cancels the read in flight.
 */
export function createOwnership(now = Date.now, firstFetchTimeoutMs = FIRST_FETCH_TIMEOUT_MS) {
  let known: Known | null = null;
  /** Agents confirmed absent from the latest read, so they do not trigger another one. */
  let foreign = new Set<string>();
  /** Agents one unarchived-only read missed; one may have been restored mid-read, so look once more. */
  let doubted = new Set<string>();
  let fetchedAt = Number.NEGATIVE_INFINITY;
  /** Every agent, archived included, as of the last read that listed them all. */
  let everyAgent = new Map<string, Entry>();
  let everyAgentAt = Number.NEGATIVE_INFINITY;
  let inflight: { done: Promise<void>; startedAt: number; abort: AbortController } | null = null;

  const refresh = (paseo: PaseoApi, candidates: string[]) => {
    if (inflight && now() - inflight.startedAt >= REFRESH_LIFETIME_MS) {
      inflight.abort.abort();
      inflight = null;
    }
    if (inflight) return inflight.done;
    fetchedAt = now();
    const abort = new AbortController();
    const { signal } = abort;
    const run = { done: Promise.resolve(), startedAt: fetchedAt, abort };
    inflight = run;
    const withArchived = fetchedAt - everyAgentAt >= ARCHIVED_REFRESH_MS;
    run.done = (async () => {
      try {
        const [agents, workspaces] = await Promise.all([
          collect(signal, (cursor) =>
            paseo.agents.list({
              ...(withArchived ? { filter: { includeArchived: true } } : {}),
              includeBackground: true,
              // Oldest first: an agent's creation time never changes, so paging cannot skip one that
              // is busy and being updated while the pages are read.
              sort: [{ key: "created_at", direction: "asc" }],
              page: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
              signal,
            }),
          ),
          // The SDK's workspace list takes no signal; the abort stops the paging between pages.
          collect(signal, (cursor) =>
            paseo.workspaces.list({
              includeBackground: true,
              page: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
            }),
          ),
        ]);
        // An abandoned read must not overwrite what a newer one stored.
        if (inflight !== run) return;
        const listed = new Map(
          agents.map(({ agent }) => [
            agent.id,
            {
              title: agent.title ?? null,
              workspaceId: agent.workspaceId ?? null,
              provider: agent.provider,
            },
          ]),
        );
        if (withArchived) {
          everyAgent = listed;
          everyAgentAt = run.startedAt;
        }
        // An agent archived since the last full list has left the unarchived one; keep its name
        // while its sessions run, until the next full list says whether it still exists.
        const carried = withArchived
          ? []
          : candidates.flatMap((id) => {
              const entry = known?.agents.get(id);
              return entry && !listed.has(id) ? [[id, entry] as const] : [];
            });
        const next: Known = {
          agents: new Map([...everyAgent, ...carried, ...listed]),
          workspaces: new Map(
            workspaces.map((workspace) => [workspace.id, workspace.title ?? workspace.name]),
          ),
        };
        known = next;
        const missing = candidates.filter((id) => !next.agents.has(id));
        const settled = withArchived
          ? missing
          : missing.filter((id) => foreign.has(id) || doubted.has(id));
        foreign = new Set(settled);
        doubted = new Set(missing.filter((id) => !foreign.has(id)));
      } catch {
        // Keep the previous lists.
      } finally {
        if (inflight === run) inflight = null;
      }
    })();
    return run.done;
  };

  /** `limit` caps the list; sessions past it are folded into `other`. */
  const ownership = async (
    paseo: PaseoApi,
    sessions: Session[],
    other: Load,
    limit = MAX_SESSIONS,
  ) => {
    if (sessions.length === 0) return { sessions, other };

    const ids = sessions.map((session) => session.agentId);
    const age = now() - fetchedAt;
    const unseen = ids.some((id) => !known?.agents.has(id) && !foreign.has(id));
    const pending =
      age >= FULL_REFRESH_MS || (unseen && age >= EARLY_REFRESH_MS)
        ? refresh(paseo, ids)
        : inflight?.done;
    if (known === null && pending) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, firstFetchTimeoutMs);
        pending.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    const rest = { ...other };
    const own: Session[] = [];
    for (const session of sessions) {
      const agent = known?.agents.get(session.agentId);
      if (!agent) {
        rest.cores += session.cores;
        rest.rss += session.rss;
        continue;
      }
      own.push({
        ...session,
        title: agent.title,
        workspace: (agent.workspaceId && known?.workspaces.get(agent.workspaceId)) || null,
        provider: agent.provider,
      });
    }
    // Callers hand sessions over flagged first, then busiest, so the cap drops the least important.
    for (const session of own.slice(limit)) {
      rest.cores += session.cores;
      rest.rss += session.rss;
    }
    return { sessions: own.slice(0, limit), other: rest };
  };

  return Object.assign(ownership, {
    stop: () => {
      inflight?.abort.abort();
      inflight = null;
    },
  });
}
