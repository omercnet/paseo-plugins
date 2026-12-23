import type { usePaseo } from "@getpaseo/plugin/client";

export type PaseoApi = ReturnType<typeof usePaseo>;
export type PaseoWorkspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
export type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
type AgentSnapshot = AgentEntry["agent"];

export const PAGE_LIMIT = 200;
export const MAX_PAGES = 10;

export type CrewData = {
  entries: AgentEntry[];
  workspaceNames: ReadonlyMap<string, string>;
  truncated: boolean;
};

export async function loadAgents(
  paseo: PaseoApi,
): Promise<{ entries: AgentEntry[]; truncated: boolean }> {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.agents.list({
      filter: { includeBackground: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    entries.push(...result.entries);
    cursor = result.pageInfo.hasMore ? (result.pageInfo.nextCursor ?? undefined) : undefined;
    if (!cursor) return { entries, truncated: false };
  }
  return { entries, truncated: true };
}

async function loadWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspace[]> {
  const workspaces: PaseoWorkspace[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await paseo.workspaces.list({
      filter: { includeBackground: true },
      page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    workspaces.push(...result.entries);
    cursor = result.pageInfo.hasMore ? (result.pageInfo.nextCursor ?? undefined) : undefined;
    if (!cursor) break;
  }
  return workspaces;
}

export async function loadCrewData(paseo: PaseoApi): Promise<CrewData> {
  const [agents, workspaces] = await Promise.all([loadAgents(paseo), loadWorkspaces(paseo)]);
  return {
    entries: agents.entries,
    truncated: agents.truncated,
    workspaceNames: new Map(workspaces.map((workspace) => [workspace.id, workspace.name])),
  };
}

export function listenToCrewDirectory(paseo: PaseoApi, invalidate: () => void): () => void {
  let closed = false;
  // A list that never got its snapshot has no handle to release; only the signal removes it.
  const lifetime = new AbortController();
  const observed = {
    filter: { includeBackground: true },
    subscribe: {},
    signal: lifetime.signal,
  };
  let removeAgentObserver: (() => void) | undefined;
  let removeWorkspaceObserver: (() => void) | undefined;
  let releaseAgentSubscription: (() => Promise<void>) | undefined;
  let releaseWorkspaceSubscription: (() => Promise<void>) | undefined;

  void paseo.agents
    .list(observed)
    .then(({ subscription }) => {
      if (closed) return subscription.release();
      releaseAgentSubscription = () => subscription.release();
      removeAgentObserver = subscription.subscribe({
        snapshot: invalidate,
        update: invalidate,
      });
    })
    .catch((error: unknown) => {
      if (!closed) console.error("Agent Crew agent observation failed", error);
    });

  void paseo.workspaces
    .list(observed)
    .then(({ subscription }) => {
      if (closed) return subscription.release();
      releaseWorkspaceSubscription = () => subscription.release();
      removeWorkspaceObserver = subscription.subscribe({
        snapshot: invalidate,
        update: invalidate,
      });
    })
    .catch((error: unknown) => {
      if (!closed) console.error("Agent Crew workspace observation failed", error);
    });

  return () => {
    closed = true;
    removeAgentObserver?.();
    removeWorkspaceObserver?.();
    void releaseAgentSubscription?.();
    void releaseWorkspaceSubscription?.();
    lifetime.abort();
  };
}

// agents.list snapshots carry the parent only in this daemon-owned label. The plugin never writes
// it: detach is a daemon request that clears it server-side.
const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export type CrewState = "needs-input" | "failed" | "working" | "ready" | "idle" | "closed";

export const CREW_STATES: readonly CrewState[] = [
  "needs-input",
  "failed",
  "working",
  "ready",
  "idle",
  "closed",
];

export const CREW_STATE_LABELS: Record<CrewState, string> = {
  "needs-input": "Needs input",
  failed: "Failed",
  working: "Working",
  ready: "Ready",
  idle: "Idle",
  closed: "Closed",
};

const CREW_STATE_ORDER: Record<CrewState, number> = {
  "needs-input": 0,
  failed: 1,
  ready: 2,
  working: 3,
  idle: 4,
  closed: 5,
};

export interface CrewNode {
  entry: AgentEntry;
  depth: number;
  descendantCount: number;
  contextOnly: boolean;
  member: boolean;
  /** True when a hidden background helper sits anywhere below this agent. */
  hasHiddenDescendants: boolean;
}

export interface CrewTreeOptions {
  state: CrewState | null;
  query: string;
  workspaceNames?: ReadonlyMap<string, string>;
}

export function parentAgentId(agent: AgentSnapshot): string | null {
  const firstClass = "parentAgentId" in agent ? agent.parentAgentId : null;
  if (typeof firstClass === "string" && firstClass.trim()) return firstClass.trim();
  const label = agent.labels?.[PARENT_AGENT_ID_LABEL];
  return typeof label === "string" && label.trim().length > 0 ? label.trim() : null;
}

/** The fields crewState reads; list snapshots and the app's client-state agents both fit. */
type StateFields = {
  status: string;
  pendingPermissions?: readonly unknown[];
  attentionReason?: string | null;
  requiresAttention?: boolean;
  backgroundWork?: { count: number };
};

export function crewState(agent: StateFields): CrewState {
  if (agent.status === "error") return "failed";
  if ((agent.pendingPermissions?.length ?? 0) > 0 || agent.attentionReason === "permission") {
    return "needs-input";
  }
  // Paseo's workspace state bucket counts live background work as running.
  if (isWorking(agent) || (agent.backgroundWork?.count ?? 0) > 0) return "working";
  if (agent.requiresAttention || agent.attentionReason === "finished") return "ready";
  if (agent.status === "closed") return "closed";
  return "idle";
}

export type DeliveryChoice = "steer" | "queue" | "interrupt";

/** Idle agents get a plain send; the choice only applies to a running turn. */
export function sendOptions(running: boolean, choice: DeliveryChoice) {
  return running ? { activeTurnBehavior: choice } : undefined;
}

/** True while a turn runs: the delivery choice applies only then, not to background work. */
export function isWorking(agent: Pick<StateFields, "status">): boolean {
  return agent.status === "running" || agent.status === "initializing";
}

export function agentTitle(entry: AgentEntry): string {
  const title = entry.agent.title?.trim();
  if (title) return title;
  return `Agent ${entry.agent.id.slice(0, 8)}`;
}

export function agentAgeTimestamp(agent: AgentSnapshot): number {
  const value = agent.attentionTimestamp ?? agent.activeTurn?.startedAt ?? agent.updatedAt;
  const timestamp = Date.parse(value ?? "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function formatAge(timestamp: number, now: number): string {
  if (timestamp <= 0) return "";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1_000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function crewCounts(nodes: readonly CrewNode[]): Record<CrewState, number> {
  const counts: Record<CrewState, number> = {
    "needs-input": 0,
    failed: 0,
    working: 0,
    ready: 0,
    idle: 0,
    closed: 0,
  };
  for (const node of nodes) {
    if (node.member) counts[crewState(node.entry.agent)] += 1;
  }
  return counts;
}

function compareEntries(left: AgentEntry, right: AgentEntry): number {
  const byState =
    CREW_STATE_ORDER[crewState(left.agent)] - CREW_STATE_ORDER[crewState(right.agent)];
  if (byState !== 0) return byState;
  const byCreated = Date.parse(left.agent.createdAt) - Date.parse(right.agent.createdAt);
  if (byCreated !== 0) return byCreated;
  return left.agent.id.localeCompare(right.agent.id);
}

function matches(
  entry: AgentEntry,
  query: string,
  workspaceNames: ReadonlyMap<string, string>,
): boolean {
  if (!query) return true;
  const agent = entry.agent;
  const values = [
    agent.title,
    agent.id,
    agent.provider,
    agent.model,
    agent.cwd,
    agent.workspaceId ? workspaceNames.get(agent.workspaceId) : undefined,
    ...Object.values(agent.labels ?? {}),
  ];
  return values.some((value) => value?.toLowerCase().includes(query));
}

export function buildCrewForest(
  entries: readonly AgentEntry[],
  workspaceId: string,
  options: CrewTreeOptions = { state: null, query: "" },
): CrewNode[] {
  // Background agents are private helpers that Paseo hides from tabs, subagent tracks and default
  // lists. includeBackground still returns them, so the crew drops them here.
  const entriesById = new Map(
    entries
      .filter(
        (entry) =>
          !entry.agent.archivedAt &&
          !("background" in entry.agent && entry.agent.background === true),
      )
      .map((entry) => [entry.agent.id, entry]),
  );
  // Archiving an agent takes its background helpers with it, so remember which agents have any.
  const agentsWithHiddenDescendants = new Set<string>();
  const allById = new Map(entries.map((entry) => [entry.agent.id, entry]));
  for (const entry of entries) {
    if (entry.agent.archivedAt || !("background" in entry.agent && entry.agent.background))
      continue;
    let parent = parentAgentId(entry.agent);
    while (parent && !agentsWithHiddenDescendants.has(parent)) {
      agentsWithHiddenDescendants.add(parent);
      const next = allById.get(parent);
      parent = next ? parentAgentId(next.agent) : null;
    }
  }
  const childrenByParent = new Map<string, AgentEntry[]>();
  for (const entry of entriesById.values()) {
    const parentId = parentAgentId(entry.agent);
    if (!parentId) continue;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(entry);
    childrenByParent.set(parentId, children);
  }
  for (const children of childrenByParent.values()) children.sort(compareEntries);

  const workspaceMembers = [...entriesById.values()].filter(
    (entry) => entry.agent.workspaceId === workspaceId,
  );
  const memberIds = new Set(workspaceMembers.map((entry) => entry.agent.id));
  const descendantsToVisit = [...memberIds];
  for (let index = 0; index < descendantsToVisit.length; index += 1) {
    const agentId = descendantsToVisit[index];
    if (!agentId) continue;
    for (const child of childrenByParent.get(agentId) ?? []) {
      if (memberIds.has(child.agent.id)) continue;
      memberIds.add(child.agent.id);
      descendantsToVisit.push(child.agent.id);
    }
  }

  const contextIds = new Set<string>();
  for (const member of workspaceMembers) {
    let parentId = parentAgentId(member.agent);
    const ancestors = new Set<string>([member.agent.id]);
    while (parentId && !ancestors.has(parentId)) {
      ancestors.add(parentId);
      const parent = entriesById.get(parentId);
      if (!parent) break;
      if (!memberIds.has(parentId)) contextIds.add(parentId);
      parentId = parentAgentId(parent.agent);
    }
  }

  const visibleIds = new Set([...memberIds, ...contextIds]);
  const visibleEntries = [...visibleIds]
    .map((id) => entriesById.get(id))
    .filter((entry): entry is AgentEntry => entry !== undefined);
  const roots = visibleEntries
    .filter((entry) => {
      const parentId = parentAgentId(entry.agent);
      return !parentId || !visibleIds.has(parentId);
    })
    .sort(compareEntries);
  const query = options.query.trim().toLowerCase();
  const workspaceNames = options.workspaceNames ?? new Map<string, string>();

  function countDescendants(agentId: string): number {
    const seen = new Set([agentId]);
    const pending = [...(childrenByParent.get(agentId) ?? [])];
    let total = 0;
    while (pending.length > 0) {
      const child = pending.pop();
      if (!child || seen.has(child.agent.id) || !visibleIds.has(child.agent.id)) continue;
      seen.add(child.agent.id);
      if (memberIds.has(child.agent.id)) total += 1;
      pending.push(...(childrenByParent.get(child.agent.id) ?? []));
    }
    return total;
  }

  function visit(entry: AgentEntry, depth: number, ancestors: ReadonlySet<string>): CrewNode[] {
    if (ancestors.has(entry.agent.id)) return [];
    const nextAncestors = new Set(ancestors).add(entry.agent.id);
    const descendants = (childrenByParent.get(entry.agent.id) ?? []).flatMap((child) =>
      visibleIds.has(child.agent.id) ? visit(child, depth + 1, nextAncestors) : [],
    );
    const member = memberIds.has(entry.agent.id);
    const selfMatches =
      member &&
      (options.state === null || crewState(entry.agent) === options.state) &&
      matches(entry, query, workspaceNames);
    if (!selfMatches && descendants.length === 0) return [];
    return [
      {
        entry,
        depth,
        descendantCount: countDescendants(entry.agent.id),
        contextOnly: !selfMatches,
        hasHiddenDescendants: agentsWithHiddenDescendants.has(entry.agent.id),
        member,
      },
      ...descendants,
    ];
  }

  const nodes: CrewNode[] = [];
  const emittedIds = new Set<string>();
  function appendTree(entry: AgentEntry) {
    const tree = visit(entry, 0, new Set());
    for (const node of tree) emittedIds.add(node.entry.agent.id);
    nodes.push(...tree);
  }
  for (const root of roots) appendTree(root);
  for (const entry of visibleEntries.sort(compareEntries)) {
    if (!emittedIds.has(entry.agent.id)) appendTree(entry);
  }
  return nodes;
}

export function collapseCrewNodes(
  nodes: readonly CrewNode[],
  collapsedAgentIds: ReadonlySet<string>,
): CrewNode[] {
  const visible: CrewNode[] = [];
  let hiddenBelowDepth: number | null = null;
  for (const node of nodes) {
    if (hiddenBelowDepth !== null && node.depth > hiddenBelowDepth) continue;
    hiddenBelowDepth = null;
    visible.push(node);
    if (node.descendantCount > 0 && collapsedAgentIds.has(node.entry.agent.id)) {
      hiddenBelowDepth = node.depth;
    }
  }
  return visible;
}

/** The subtree under rootAgentId, re-based to depth 0; empty when the root is not in `nodes`. */
export function focusCrewNodes(nodes: readonly CrewNode[], rootAgentId: string): CrewNode[] {
  const start = nodes.findIndex((node) => node.entry.agent.id === rootAgentId);
  const root = nodes[start];
  if (!root) return [];
  const focused: CrewNode[] = [];
  for (const node of nodes.slice(start)) {
    if (focused.length > 0 && node.depth <= root.depth) break;
    focused.push({ ...node, depth: node.depth - root.depth });
  }
  return focused;
}

const FINISHED_STATES: Partial<Record<CrewState, true>> = { ready: true, idle: true, closed: true };

/**
 * What a press on the chat's permission bar does. Allow opens the full request first so a tool
 * call is never approved from its title alone; Deny answers at once.
 */
export function permissionBarPress(behavior: "allow" | "deny"): "review" | "deny" {
  return behavior === "allow" ? "review" : "deny";
}

/**
 * Finished subagents to archive in one go. A pick's whole branch must be finished, since archiving
 * takes same-workspace descendants with it, and nothing under a pick is picked again.
 */
export function finishedSubagents(nodes: readonly CrewNode[]): CrewNode[] {
  const picked: CrewNode[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node?.member || !parentAgentId(node.entry.agent)) continue;
    let end = index + 1;
    while (end < nodes.length && (nodes[end]?.depth ?? 0) > node.depth) end += 1;
    // A hidden background helper under the branch would be archived too but is never listed.
    const finished = nodes
      .slice(index, end)
      .every(
        (item) =>
          !item.member ||
          (FINISHED_STATES[crewState(item.entry.agent)] && !item.hasHiddenDescendants),
      );
    if (!finished) continue;
    picked.push(node);
    index = end - 1;
  }
  return picked;
}

const ATTENTION_STATES: Partial<Record<CrewState, true>> = { "needs-input": true, failed: true };

/** The member after currentAgentId, in panel order, that needs input or failed; wraps around. */
export function nextAttentionAgent(
  nodes: readonly CrewNode[],
  currentAgentId: string | null,
): AgentEntry | null {
  const waiting = nodes.filter(
    ({ entry, member }) => member && ATTENTION_STATES[crewState(entry.agent)],
  );
  const current = waiting.findIndex(({ entry }) => entry.agent.id === currentAgentId);
  return waiting[(current + 1) % waiting.length]?.entry ?? null;
}

export interface ActiveCrew {
  workspaceId: string;
  lead: AgentEntry;
  working: number;
  needsInput: number;
}

/** Crews each workspace's panel shows, kept only when a member is working or needs input. */
export function activeCrews(entries: readonly AgentEntry[]): ActiveCrew[] {
  const workspaceIds = new Set<string>();
  for (const { agent } of entries) {
    if (agent.workspaceId && !agent.archivedAt) workspaceIds.add(agent.workspaceId);
  }
  const crews: ActiveCrew[] = [];
  for (const workspaceId of workspaceIds) {
    let crew: ActiveCrew | undefined;
    for (const node of buildCrewForest(entries, workspaceId)) {
      if (node.depth === 0) {
        crew =
          node.descendantCount > 0
            ? { workspaceId, lead: node.entry, working: 0, needsInput: 0 }
            : undefined;
        if (crew) crews.push(crew);
      }
      if (!crew || !node.member) continue;
      const state = crewState(node.entry.agent);
      if (state === "working") crew.working += 1;
      if (state === "needs-input") crew.needsInput += 1;
    }
  }
  return crews.filter((crew) => crew.working + crew.needsInput > 0);
}

export type CrewPopoverNotice = "loading" | "error" | "empty";

/**
 * The note the Active crews popover shows, or null when its crew list speaks for itself. A failed
 * load always wins, even over cached crews, so an outage never reads as "no crew is active".
 */
export function crewPopoverNotice(input: {
  crewCount: number;
  isPending: boolean;
  error: unknown;
}): CrewPopoverNotice | null {
  if (input.error) return "error";
  if (input.crewCount > 0) return null;
  return input.isPending ? "loading" : "empty";
}
