import { describe, expect, test, vi } from "vitest";
import type { AgentEntry, CrewNode } from "../client/crew";
import {
  activeCrews,
  agentAgeTimestamp,
  buildCrewForest,
  collapseCrewNodes,
  crewCounts,
  crewPopoverNotice,
  crewState,
  finishedSubagents,
  focusCrewNodes,
  formatAge,
  isWorking,
  listenToCrewDirectory,
  nextAttentionAgent,
  permissionBarPress,
  sendOptions,
} from "../client/crew";

function entry(
  id: string,
  parentId: string | null,
  overrides: Record<string, unknown> = {},
): AgentEntry {
  return {
    agent: {
      id,
      provider: "codex",
      cwd: "/repo",
      workspaceId: `workspace-${id}`,
      model: "gpt-5.6",
      createdAt: "2026-09-01T12:00:00.000Z",
      updatedAt: "2026-09-01T12:05:00.000Z",
      lastUserMessageAt: null,
      status: "idle",
      capabilities: {},
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      parentAgentId: parentId,
      title: id,
      ...overrides,
    },
    project: {
      projectId: "project",
      projectDisplayName: "Project",
      projectRootPath: "/repo",
      projectKind: "git",
    },
  } as unknown as AgentEntry;
}

describe("crewState", () => {
  test("uses actionable states before general lifecycle states", () => {
    expect(crewState(entry("permission", "root", { pendingPermissions: [{}] }).agent)).toBe(
      "needs-input",
    );
    expect(crewState(entry("failed", "root", { status: "error" }).agent)).toBe("failed");
    expect(crewState(entry("running", "root", { status: "running" }).agent)).toBe("working");
    expect(
      crewState(
        entry("ready", "root", {
          requiresAttention: true,
          attentionReason: "finished",
        }).agent,
      ),
    ).toBe("ready");
    expect(crewState(entry("closed", "root", { status: "closed" }).agent)).toBe("closed");
  });

  test("counts background work as working, like Paseo's running bucket", () => {
    const busy = entry("busy", "root", { backgroundWork: { count: 2 } }).agent;
    expect(crewState(busy)).toBe("working");
    expect(
      crewState(
        entry("finished-busy", "root", {
          backgroundWork: { count: 1 },
          requiresAttention: true,
          attentionReason: "finished",
        }).agent,
      ),
    ).toBe("working");
    expect(
      crewState(
        entry("asking-busy", "root", {
          backgroundWork: { count: 1 },
          pendingPermissions: [{}],
        }).agent,
      ),
    ).toBe("needs-input");
    expect(crewState(entry("drained", "root", { backgroundWork: { count: 0 } }).agent)).toBe(
      "idle",
    );
  });

  test("keeps background work out of the running-turn check that picks steer or interrupt", () => {
    const busy = entry("busy", "root", { backgroundWork: { count: 1 } }).agent;
    expect(isWorking(busy)).toBe(false);
    expect(sendOptions(isWorking(busy), "interrupt")).toBeUndefined();
    expect(isWorking(entry("running", "root", { status: "running" }).agent)).toBe(true);
  });
});

