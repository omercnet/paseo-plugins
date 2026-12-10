import { describe, expect, test } from "vitest";
import { handleTellCommand } from "../client/tell-command";

type TellContext = Parameters<typeof handleTellCommand>[0];

const target = {
  agent: {
    id: "target-agent",
    workspaceId: "other-workspace",
    title: "Target agent",
    status: "running",
    archivedAt: null,
    updatedAt: "2026-09-10T12:00:00.000Z",
  },
  project: {
    projectName: "Other project",
    workspaceName: "Other workspace",
    checkout: { isGit: false },
  },
};

function harness(args: string, options: { queued?: unknown[]; workspaceId?: string } = {}) {
  const sent: { agentId: string; message: string; options: unknown }[] = [];
  const opened: unknown[][] = [];
  let listed = 0;
  const context = {
    args,
    agent: { id: "source-agent", workspaceId: options.workspaceId ?? "source-workspace" },
    workspaceLayout: {
      open(...call: unknown[]) {
        opened.push(call);
        return { tabId: "tab", paneId: "pane" };
      },
    },
    paseo: {
      agents: {
        async list() {
          listed += 1;
          return { entries: [target], pageInfo: { hasMore: false, nextCursor: null } };
        },
        ref(agentId: string) {
          return {
            queue: {
              async list() {
                return { held: false, items: options.queued ?? [] };
              },
            },
            async send(message: string, sendOptions?: unknown) {
              sent.push({ agentId, message, options: sendOptions });
            },
          };
        },
      },
    },
  } as unknown as TellContext;
  return { context, sent, opened, listed: () => listed };
}

describe("tell command", () => {
  test("opens the agent picker for a bare command without listing agents", async () => {
    const { context, opened, listed } = harness("   ");

    await handleTellCommand(context);

    expect(opened).toEqual([[{ panelId: "tell-agent", params: { agentId: "source-agent" } }]]);
    expect(listed()).toBe(0);
  });

  test("opens the picker on a target named without a message", async () => {
    const { context, opened, sent } = harness("target");

    await handleTellCommand(context);

    expect(sent).toEqual([]);
    expect(opened).toEqual([
      [{ panelId: "tell-agent", params: { agentId: "source-agent", target: "target-agent" } }],
    ]);
  });

  test.each([
    ["target-agent :: review this change", "steer"],
    ["--interrupt target-agent :: review this change", "interrupt"],
  ])("prompts the source session for %j with %s", async (args, activeTurnBehavior) => {
    const { context, sent, opened } = harness(args);

    await handleTellCommand(context);

    expect(sent).toEqual([
      {
        agentId: "source-agent",
        message: "tell target-agent: review this change",
        options: { activeTurnBehavior },
      },
    ]);
    expect(opened).toEqual([]);
  });

  test("--open shows the target's tab when it shares the workspace, else the panel", async () => {
    const same = harness("--open target :: hi", { workspaceId: "other-workspace" });
    await handleTellCommand(same.context);
    expect(same.opened).toEqual([
      [
        { panelId: "paseo/agent", params: { agentId: "target-agent" } },
        { placement: { type: "beside" } },
      ],
    ]);

    const other = harness("--open target :: hi");
    await handleTellCommand(other.context);
    expect(other.opened).toEqual([
      [
        { panelId: "tell-agent", params: { agentId: "source-agent", target: "target-agent" } },
        { placement: { type: "beside" } },
      ],
    ]);
  });

  test("refuses to tell back a target whose message is still queued for the source", async () => {
    const { context, sent } = harness("target :: thanks", {
      queued: [{ sender: { kind: "agent_message", agentId: "target-agent" } }],
    });

    await expect(handleTellCommand(context)).rejects.toThrow(/Target agent has a message waiting/);
    expect(sent).toEqual([]);
  });

  test("--interrupt bypasses a queued reply from the target and explains the override", async () => {
    const queued = [{ sender: { kind: "agent_message", agentId: "target-agent" } }];
    const blocked = harness("target :: thanks", { queued });

    await expect(handleTellCommand(blocked.context)).rejects.toThrow(/--interrupt/);

    const { context, sent } = harness("--interrupt target :: thanks", { queued });
    await handleTellCommand(context);

    expect(sent).toEqual([
      {
        agentId: "source-agent",
        message: "tell target-agent: thanks",
        options: { activeTurnBehavior: "interrupt" },
      },
    ]);
  });

  test("a queued finish notice from the target does not block a tell", async () => {
    const { context, sent } = harness("target :: next step", {
      queued: [
        { sender: { kind: "agent_notification", agentId: "target-agent", event: "finished" } },
      ],
    });

    await handleTellCommand(context);

    expect(sent).toHaveLength(1);
  });
});
