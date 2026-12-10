import { type PluginClientContext, PluginWorkspaceUnavailableError } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";
import { addCrewActions } from "../client/actions";

const crew = vi.hoisted(() => ({
  loadAgents: vi.fn(),
  buildCrewForest: vi.fn(),
  nextAttentionAgent: vi.fn(),
}));
vi.mock("../client/crew", () => crew);

function register() {
  const actions = new Map<string, { run(context: unknown): unknown }>();
  const client = {
    addAction: (action: { id: string; run(context: unknown): unknown }) => {
      actions.set(action.id, action);
      return () => {};
    },
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
  } as unknown as PluginClientContext;
  addCrewActions(client);
  return actions.get("attention.next") as { run(context: unknown): Promise<void> };
}

const node = (agentId: string, workspaceId: string) => ({
  entry: { agent: { id: agentId, workspaceId } },
});

describe("attention.next", () => {
  test("opens the next waiting agent of this workspace after the focused tab", async () => {
    crew.loadAgents.mockResolvedValue({ entries: [], truncated: false });
    crew.buildCrewForest.mockReturnValue([node("a", "w1"), node("b", "w2")]);
    crew.nextAttentionAgent.mockReturnValue({ agent: { id: "a" } });
    const open = vi.fn();
    await register().run({
      paseo: {},
      workspace: { id: "w1" },
      workspaceLayout: {
        get: () => ({
          focusedTabId: "t",
          tabs: [{ id: "t", panelId: "paseo/agent", params: { agentId: "x" } }],
        }),
        open,
      },
    });
    expect(crew.nextAttentionAgent).toHaveBeenCalledWith([node("a", "w1")], "x");
    expect(open).toHaveBeenCalledWith({ panelId: "paseo/agent", params: { agentId: "a" } });
  });

  test("opens nothing when no agent needs attention", async () => {
    crew.loadAgents.mockResolvedValue({ entries: [], truncated: false });
    crew.buildCrewForest.mockReturnValue([]);
    crew.nextAttentionAgent.mockReturnValue(null);
    const open = vi.fn();
    await register().run({
      paseo: {},
      workspace: { id: "w1" },
      workspaceLayout: { get: () => ({ focusedTabId: null, tabs: [] }), open },
    });
    expect(crew.nextAttentionAgent).toHaveBeenCalledWith([], null);
    expect(open).not.toHaveBeenCalled();
  });

  test("ignores a workspace that closed while the agents loaded", async () => {
    crew.loadAgents.mockResolvedValue({ entries: [], truncated: false });
    crew.buildCrewForest.mockReturnValue([node("a", "w1")]);
    crew.nextAttentionAgent.mockReturnValue({ agent: { id: "a" } });
    const open = vi.fn(() => {
      throw new PluginWorkspaceUnavailableError("w1");
    });
    await expect(
      register().run({
        paseo: {},
        workspace: { id: "w1" },
        workspaceLayout: { get: () => ({ focusedTabId: null, tabs: [] }), open },
      }),
    ).resolves.toBeUndefined();
  });
});