describe("buildCrewForest", () => {
  test("prefers the first-class parentAgentId field over legacy labels", () => {
    const nodes = buildCrewForest(
      [
        entry("root", null, { workspaceId: "workspace-main" }),
        entry("field-child", null, {
          workspaceId: "workspace-main",
          parentAgentId: "root",
          labels: { "paseo.parent-agent-id": "other" },
        }),
      ],
      "workspace-main",
    );

    expect(nodes.map(({ entry: item, depth }) => [item.agent.id, depth])).toEqual([
      ["root", 0],
      ["field-child", 1],
    ]);
  });

  test("leaves background helpers and their subtrees out of the tree and its totals", () => {
    const ws = { workspaceId: "ws" };
    const nodes = buildCrewForest(
      [
        entry("lead", null, ws),
        entry("worker", "lead", { ...ws, status: "running" }),
        entry("helper", "lead", { ...ws, background: true, status: "running" }),
        entry("helper-child", "helper", { ...ws, background: true, pendingPermissions: [{}] }),
        entry("solo-lead", null, ws),
        entry("solo-helper", "solo-lead", { ...ws, background: true }),
        entry("loose-helper", null, { ...ws, background: true }),
      ],
      "ws",
    );

    expect(nodes.map(({ entry: item, depth }) => [item.agent.id, depth])).toEqual([
      ["lead", 0],
      ["worker", 1],
      ["solo-lead", 0],
    ]);
    expect(nodes.map(({ descendantCount }) => descendantCount)).toEqual([1, 0, 0]);
    expect(crewCounts(nodes)).toMatchObject({ working: 1, "needs-input": 0, idle: 2 });
    expect(
      nodes.filter(({ depth, descendantCount }) => depth === 0 && descendantCount > 0),
    ).toHaveLength(1);
  });

  test("shows every workspace agent and descendants across workspaces", () => {
    const nodes = buildCrewForest(
      [
        entry("lead", null, { workspaceId: "workspace-main", status: "running" }),
        entry("remote", "lead", { workspaceId: "workspace-other", status: "error" }),
        entry("remote-child", "remote", { workspaceId: "workspace-other" }),
        entry("local-child", "lead", { workspaceId: "workspace-main" }),
        entry("solo", null, { workspaceId: "workspace-main" }),
        entry("unrelated", null, { workspaceId: "workspace-other" }),
        entry("archived", null, {
          workspaceId: "workspace-main",
          archivedAt: "2026-09-01T13:00:00.000Z",
        }),
      ],
      "workspace-main",
    );

    expect(nodes.map(({ entry: item, depth }) => [item.agent.id, depth])).toEqual([
      ["lead", 0],
      ["remote", 1],
      ["remote-child", 2],
      ["local-child", 1],
      ["solo", 0],
    ]);
    expect(nodes.every(({ member, contextOnly }) => member && !contextOnly)).toBe(true);
    expect(nodes[0]?.descendantCount).toBe(3);
    expect(crewCounts(nodes)).toMatchObject({ failed: 1, working: 1, idle: 3 });
  });

  test("keeps foreign ancestors as context and prunes unrelated branches", () => {
    const nodes = buildCrewForest(
      [
        entry("external-lead", null, { workspaceId: "workspace-platform" }),
        entry("local-worker", "external-lead", { workspaceId: "workspace-main" }),
        entry("remote-child", "local-worker", { workspaceId: "workspace-review" }),
        entry("foreign-sibling", "external-lead", { workspaceId: "workspace-platform" }),
      ],
      "workspace-main",
    );

    expect(
      nodes.map(({ entry: item, depth, member, contextOnly }) => [
        item.agent.id,
        depth,
        member,
        contextOnly,
      ]),
    ).toEqual([
      ["external-lead", 0, false, true],
      ["local-worker", 1, true, false],
      ["remote-child", 2, true, false],
    ]);
  });

  test("keeps ancestors as context when only a descendant matches", () => {
    const nodes = buildCrewForest(
      [
        entry("planner", null, { workspaceId: "workspace-main" }),
        entry("database-review", "planner", {
          title: "Review database migration",
          workspaceId: "workspace-main",
        }),
        entry("frontend", null, { workspaceId: "workspace-main" }),
      ],
      "workspace-main",
      { state: null, query: "database" },
    );

    expect(nodes.map(({ entry: item, contextOnly }) => [item.agent.id, contextOnly])).toEqual([
      ["planner", true],
      ["database-review", false],
    ]);
  });

  test("filters by state while preserving the matching branch", () => {
    const nodes = buildCrewForest(
      [
        entry("lead", null, { workspaceId: "workspace-main", status: "running" }),
        entry("blocked", "lead", {
          workspaceId: "workspace-main",
          attentionReason: "permission",
        }),
        entry("idle", null, { workspaceId: "workspace-main" }),
      ],
      "workspace-main",
      { state: "needs-input", query: "" },
    );

    expect(nodes.map(({ entry: item, contextOnly }) => [item.agent.id, contextOnly])).toEqual([
      ["lead", true],
      ["blocked", false],
    ]);
  });

  test("does not recurse forever through malformed parent cycles", () => {
    const nodes = buildCrewForest(
      [
        entry("agent-a", "agent-b", { workspaceId: "workspace-main" }),
        entry("agent-b", "agent-a", { workspaceId: "workspace-other" }),
      ],
      "workspace-main",
    );
    expect(nodes.map(({ entry: item }) => item.agent.id)).toEqual(["agent-a", "agent-b"]);
  });

  test("hides descendants of collapsed rows", () => {
    const nodes = buildCrewForest(
      [
        entry("lead", null, { workspaceId: "workspace-main" }),
        entry("worker", "lead", { workspaceId: "workspace-main" }),
        entry("grandchild", "worker", { workspaceId: "workspace-main" }),
        entry("solo", null, { workspaceId: "workspace-main" }),
      ],
      "workspace-main",
    );

    expect(
      collapseCrewNodes(nodes, new Set(["lead"])).map(({ entry: item }) => item.agent.id),
    ).toEqual(["lead", "solo"]);
  });
});

