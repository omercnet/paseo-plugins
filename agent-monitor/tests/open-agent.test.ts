import { describe, expect, test, vi } from "vitest";
import { besideNavigation } from "../client/open-agent";

function setup(options: { currentWorkspaceId?: string; open?: () => void } = {}) {
  const base = { openAgent: vi.fn(), openWorkspace: vi.fn() };
  const open = vi.fn(options.open);
  const navigation = besideNavigation(base, {
    hostId: "srv-a",
    currentWorkspaceId: options.currentWorkspaceId,
    workspaceOf: (agentId) => (agentId === "a1" ? "ws-1" : null),
    layoutFor: () => ({ open }) as never,
  });
  return { base, open, navigation };
}

describe("besideNavigation", () => {
  test("opens the chat in the side pane and shows its workspace", () => {
    const { base, open, navigation } = setup();
    navigation.openAgent({ agentId: "a1", serverId: "srv-a" });
    expect(open).toHaveBeenCalledWith(
      { panelId: "paseo/agent", params: { agentId: "a1" } },
      { placement: { type: "beside" } },
    );
    expect(base.openWorkspace).toHaveBeenCalledWith({ workspaceId: "ws-1", serverId: "srv-a" });
    expect(base.openAgent).not.toHaveBeenCalled();
  });

  test("stays put when the monitor panel already sits in that workspace", () => {
    const { base, open, navigation } = setup({ currentWorkspaceId: "ws-1" });
    navigation.openAgent({ agentId: "a1" });
    expect(open).toHaveBeenCalled();
    expect(base.openWorkspace).not.toHaveBeenCalled();
  });

  test("falls back to a plain open for other hosts, unknown workspaces and refused opens", () => {
    const remote = setup();
    remote.navigation.openAgent({ agentId: "a1", serverId: "srv-b" });
    const unknown = setup();
    unknown.navigation.openAgent({ agentId: "a2" });
    const refused = setup({
      open: () => {
        throw new Error("unavailable");
      },
    });
    refused.navigation.openAgent({ agentId: "a1" });
    for (const { base, open } of [remote, unknown]) {
      expect(open).not.toHaveBeenCalled();
      expect(base.openAgent).toHaveBeenCalledTimes(1);
    }
    expect(refused.base.openAgent).toHaveBeenCalledWith({ agentId: "a1" });
  });

  test("does not reopen the agent when showing its workspace fails", () => {
    const { base, navigation } = setup();
    base.openWorkspace.mockImplementation(() => {
      throw new Error("no workspace");
    });
    expect(() => navigation.openAgent({ agentId: "a1" })).toThrow("no workspace");
    expect(base.openAgent).not.toHaveBeenCalled();
  });
});
