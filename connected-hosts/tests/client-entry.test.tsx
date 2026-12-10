import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, it, type Mock, vi } from "vitest";
import contribute from "../index.client";

vi.mock("../client/screen", () => ({ ConnectedHostsScreen: () => null }));
vi.mock("../client/host-screen", () => ({ ConnectedHostScreen: () => null }));
vi.mock("../client/sidebar", () => ({ ConnectedHostsSidebarItem: () => null }));

interface Contribution {
  id?: string;
  action?: string;
  combo?: string;
  run?(input: { openScreen(input: unknown): void }): void;
}

describe("client entry", () => {
  it("registers screens, the sidebar row, actions and commands, and removes them all", () => {
    const removers: Mock[] = [];
    const add = () =>
      vi.fn((_contribution: Contribution) => {
        const remove = vi.fn();
        removers.push(remove);
        return remove;
      });
    const client = {
      addScreen: add(),
      addSidebarHeaderItem: add(),
      addAction: add(),
      addKeybinding: add(),
      addCommandCenterItem: add(),
      paseo: {
        hosts: {
          observe() {
            throw new Error("offline");
          },
        },
      },
    };
    const cleanup = contribute(client as unknown as PluginClientContext);

    expect(client.addScreen.mock.calls.map(([screen]) => screen.id)).toEqual([
      "connected-hosts",
      "connected-host",
    ]);
    const openScreen = vi.fn();
    for (const [action] of client.addAction.mock.calls) action.run?.({ openScreen });
    expect(openScreen.mock.calls).toEqual([
      [{ screenId: "connected-hosts" }],
      [{ screenId: "connected-hosts", params: { add: "1" } }],
    ]);
    expect(client.addKeybinding).toHaveBeenCalledWith({ action: "open", combo: "Mod+Shift+H" });
    expect(client.addCommandCenterItem.mock.calls.map(([item]) => item.action)).toEqual([
      "open",
      "add",
    ]);

    for (const remove of removers) expect(remove).not.toHaveBeenCalled();
    cleanup();
    for (const remove of removers) expect(remove).toHaveBeenCalledOnce();
  });
});
