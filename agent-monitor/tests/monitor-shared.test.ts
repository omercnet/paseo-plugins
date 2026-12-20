import { describe, expect, test } from "vitest";
import {
  type AgentEntry,
  age,
  attentionCount,
  attentionItems,
  backgroundWorkCount,
  bucketOf,
  buildRoster,
  childCounts,
  delegatedFromServerId,
  type GroupOptions,
  groupByHost,
  groupByProject,
  groupByProvider,
  indexProjects,
  type MonitorDirectory,
  matches,
  PARENT_AGENT_ID_LABEL,
  PARENT_SERVER_ID_LABEL,
  parentAgentId,
  parseBucketParam,
  permissionLabel,
  permissionResponse,
  placement,
  quickPermission,
  shouldCollapseWorkspace,
  sortEntries,
  stateLabel,
  title,
  type WorkspaceSummary,
  waitingSince,
} from "../client/monitor";

const HOST = "host-local";
const TRIAGE: GroupOptions = { floatPinned: true, agentSort: "triage", hostId: HOST };

function directory(
  workspaces: readonly WorkspaceSummary[] = [],
  projects: readonly { id: string; key?: string | null; name: string }[] = [],
): MonitorDirectory {
  return {
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    projects: indexProjects(projects),
  };
}

// Paseo 0.16 fields, declared here so the fixtures typecheck on the older SDK lines too.
// `backgroundWork` is `unknown` so tests can also feed shapes a host should never send.
type AgentOverrides = Omit<Partial<AgentEntry["agent"]>, "backgroundWork"> & {
  background?: boolean;
  backgroundWork?: unknown;
};
type ProjectOverrides = Partial<AgentEntry["project"]>;
const permission = { id: "permission-1", provider: "codex", name: "run", kind: "tool" } as const;

