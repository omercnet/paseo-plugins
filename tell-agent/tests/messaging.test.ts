import { describe, expect, test } from "vitest";
import { type AgentEntry, placement } from "../client/agents";
import {
  formatTellInstruction,
  messageTargets,
  parseTellArguments,
  resolveMessageTarget,
} from "../client/messaging";

type AgentOverrides = Partial<AgentEntry["agent"]>;
type ProjectOverrides = Partial<AgentEntry["project"]>;

function entry(agent: AgentOverrides = {}, project: ProjectOverrides = {}): AgentEntry {
  return {
    agent: {
      id: "agent-source",
      provider: "codex",
      cwd: "/work/source",
      workspaceId: "workspace-source",
      model: "gpt-5",
      createdAt: "2026-09-10T10:00:00.000Z",
      updatedAt: "2026-09-10T11:00:00.000Z",
      lastUserMessageAt: null,
      status: "idle",
      capabilities: {},
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: "Source agent",
      labels: {},
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      ...agent,
    },
    project: {
      projectKey: "project-source",
      projectName: "Source project",
      workspaceName: "Source workspace",
      checkout: {
        cwd: "/work/source",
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

describe("cross-session target search", () => {
  const source = entry();
  const payments = entry(
    {
      id: "agent-payments",
      workspaceId: "workspace-payments",
      title: "Payments reviewer",
      updatedAt: "2026-09-10T12:00:00.000Z",
    },
    { projectName: "Backend", workspaceName: "Payments" },
  );
  const archived = entry({
    id: "agent-archived",
    title: "Payments archive",
    archivedAt: "2026-09-10T12:30:00.000Z",
  });
  const closed = entry({ id: "agent-closed", title: "Payments closed", status: "closed" });

  test("finds active and closed agents in other workspaces, excluding the source and archived agents", () => {
    expect(
      messageTargets([source, payments, archived, closed], source.agent.id, "payments"),
    ).toEqual([payments, closed]);
  });

  test("resolves a closed agent, but not an archived closed one", () => {
    const archivedClosed = entry({
      id: "agent-archived-closed",
      title: "Payments gone",
      status: "closed",
      archivedAt: "2026-09-10T12:30:00.000Z",
    });
    expect(resolveMessageTarget([source, closed], source.agent.id, "agent-closed")).toEqual({
      kind: "match",
      entry: closed,
    });
    expect(resolveMessageTarget([source, archivedClosed], source.agent.id, "gone")).toEqual({
      kind: "none",
    });
  });

  test("resolves unique id prefixes and reports ambiguous workspace searches", () => {
    expect(resolveMessageTarget([source, payments], source.agent.id, "agent-pay")).toEqual({
      kind: "match",
      entry: payments,
    });
    const second = entry(
      { id: "agent-payments-2", workspaceId: "workspace-payments", title: "Payments tester" },
      { projectName: "Backend", workspaceName: "Payments" },
    );
    const ambiguous = resolveMessageTarget([source, payments, second], source.agent.id, "payments");
    expect(ambiguous.kind).toBe("ambiguous");
  });

  test("finds and places an agent whose workspace belongs to no project", () => {
    const scratch: AgentEntry = {
      ...entry({ id: "agent-scratch", workspaceId: "workspace-scratch", title: "Scratch helper" }),
      project: null,
    };
    expect(messageTargets([source, scratch], source.agent.id, "scratch")).toEqual([scratch]);
    expect(placement(scratch)).toBe("No project");
  });
});

describe("tell command", () => {
  test("splits target and message, and allows a target alone", () => {
    expect(parseTellArguments("Payments :: Review the auth change")).toEqual({
      target: "Payments",
      message: "Review the auth change",
      interrupt: false,
      open: false,
    });
    expect(parseTellArguments("Payments")?.message).toBeNull();
    expect(parseTellArguments("Payments ::   ")).toBeNull();
    expect(parseTellArguments(":: hi")).toBeNull();
  });

  test("parses --interrupt and --open only as leading tokens, in any order", () => {
    expect(parseTellArguments("--open --interrupt Payments :: Stop now")).toEqual({
      target: "Payments",
      message: "Stop now",
      interrupt: true,
      open: true,
    });
    expect(parseTellArguments("Payments :: --interrupt keep literal")?.interrupt).toBe(false);
    expect(parseTellArguments("--interruptPayments :: x")?.target).toBe("--interruptPayments");
    expect(parseTellArguments("--interrupt :: x")).toBeNull();
  });

  test("formats an instruction for the current agent", () => {
    expect(formatTellInstruction("agent-payments", "  Please review this.  ")).toBe(
      "tell agent-payments: Please review this.",
    );
  });
});