describe("age", () => {
  test("prefers attention and active-turn timestamps", () => {
    const agent = entry("worker", "root", {
      attentionTimestamp: "2026-09-01T12:04:00.000Z",
      activeTurn: { turnId: "turn", startedAt: "2026-09-01T12:03:00.000Z" },
    }).agent;
    expect(agentAgeTimestamp(agent)).toBe(Date.parse("2026-09-01T12:04:00.000Z"));
    expect(formatAge(agentAgeTimestamp(agent), Date.parse("2026-09-01T12:09:00.000Z"))).toBe("5m");
  });
});

type DirectoryObserver = {
  snapshot(snapshot: unknown): void;
  update(message: unknown): void;
};

function directoryObservation() {
  let observer: DirectoryObserver | undefined;
  const release = vi.fn(async () => {});
  const removeObserver = vi.fn(() => {
    observer = undefined;
  });
  const subscribe = vi.fn((nextObserver: DirectoryObserver) => {
    observer = nextObserver;
    observer.snapshot({});
    return removeObserver;
  });
  const list = vi.fn(async () => ({ subscription: { release, subscribe } }));

  return {
    list,
    release,
    removeObserver,
    subscribe,
    update() {
      observer?.update({});
    },
  };
}

describe("listenToCrewDirectory", () => {
  test("cancels lists still waiting for their first snapshot", () => {
    const list = vi.fn((_options: { signal: AbortSignal }) => new Promise<never>(() => {}));
    const paseo = { agents: { list }, workspaces: { list } } as unknown as Parameters<
      typeof listenToCrewDirectory
    >[0];

    listenToCrewDirectory(paseo, vi.fn())();

    expect(list.mock.calls.map(([options]) => options.signal.aborted)).toEqual([true, true]);
  });

  test("requests owned observations and invalidates from snapshots and updates", async () => {
    const agents = directoryObservation();
    const workspaces = directoryObservation();
    const invalidate = vi.fn();
    const paseo = {
      agents: { list: agents.list },
      workspaces: { list: workspaces.list },
    } as unknown as Parameters<typeof listenToCrewDirectory>[0];

    const unsubscribe = listenToCrewDirectory(paseo, invalidate);
    await vi.waitFor(() => {
      expect(agents.subscribe).toHaveBeenCalledOnce();
      expect(workspaces.subscribe).toHaveBeenCalledOnce();
    });

    expect(agents.list).toHaveBeenCalledWith({
      filter: { includeBackground: true },
      subscribe: {},
      signal: expect.any(AbortSignal),
    });
    expect(workspaces.list).toHaveBeenCalledWith({
      filter: { includeBackground: true },
      subscribe: {},
      signal: expect.any(AbortSignal),
    });
    expect(invalidate).toHaveBeenCalledTimes(2);

    agents.update();
    workspaces.update();
    expect(invalidate).toHaveBeenCalledTimes(4);
    unsubscribe();
  });

  test("removes observers and releases owned observations", async () => {
    const agents = directoryObservation();
    const workspaces = directoryObservation();
    const invalidate = vi.fn();
    const paseo = {
      agents: { list: agents.list },
      workspaces: { list: workspaces.list },
    } as unknown as Parameters<typeof listenToCrewDirectory>[0];

    const unsubscribe = listenToCrewDirectory(paseo, invalidate);
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
    unsubscribe();

    agents.update();
    workspaces.update();
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(agents.removeObserver).toHaveBeenCalledOnce();
    expect(workspaces.removeObserver).toHaveBeenCalledOnce();
    expect(agents.release).toHaveBeenCalledOnce();
    expect(workspaces.release).toHaveBeenCalledOnce();
  });
});

describe("sendOptions", () => {
  test("passes the chosen behavior only to a running turn", () => {
    expect(sendOptions(true, "steer")).toEqual({ activeTurnBehavior: "steer" });
    expect(sendOptions(true, "interrupt")).toEqual({ activeTurnBehavior: "interrupt" });
    expect(sendOptions(false, "steer")).toBeUndefined();
  });
});

