import {
  type AgentEntry,
  buildRadarSnapshot,
  isHelperAgent,
  type PaseoApi,
  type PaseoWorkspace,
} from "./radar";

const PAGE_LIMIT = 200;
const MAX_PAGES = 10;

// `includeBackground` keeps user agents in background workspaces, but on hosts with background
// agents it also returns helpers, so they are dropped here.
export async function loadAgents(paseo: PaseoApi) {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.agents.list({
      includeBackground: true,
      sort: [{ key: "created_at", direction: "desc" }],
      page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    entries.push(...result.entries.filter((entry) => !isHelperAgent(entry.agent)));
    truncated = result.pageInfo.hasMore;
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!truncated || !cursor) break;
  }
  return { entries, truncated };
}

export async function loadWorkspaces(paseo: PaseoApi) {
  const entries: PaseoWorkspace[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.workspaces.list({
      includeBackground: true,
      page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    entries.push(...result.entries);
    truncated = result.pageInfo.hasMore;
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!truncated || !cursor) break;
  }
  return { entries, truncated };
}

/** The first agent on a radar row (`owner/repo#123`), or null; for a notification tap. */
export async function findPrAgent(paseo: PaseoApi, pr: string): Promise<string | null> {
  const [workspaces, agents] = await Promise.all([loadWorkspaces(paseo), loadAgents(paseo)]);
  const row = buildRadarSnapshot(workspaces.entries, agents.entries).rows.find(
    ({ id }) => id === pr,
  );
  return row?.agents[0]?.id ?? null;
}
