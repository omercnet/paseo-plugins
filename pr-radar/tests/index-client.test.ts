import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";

vi.mock("../client/pr-radar", () => ({ PrRadar: () => null }));
vi.mock("../client/settings-screen", () => ({ PrRadarSettingsScreen: () => null }));
vi.mock("../client/sidebar", () => ({ RadarSidebar: () => null }));
vi.mock("../client/row-badge", () => ({ RadarRowBadge: () => null }));
vi.mock("../client/chat-footer", () => ({ PrChatFooter: () => null }));
vi.mock("../client/pr-panel", () => ({ PrPanel: () => null, prPanelParams: {} }));
vi.mock("../client/directory-load", () => ({ findPrAgent: vi.fn() }));

import contribute from "../index.client";

describe("client entry", () => {
  test("registers its contributions, opens the radar from the open action, and removes all on cleanup", () => {
    const registered: string[] = [];
    const removed: string[] = [];
    const actions: Array<{ id: string; run?(capabilities: unknown): void }> = [];
    const register = (method: string) => (contribution: { id?: string; action?: string }) => {
      const name = `${method}:${contribution.id ?? contribution.action}`;
      registered.push(name);
      return () => removed.push(name);
    };
    const client = {
      addSettingsScreen: register("addSettingsScreen"),
      addScreen: register("addScreen"),
      addSidebarHeaderItem: register("addSidebarHeaderItem"),
      addWorkspaceRowBadgeItem: register("addWorkspaceRowBadgeItem"),
      addChatFooterItem: register("addChatFooterItem"),
      addWorkspacePanel: register("addWorkspacePanel"),
      addAction: (action: { id: string; run?(capabilities: unknown): void }) => {
        actions.push(action);
        return register("addAction")(action);
      },
      addKeybinding: register("addKeybinding"),
      addCommandCenterItem: register("addCommandCenterItem"),
      onNotificationOpen: () => () => removed.push("onNotificationOpen"),
      openSettings: vi.fn(),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    expect(registered).toContain("addWorkspaceRowBadgeItem:bucket");
    expect(registered).toContain("addChatFooterItem:pr-status");
    expect(registered).toContain("addWorkspacePanel:pr");
    expect(registered).toContain("addCommandCenterItem:open-radar");

    const openScreen = vi.fn();
    actions.find(({ id }) => id === "open")?.run?.({ openScreen });
    expect(openScreen).toHaveBeenCalledWith({ screenId: "radar" });

    cleanup();
    expect(removed).toHaveLength(registered.length + 1);
    expect(removed[0]).toBe("onNotificationOpen");
  });
});