function entry(agent: AgentOverrides = {}, project: ProjectOverrides = {}): AgentEntry {
  return {
    agent: {
      id: "agent-123456",
      provider: "codex",
      cwd: "/work/project",
      workspaceId: "workspace-1",
      model: "gpt-5",
      createdAt: "2026-08-25T10:00:00.000Z",
      updatedAt: "2026-08-25T11:00:00.000Z",
      lastUserMessageAt: null,
      status: "idle",
      capabilities: {},
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: "Agent title",
      labels: {},
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      ...agent,
    },
    project: {
      projectKey: "project-1",
      projectName: "Project",
      workspaceName: "Workspace",
      checkout: {
        cwd: "/work/project",
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
      ...project,
    },
  } as AgentEntry;
}

describe("agent triage", () => {
  test("prioritizes closed, attention, running, and idle states correctly", () => {
    expect(bucketOf(entry({ status: "closed" }).agent)).toBe("closed");
    expect(bucketOf(entry({ status: "error" }).agent)).toBe("attention");
    expect(bucketOf(entry({ requiresAttention: true }).agent)).toBe("attention");
    expect(bucketOf(entry({ pendingPermissions: [permission] }).agent)).toBe("attention");
    expect(bucketOf(entry({ status: "initializing" }).agent)).toBe("running");
    expect(bucketOf(entry({ status: "running" }).agent)).toBe("running");
    expect(bucketOf(entry().agent)).toBe("idle");
  });

  test("reports an explicit state and the most actionable attention reason", () => {
    expect(stateLabel(entry({ pendingPermissions: [permission], status: "error" }).agent)).toBe(
      "permission",
    );
    expect(
      stateLabel(entry({ pendingPermissions: [permission, permission], status: "error" }).agent),
    ).toBe("2 permissions");
    expect(stateLabel(entry({ status: "error" }).agent)).toBe("error");
    expect(stateLabel(entry({ requiresAttention: true, attentionReason: "finished" }).agent)).toBe(
      "finished",
    );
    expect(stateLabel(entry({ requiresAttention: true, attentionReason: null }).agent)).toBe(
      "attention",
    );
    expect(stateLabel(entry({ status: "initializing" }).agent)).toBe("starting");
    expect(stateLabel(entry().agent)).toBe("idle");
  });

  test("counts live background work as running unless a permission, an error or a non-finished attention outranks it", () => {
    const work = { backgroundWork: { count: 2 } };
    expect(bucketOf(entry(work).agent)).toBe("running");
    expect(stateLabel(entry(work).agent)).toBe("2 in background");
    const finished = { ...work, requiresAttention: true, attentionReason: "finished" as const };
    expect(bucketOf(entry(finished).agent)).toBe("running");
    expect(stateLabel(entry(finished).agent)).toBe("2 in background");
    expect(bucketOf(entry({ ...work, status: "running" }).agent)).toBe("running");
    expect(stateLabel(entry({ ...work, status: "running" }).agent)).toBe("running");

    const permissionAsked = {
      ...work,
      requiresAttention: true,
      attentionReason: "permission" as const,
    };
    expect(bucketOf(entry(permissionAsked).agent)).toBe("attention");
    expect(bucketOf(entry({ ...work, pendingPermissions: [permission] }).agent)).toBe("attention");
    expect(bucketOf(entry({ ...work, status: "error" }).agent)).toBe("attention");
    expect(bucketOf(entry({ ...work, status: "closed" }).agent)).toBe("closed");
    expect(bucketOf(entry({ backgroundWork: { count: 0 } }).agent)).toBe("idle");
  });

  test("reads no background work from a missing or malformed field", () => {
    expect(backgroundWorkCount(entry().agent)).toBe(0);
    for (const backgroundWork of [null, 2, "2", {}, { count: "2" }, { count: null }]) {
      expect(backgroundWorkCount(entry({ backgroundWork }).agent)).toBe(0);
      expect(bucketOf(entry({ backgroundWork }).agent)).toBe("idle");
    }
    expect(backgroundWorkCount(entry({ backgroundWork: { count: 3 } }).agent)).toBe(3);
  });
});

describe("project grouping", () => {
  const pinnedWorkspace: WorkspaceSummary = {
    id: "workspace-pinned",
    navigationId: "workspace-pinned",
    name: "Pinned workspace",
    projectId: "project-1",
    projectName: "Alpha",
    pinned: true,
    labels: ["priority"],
    additions: 12,
    deletions: 3,
  };

  const siblingWorkspace: WorkspaceSummary = {
    id: "workspace-sibling",
    navigationId: "workspace-sibling",
    name: "Sibling workspace",
    projectId: "project-1",
    projectName: "Alpha",
    pinned: false,
    labels: [],
    additions: 0,
    deletions: 0,
  };

  test("nests workspaces under projects and puts pinned projects first", () => {
    const parent = entry(
      { id: "parent", workspaceId: "workspace-pinned", status: "idle" },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const child = entry(
      {
        id: "child",
        workspaceId: "workspace-pinned",
        status: "running",
        labels: { [PARENT_AGENT_ID_LABEL]: "parent" },
      },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const sibling = entry(
      { id: "sibling", workspaceId: "workspace-sibling", status: "running" },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "Sibling workspace" },
    );
    const unpinned = entry(
      { id: "attention", requiresAttention: true, workspaceId: "workspace-other" },
      { projectKey: "project-2", projectName: "Beta", workspaceName: "Other" },
    );
    const projects = groupByProject(
      [child, unpinned, sibling, parent],
      directory([pinnedWorkspace, siblingWorkspace]),
      TRIAGE,
    );

    expect(projects.map((project) => project.id)).toEqual(["project-1", "project-2"]);
    expect(projects[0]?.pinned).toBe(true);
    expect(projects[0]?.workspaces.map((group) => group.workspace.id)).toEqual([
      "workspace-pinned",
      "workspace-sibling",
    ]);
    expect(projects[0]?.workspaces[0]?.entries.map((item) => item.agent.id)).toEqual([
      "parent",
      "child",
    ]);
  });

  test("orders unpinned projects by triage and then name", () => {
    const attention = entry(
      { id: "attention", workspaceId: "workspace-a", requiresAttention: true },
      { projectKey: "project-a", projectName: "Attention", workspaceName: "A" },
    );
    const idleB = entry(
      { id: "idle-b", workspaceId: "workspace-b" },
      { projectKey: "project-b", projectName: "Beta", workspaceName: "Beta" },
    );
    const idleC = entry(
      { id: "idle-c", workspaceId: "workspace-c" },
      { projectKey: "project-c", projectName: "Charlie", workspaceName: "Charlie" },
    );
    const projects = groupByProject([idleC, idleB, attention], directory(), TRIAGE);

    expect(projects.map((project) => project.id)).toEqual(["project-a", "project-b", "project-c"]);
  });

  test("orders peer agents by triage and wait time", () => {
    const olderIdle = entry({ id: "older", updatedAt: "2026-08-25T10:00:00.000Z" });
    const newerIdle = entry({ id: "newer", updatedAt: "2026-08-25T11:00:00.000Z" });
    const running = entry({ id: "running", status: "running" });
    const [project] = groupByProject([olderIdle, newerIdle, running], directory(), TRIAGE);

    expect(project?.workspaces[0]?.entries.map((item) => item.agent.id)).toEqual([
      "running",
      "newer",
      "older",
    ]);
  });

  test("collapses a sole workspace that repeats the project name", () => {
    const item = entry(
      { id: "solo", workspaceId: "workspace-solo" },
      { projectKey: "project-solo", projectName: "Solo", workspaceName: "Solo" },
    );
    const [project] = groupByProject([item], directory(), TRIAGE);
    expect(project).toBeDefined();
    if (!project) throw new Error("expected project group");
    const [workspaceGroup] = project.workspaces;
    expect(workspaceGroup).toBeDefined();
    if (!workspaceGroup) throw new Error("expected workspace group");
    expect(shouldCollapseWorkspace(project, workspaceGroup.workspace)).toBe(true);
    expect(
      shouldCollapseWorkspace(
        {
          id: "project-1",
          name: "Alpha",
          pinned: false,
          workspaces: [
            { workspace: pinnedWorkspace, entries: [] },
            { workspace: siblingWorkspace, entries: [] },
          ],
        },
        pinnedWorkspace,
      ),
    ).toBe(false);
  });

  test("counts children by parent", () => {
    const children = [
      entry({ id: "child-1", labels: { [PARENT_AGENT_ID_LABEL]: "parent" } }),
      entry({ id: "child-2", labels: { [PARENT_AGENT_ID_LABEL]: "parent" } }),
    ];
    expect(childCounts(children, HOST).get("parent")).toBe(2);
  });

  describe("parent agent id", () => {
    const withParent = (parentAgentId: unknown, labels: Record<string, string> = {}) =>
      entry({ id: "c", labels, parentAgentId } as AgentOverrides).agent;

    test("prefers the first-class field over the legacy label", () => {
      const agent = withParent(" root ", { [PARENT_AGENT_ID_LABEL]: "other" });
      expect(parentAgentId(agent, HOST)).toBe("root");
    });

    test("falls back to the legacy label when the field is missing, null or blank", () => {
      const labels = { [PARENT_AGENT_ID_LABEL]: " legacy " };
      expect(parentAgentId(entry({ labels }).agent, HOST)).toBe("legacy");
      expect(parentAgentId(withParent(null, labels), HOST)).toBe("legacy");
      expect(parentAgentId(withParent("  ", labels), HOST)).toBe("legacy");
    });

    test("is null without a usable parent", () => {
      expect(parentAgentId(entry().agent, HOST)).toBeNull();
      expect(parentAgentId(withParent("", { [PARENT_AGENT_ID_LABEL]: "" }), HOST)).toBeNull();
    });

    test("counts, sorts and styles children by the first-class field and the label alike", () => {
      const firstClass = entry({ id: "a", parentAgentId: "parent" } as AgentOverrides);
      const legacy = entry({ id: "b", labels: { [PARENT_AGENT_ID_LABEL]: "parent" } });
      const root = entry({ id: "z", parentAgentId: "  " } as AgentOverrides);
      expect(childCounts([firstClass, legacy, root], HOST).get("parent")).toBe(2);
      expect(childCounts([firstClass, legacy, root], HOST).size).toBe(1);
      const sorted = [firstClass, legacy, root];
      sortEntries(sorted, "title", HOST);
      expect(sorted.map((item) => item.agent.id)).toEqual(["z", "a", "b"]);
    });

    describe("parent server label", () => {
      const local = (labels: Record<string, string>) => entry({ id: "c", labels });

      test("a label naming this host, or none at all, is a local parent", () => {
        const named = local({
          [PARENT_AGENT_ID_LABEL]: "p",
          [PARENT_SERVER_ID_LABEL]: ` ${HOST} `,
        });
        const bare = local({ [PARENT_AGENT_ID_LABEL]: "p" });
        for (const item of [named, bare]) {
          expect(parentAgentId(item.agent, HOST)).toBe("p");
          expect(delegatedFromServerId(item.agent, HOST)).toBeNull();
        }
      });

      test("a label naming another host is not resolved against local agents", () => {
        const remote = local({ [PARENT_AGENT_ID_LABEL]: "p", [PARENT_SERVER_ID_LABEL]: "host-b" });
        expect(parentAgentId(remote.agent, HOST)).toBeNull();
        expect(delegatedFromServerId(remote.agent, HOST)).toBe("host-b");
        const firstClass = entry({
          id: "d",
          parentAgentId: "p",
          labels: { [PARENT_SERVER_ID_LABEL]: "host-b" },
        } as AgentOverrides);
        expect(parentAgentId(firstClass.agent, HOST)).toBeNull();
        expect(delegatedFromServerId(firstClass.agent, HOST)).toBe("host-b");
      });

      test("a server label without a parent agent id is not a delegation", () => {
        const orphan = local({ [PARENT_SERVER_ID_LABEL]: "host-b" });
        expect(parentAgentId(orphan.agent, HOST)).toBeNull();
        expect(delegatedFromServerId(orphan.agent, HOST)).toBeNull();
      });

      test("cross-host children do not count under, or sort behind, a local agent with the same id", () => {
        const parent = entry({ id: "p", title: "Parent" });
        const localChild = entry({
          id: "local-child",
          title: "A local child",
          labels: { [PARENT_AGENT_ID_LABEL]: "p", [PARENT_SERVER_ID_LABEL]: HOST },
        });
        const remoteChild = entry({
          id: "remote-child",
          title: "Z remote child",
          labels: { [PARENT_AGENT_ID_LABEL]: "p", [PARENT_SERVER_ID_LABEL]: "host-b" },
        });
        const entries = [localChild, remoteChild, parent];
        expect(childCounts(entries, HOST).get("p")).toBe(1);
        sortEntries(entries, "title", HOST);
        expect(entries.map((item) => item.agent.id)).toEqual(["p", "remote-child", "local-child"]);
      });
    });
  });

  test("floatPinned false does not put pinned projects first", () => {
    const pinned = entry(
      { id: "pinned", workspaceId: "workspace-pinned", status: "idle" },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const attention = entry(
      { id: "attention", requiresAttention: true, workspaceId: "workspace-other" },
      { projectKey: "project-2", projectName: "Beta", workspaceName: "Other" },
    );
    const projects = groupByProject([pinned, attention], directory([pinnedWorkspace]), {
      floatPinned: false,
      agentSort: "triage",
      hostId: HOST,
    });

    expect(projects.map((project) => project.id)).toEqual(["project-2", "project-1"]);
  });

  test("agentSort title orders projects alphabetically", () => {
    const zebra = entry(
      { id: "z", workspaceId: "ws-z", requiresAttention: true },
      { projectKey: "project-z", projectName: "Zebra", workspaceName: "Z" },
    );
    const alpha = entry(
      { id: "a", workspaceId: "ws-a" },
      { projectKey: "project-a", projectName: "Alpha", workspaceName: "A" },
    );
    const projects = groupByProject([zebra, alpha], directory(), {
      floatPinned: true,
      agentSort: "title",
      hostId: HOST,
    });

    expect(projects.map((project) => project.name)).toEqual(["Alpha", "Zebra"]);
  });

  test("agentSort updated orders projects by their newest agent activity", () => {
    const older = entry(
      { id: "older", workspaceId: "ws-old", updatedAt: "2026-08-25T10:00:00.000Z" },
      { projectKey: "project-old", projectName: "Alpha", workspaceName: "Old" },
    );
    const newer = entry(
      { id: "newer", workspaceId: "ws-new", updatedAt: "2026-08-25T12:00:00.000Z" },
      { projectKey: "project-new", projectName: "Beta", workspaceName: "New" },
    );

    const projects = groupByProject([older, newer], directory(), {
      floatPinned: false,
      agentSort: "updated",
      hostId: HOST,
    });

    expect(projects.map((project) => project.id)).toEqual(["project-new", "project-old"]);
  });

  test("shouldCollapseWorkspace respects enabled false", () => {
    const item = entry(
      { id: "solo", workspaceId: "workspace-solo" },
      { projectKey: "project-solo", projectName: "Solo", workspaceName: "Solo" },
    );
    const [project] = groupByProject([item], directory(), TRIAGE);
    expect(project).toBeDefined();
    if (!project) throw new Error("expected project group");
    const [workspaceGroup] = project.workspaces;
    expect(workspaceGroup).toBeDefined();
    if (!workspaceGroup) throw new Error("expected workspace group");
    expect(shouldCollapseWorkspace(project, workspaceGroup.workspace, false)).toBe(false);
  });

  test("names projects from the registry, including a custom rename", () => {
    const item = entry(
      { id: "renamed", workspaceId: pinnedWorkspace.id },
      { projectKey: "key-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const projects = groupByProject(
      [item],
      directory([pinnedWorkspace], [{ id: "project-1", key: "key-1", name: "Alpha Renamed" }]),
      TRIAGE,
    );

    expect(projects.map((project) => project.name)).toEqual(["Alpha Renamed"]);
  });

  test("keeps an agent whose workspace is unlisted inside its registered project", () => {
    const listed = entry(
      { id: "listed", workspaceId: pinnedWorkspace.id },
      { projectKey: "key-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const unlisted = entry(
      { id: "unlisted", workspaceId: "workspace-unlisted" },
      { projectKey: "key-1", projectName: "Alpha", workspaceName: "Unlisted workspace" },
    );
    const projects = groupByProject(
      [listed, unlisted],
      directory([pinnedWorkspace], [{ id: "project-1", key: "key-1", name: "Alpha" }]),
      TRIAGE,
    );

    expect(projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(projects[0]?.workspaces.map((group) => group.workspace.id)).toEqual([
      "workspace-pinned",
      "workspace-unlisted",
    ]);
    expect(projects[0]?.workspaces.map((group) => group.workspace.navigationId)).toEqual([
      "workspace-pinned",
      "workspace-unlisted",
    ]);
  });

  test("merges a listed and an unlisted workspace even with no registry", () => {
    const listed = entry(
      { id: "listed", workspaceId: pinnedWorkspace.id },
      { projectKey: "key-1", projectName: "Alpha", workspaceName: "Pinned workspace" },
    );
    const unlisted = entry(
      { id: "unlisted", workspaceId: "workspace-unlisted" },
      { projectKey: "key-1", projectName: "Alpha", workspaceName: "Unlisted workspace" },
    );
    const projects = groupByProject([listed, unlisted], directory([pinnedWorkspace]), TRIAGE);

    expect(projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(projects[0]?.workspaces.map((group) => group.workspace.id)).toEqual([
      "workspace-pinned",
      "workspace-unlisted",
    ]);
  });

  test("keeps a synthetic workspace non-navigable when an agent has no workspace id", () => {
    const orphan = entry(
      { id: "orphan", workspaceId: undefined },
      { projectKey: "project-orphan", projectName: "Orphan", workspaceName: "Orphan" },
    );
    const [project] = groupByProject([orphan], directory(), TRIAGE);

    expect(project?.workspaces[0]?.workspace).toMatchObject({
      id: "agent:orphan",
      navigationId: null,
    });
  });

  test("groups agents whose workspace belongs to no project under one No project group", () => {
    const scratch = {
      ...entry({ id: "scratch", workspaceId: "workspace-scratch" }),
      project: null,
    };
    const other = { ...entry({ id: "other", workspaceId: "workspace-other" }), project: null };
    const projects = groupByProject([scratch, other], directory(), TRIAGE);

    expect(projects.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "no-project", name: "No project" },
    ]);
    expect(projects[0]?.workspaces).toHaveLength(2);
    expect(placement(scratch)).toBe("No project");
    expect(matches(scratch, "codex")).toBe(true);
  });
});

describe("buildRoster", () => {
  test("compact returns flat entries", () => {
    const older = entry({ id: "older", updatedAt: "2026-08-25T10:00:00.000Z" });
    const newer = entry({ id: "newer", updatedAt: "2026-08-25T11:00:00.000Z", status: "running" });
    const roster = buildRoster(
      [older, newer],
      directory(),
      {
        grouping: "compact",
        floatPinned: true,
        agentSort: "triage",
      },
      HOST,
    );

    expect(roster.kind).toBe("compact");
    if (roster.kind !== "compact") throw new Error("expected compact roster");
    expect(roster.entries.map((item) => item.agent.id)).toEqual(["newer", "older"]);
  });

  test("workspace returns kind workspace", () => {
    const first = entry(
      { id: "a", workspaceId: "workspace-a" },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "A" },
    );
    const second = entry(
      { id: "b", workspaceId: "workspace-b" },
      { projectKey: "project-1", projectName: "Alpha", workspaceName: "B" },
    );
    const roster = buildRoster(
      [first, second],
      directory([
        {
          id: "workspace-a",
          navigationId: "workspace-a",
          name: "A",
          projectId: "project-1",
          projectName: "Alpha",
          pinned: false,
          labels: [],
          additions: 0,
          deletions: 0,
        },
        {
          id: "workspace-b",
          navigationId: "workspace-b",
          name: "B",
          projectId: "project-1",
          projectName: "Alpha",
          pinned: false,
          labels: [],
          additions: 0,
          deletions: 0,
        },
      ]),
      { grouping: "workspace", floatPinned: true, agentSort: "title" },
      HOST,
    );

    expect(roster.kind).toBe("workspace");
    if (roster.kind !== "workspace") throw new Error("expected workspace roster");
    expect(roster.groups.map((group) => group.workspace.id)).toEqual([
      "workspace-a",
      "workspace-b",
    ]);
  });
});

describe("row presentation", () => {
  test("uses the attention timestamp before the update timestamp", () => {
    const agent = entry({
      attentionTimestamp: "2026-08-25T09:00:00.000Z",
      updatedAt: "2026-08-25T11:00:00.000Z",
    }).agent;

    expect(waitingSince(agent)).toBe(Date.parse("2026-08-25T09:00:00.000Z"));
    expect(age(waitingSince(agent), Date.parse("2026-08-25T10:30:00.000Z"))).toBe("2h");
  });

  test("formats every age boundary and invalid timestamps", () => {
    const now = Date.parse("2026-08-25T12:00:00.000Z");
    expect(age(Number.NaN, now)).toBe("");
    expect(age(now - 30_000, now)).toBe("30s");
    expect(age(now - 30 * 60_000, now)).toBe("30m");
    expect(age(now - 2 * 60 * 60_000, now)).toBe("2h");
    expect(age(now - 2 * 24 * 60 * 60_000, now)).toBe("2d");
  });

  test("uses update time and compact placement when optional details are absent", () => {
    const item = entry(
      { attentionTimestamp: null },
      { projectName: "Project", workspaceName: "Project" },
    );

    expect(waitingSince(item.agent)).toBe(Date.parse(item.agent.updatedAt));
    expect(placement(item)).toBe("Project");
    expect(matches(item, "")).toBe(true);
    expect(title(entry({ title: "Named agent" }))).toBe("Named agent");
  });

  test("formats placement, title fallback, and searchable fields", () => {
    const item = entry(
      { id: "abcdefghi", title: "  ", model: "model-x" },
      {
        projectName: "Project",
        workspaceName: "Feature",
        checkout: {
          cwd: "/work/project",
          isGit: true,
          currentBranch: "feature/pins",
          remoteUrl: null,
          worktreeRoot: "/work/project",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: "/work/project",
        },
      },
    );

    expect(title(item)).toBe("abcdefg");
    expect(placement(item)).toBe("Project / Feature · feature/pins");
    expect(matches(item, "feature")).toBe(true);
    expect(matches(item, "MODEL-X".toLowerCase())).toBe(true);
    expect(matches(item, "missing")).toBe(false);
  });
});

describe("attention summary", () => {
  test("lists only agents the dashboard buckets as attention, longest waiting first", () => {
    const items = attentionItems([
      entry({ id: "a", title: "idle one" }),
      entry({
        id: "b",
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: "2026-08-25T10:30:00.000Z",
      }),
      entry({ id: "c", status: "error", updatedAt: "2026-08-25T10:00:00.000Z" }),
      entry({ id: "d", status: "closed", requiresAttention: true }),
      entry({ id: "e", status: "running", pendingPermissions: [permission] }),
    ]);
    expect(items.map((item) => item.id)).toEqual(["c", "b", "e"]);
    expect(items.every((item) => item.since > 0)).toBe(true);
  });

  test("withholds the count while loading or when a failed host has no rows", () => {
    const items = attentionItems([entry({ id: "b", requiresAttention: true })]);
    expect(attentionCount({ items: undefined, truncated: false, failed: false })).toBeNull();
    expect(attentionCount({ items: [], truncated: false, failed: true })).toBeNull();
    expect(
      attentionCount({ items: [], truncated: false, failed: false, loading: true }),
    ).toBeNull();
    // A stand-in roster from the previous host set is still loading: its count is not this one's.
    expect(attentionCount({ items, truncated: false, failed: false, loading: true })).toBeNull();
    expect(attentionCount({ items, truncated: false, failed: false })).toEqual({
      count: 1,
      lowerBound: false,
    });
  });

  test("marks a truncated roster or a failed host as a lower bound", () => {
    const items = attentionItems([entry({ id: "b", requiresAttention: true })]);
    expect(attentionCount({ items: [], truncated: true, failed: false })).toEqual({
      count: 0,
      lowerBound: true,
    });
    expect(attentionCount({ items, truncated: false, failed: true })).toEqual({
      count: 1,
      lowerBound: true,
    });
  });

  test("parses the bucket param, treating unknown values as absent", () => {
    expect(parseBucketParam("attention")).toBe("attention");
    expect(parseBucketParam("all")).toBeNull();
    expect(parseBucketParam("bogus")).toBeUndefined();
    expect(parseBucketParam(undefined)).toBeUndefined();
  });
});

describe("roster orders", () => {
  const alpha = { serverId: "srv-a", label: "alpha" };
  const beta = { serverId: "srv-b", label: "beta" };
  const withHost = (item: AgentEntry, host: typeof alpha) =>
    ({ ...item, hostScope: host }) as AgentEntry;

  test("groups by host and keeps the host label", () => {
    const groups = groupByHost(
      [
        withHost(entry({ id: "a1" }), alpha),
        withHost(entry({ id: "b1", title: "Beta one" }), beta),
        withHost(entry({ id: "a2", title: "Alpha two" }), alpha),
      ],
      TRIAGE,
    );

    expect(groups.map((group) => group.name)).toEqual(["alpha", "beta"]);
    expect(groups[0]?.entries.map((item) => item.agent.id)).toEqual(["a1", "a2"]);
    expect(groups[1]?.entries.map((item) => item.agent.id)).toEqual(["b1"]);
  });

  test("groups by provider and sorts groups by activity", () => {
    const groups = groupByProvider(
      [
        entry({ id: "old", provider: "claude", updatedAt: "2026-08-25T09:00:00.000Z" }),
        entry({ id: "new", provider: "opencode", updatedAt: "2026-08-25T12:00:00.000Z" }),
      ],
      { ...TRIAGE, agentSort: "updated" },
    );

    expect(groups.map((group) => group.name)).toEqual(["opencode", "claude"]);
  });

  test("builds host and provider rosters", () => {
    const hostRoster = buildRoster(
      [withHost(entry(), alpha)],
      directory(),
      {
        grouping: "host",
        floatPinned: true,
        agentSort: "triage",
      },
      HOST,
    );
    expect(hostRoster.kind).toBe("host");

    const providerRoster = buildRoster(
      [entry()],
      directory(),
      {
        grouping: "provider",
        floatPinned: true,
        agentSort: "triage",
      },
      HOST,
    );
    expect(providerRoster).toMatchObject({ kind: "provider" });
  });
});

describe("permission quick actions", () => {
  test("answer only the first pending tool permission", () => {
    expect(quickPermission(entry({ pendingPermissions: [permission] }).agent)).toBe(permission);
    const question = { ...permission, kind: "question" } as const;
    expect(quickPermission(entry({ pendingPermissions: [question] }).agent)).toBeNull();
    expect(quickPermission(entry().agent)).toBeNull();
  });

  test("label an MCP call by server and tool, anything else by title or name", () => {
    expect(permissionLabel({ ...permission, mcp: { server: "github", tool: "merge" } })).toBe(
      "github · merge",
    );
    expect(permissionLabel({ ...permission, title: " Run tests " })).toBe("Run tests");
    expect(permissionLabel(permission)).toBe("run");
  });

  test("pick the provider's matching action when it offers one", () => {
    const actions = [
      { id: "yes", label: "Yes", behavior: "allow" },
      { id: "no", label: "No", behavior: "deny" },
    ] as const;
    expect(permissionResponse({ ...permission, actions: [...actions] }, true)).toEqual({
      behavior: "allow",
      selectedActionId: "yes",
    });
    expect(permissionResponse(permission, false)).toEqual({
      behavior: "deny",
      message: "Denied from the agent monitor",
    });
  });
});
