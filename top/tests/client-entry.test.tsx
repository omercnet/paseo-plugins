import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, it, vi } from "vitest";
import contribute from "../index.client";

vi.mock("../client/chat-footer", () => ({ AgentLoad: () => null }));
vi.mock("../client/footer", () => ({ TopFooter: () => null }));
vi.mock("../client/fleet", () => ({ joinFleet: vi.fn(() => () => undefined) }));
vi.mock("../client/hosts", () => ({
  HOSTS_SCREEN_ID: "hosts",
  HostsScreen: () => null,
  HostsSidebarItem: () => null,
}));
vi.mock("../client/screen", () => ({ TopPanel: () => null, TopScreen: () => null }));
vi.mock("../client/settings", () => ({ TopSettingsScreen: () => null }));
vi.mock("../client/usage", () => ({ SCREEN_ID: "usage" }));

describe("client entry", () => {
  it("registers every contribution, and removes each on teardown", () => {
    const names = [
      "addScreen",
      "addSidebarHeaderItem",
      "addSidebarFooterItem",
      "addWorkspacePanel",
      "addChatFooterItem",
      "addSettingsScreen",
    ] as const;
    const removers = names.map(() => vi.fn());
    const client = Object.fromEntries(names.map((name, n) => [name, vi.fn(() => removers[n])]));
    const cleanup = contribute(client as unknown as PluginClientContext);

    expect(client.addScreen).toHaveBeenCalledWith(
      expect.objectContaining({ id: "usage", title: "Top" }),
    );
    expect(client.addScreen).toHaveBeenCalledWith(expect.objectContaining({ id: "hosts" }));
    expect(client.addWorkspacePanel).toHaveBeenCalledWith(
      expect.objectContaining({ locations: ["workspace", "explorer"], minWidth: 320 }),
    );
    for (const remove of removers) expect(remove).not.toHaveBeenCalled();

    cleanup();
    const [removeScreen, ...others] = removers;
    expect(removeScreen).toHaveBeenCalledTimes(2);
    for (const remove of others) expect(remove).toHaveBeenCalledOnce();
  });
});