describe("activeCrews", () => {
  const summary = (entries: AgentEntry[]) =>
    activeCrews(entries).map(({ workspaceId, lead, working, needsInput }) => [
      workspaceId,
      lead.agent.id,
      working,
      needsInput,
    ]);

  test("keeps crews with a working or waiting member and skips idle crews and solo agents", () => {
    const ws = { workspaceId: "ws" };
    expect(
      summary([
        entry("lead", null, ws),
        entry("worker", "lead", { ...ws, status: "running" }),
        entry("asker", "worker", { ...ws, pendingPermissions: [{}] }),
        entry("idle-lead", null, ws),
        entry("idle-child", "idle-lead", ws),
        entry("solo", null, { ...ws, status: "running" }),
        entry("archived-lead", null, { ...ws, archivedAt: "2026-09-02T00:00:00.000Z" }),
        entry("archived-child", "archived-lead", {
          ...ws,
          status: "running",
          archivedAt: "2026-09-02T00:00:00.000Z",
        }),
      ]),
    ).toEqual([["ws", "lead", 1, 1]]);
  });

  test("ignores background helpers when finding and counting active crews", () => {
    const ws = { workspaceId: "ws" };
    expect(
      summary([
        entry("lead", null, ws),
        entry("helper", "lead", { ...ws, background: true, status: "running" }),
        entry("busy-lead", null, ws),
        entry("worker", "busy-lead", { ...ws, status: "running" }),
        entry("asking-helper", "busy-lead", { ...ws, background: true, pendingPermissions: [{}] }),
      ]),
    ).toEqual([["ws", "busy-lead", 1, 0]]);
  });

  test("lists a cross-workspace crew under each panel that shows it, counting members only", () => {
    expect(
      summary([
        entry("lead", null, { workspaceId: "lead-ws", status: "running" }),
        entry("worker", "lead", { workspaceId: "worker-ws", status: "running" }),
      ]),
    ).toEqual([
      ["lead-ws", "lead", 2, 0],
      ["worker-ws", "lead", 1, 0],
    ]);
  });
});

describe("crewPopoverNotice", () => {
  test("never lets a failed load read as an empty crew list", () => {
    const error = new Error("daemon unreachable");
    // A rejected directory load has no data and is not pending.
    expect(crewPopoverNotice({ crewCount: 0, isPending: false, error })).toBe("error");
    // A failed refresh over cached crews still surfaces the failure.
    expect(crewPopoverNotice({ crewCount: 2, isPending: false, error })).toBe("error");
  });

  test("tells loading, empty and listed crews apart when nothing failed", () => {
    expect(crewPopoverNotice({ crewCount: 0, isPending: true, error: null })).toBe("loading");
    expect(crewPopoverNotice({ crewCount: 0, isPending: false, error: null })).toBe("empty");
    expect(crewPopoverNotice({ crewCount: 1, isPending: false, error: null })).toBeNull();
  });
});

describe("crew focus and bulk helpers", () => {
  const ws = { workspaceId: "ws" };
  const forest = () =>
    buildCrewForest(
      [
        entry("lead", null, ws),
        entry("done", "lead", { ...ws, requiresAttention: true, attentionReason: "finished" }),
        entry("done-child", "done", { ...ws, status: "closed" }),
        entry("busy", "lead", { ...ws, status: "idle" }),
        entry("busy-child", "busy", { ...ws, status: "running" }),
        entry("asking", "lead", { ...ws, pendingPermissions: [{}] }),
        entry("broken", "lead", { ...ws, status: "error" }),
        entry("other", null, ws),
      ],
      "ws",
    );
  const ids = (nodes: CrewNode[]) => nodes.map(({ entry: item, depth }) => [item.agent.id, depth]);

  test("focuses one subtree and re-bases its depth", () => {
    expect(ids(focusCrewNodes(forest(), "busy"))).toEqual([
      ["busy", 0],
      ["busy-child", 1],
    ]);
    expect(focusCrewNodes(forest(), "missing")).toEqual([]);
  });

  test("archives only fully finished branches, once per branch", () => {
    // done takes done-child with it; busy keeps a running child; roots are never picked.
    expect(finishedSubagents(forest()).map(({ entry: item }) => item.agent.id)).toEqual(["done"]);
  });

  test("does not bulk-archive a branch that hides a background helper", () => {
    // Archiving takes the helper along, but the dialog lists only visible agents.
    const nodes = buildCrewForest(
      [
        entry("lead", null, ws),
        entry("plain", "lead", ws),
        entry("with-helper", "lead", ws),
        entry("helper", "with-helper", { ...ws, background: true, status: "running" }),
        entry("deep", "lead", ws),
        entry("deep-child", "deep", ws),
        entry("deep-helper", "deep-child", { ...ws, background: true }),
      ],
      "ws",
    );
    expect(finishedSubagents(nodes).map(({ entry: item }) => item.agent.id)).toEqual(["plain"]);
  });

  test("Allow on the permission bar opens the request first; Deny answers at once", () => {
    expect(permissionBarPress("allow")).toBe("review");
    expect(permissionBarPress("deny")).toBe("deny");
  });

  test("cycles through agents that need input or failed", () => {
    const nodes = forest();
    expect(nextAttentionAgent(nodes, null)?.agent.id).toBe("asking");
    expect(nextAttentionAgent(nodes, "asking")?.agent.id).toBe("broken");
    expect(nextAttentionAgent(nodes, "broken")?.agent.id).toBe("asking");
    expect(nextAttentionAgent(focusCrewNodes(nodes, "busy"), null)).toBeNull();
  });
});
