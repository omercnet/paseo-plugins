import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";
import contribute from "../index.client";

vi.mock("../client/auto-open", () => ({
  createAutoOpenManager: () => ({ setEnabled: () => {}, dispose: () => {} }),
}));
vi.mock("../client/main", () => ({ AgentCrew: () => null }));
vi.mock("../client/settings-screen", () => ({ AgentCrewSettingsScreen: () => null }));
vi.mock("../client/sidebar", () => ({ createActiveCrewsItem: () => () => null }));
vi.mock("../client/chat-footer", () => ({ createCrewFooter: () => () => null }));

describe("client entry", () => {
  test("registers its contributions and removes them on cleanup", () => {
    const removed = vi.fn();
    const actions: Array<{ id: string; run(context: unknown): unknown }> = [];
    const panels: Array<{ identity(params: { rootAgentId?: string }): string }> = [];
    const settingsScreens: Array<{ Component: (props: never) => unknown }> = [];
    const client = {
      addSettingsScreen: (screen: { Component: (props: never) => unknown }) => {
        settingsScreens.push(screen);
        return removed;
      },
      addWorkspacePanel: (panel: { identity(params: { rootAgentId?: string }): string }) => {
        panels.push(panel);
        return removed;
      },
      addAction: (action: { id: string; run(context: unknown): unknown }) => {
        actions.push(action);
        return removed;
      },
      addKeybinding: () => removed,
      addCommandCenterItem: () => removed,
      addChatFooterItem: () => removed,
      addSidebarHeaderItem: () => removed,
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    expect(settingsScreens[0]?.Component({ theme: {}, layout: {} } as never)).toBeTruthy();
    expect(panels[0]?.identity({})).toBe("");
    expect(panels[0]?.identity({ rootAgentId: "lead" })).toBe("lead");

    const open = vi.fn();
    actions.find(({ id }) => id === "open")?.run({ workspaceLayout: { open } });
    actions
      .find(({ id }) => id === "open.focused")
      ?.run({
        agent: { id: "lead" },
        workspaceLayout: { open },
      });
    expect(open.mock.calls).toEqual([
      [{ panelId: "crew" }, { placement: { type: "explorer" } }],
      [{ panelId: "crew", params: { rootAgentId: "lead" } }, { placement: { type: "explorer" } }],
    ]);

    const registered = removed.mock.calls.length;
    cleanup();
    expect(removed.mock.calls.length - registered).toBe(12);
  });
});
