import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";
import contribute from "../index.client";

vi.mock("../client/paseo-beads", () => ({
  BeadPanel: () => null,
  BeadScreen: () => null,
  PaseoBeads: () => null,
}));
vi.mock("../client/ready-beads", () => ({
  ReadyBeadsItem: () => null,
  ReadyBeadsRowBadge: () => null,
}));
vi.mock("../client/active-bead", () => ({ ActiveBeadPill: () => null }));

interface Contribution {
  id?: string;
  action?: string;
  title?: unknown;
  identity?: (params: Record<string, string>) => string;
}

const HOST_METHODS = [
  "addWorkspacePanel",
  "addAction",
  "addKeybinding",
  "addCommandCenterItem",
  "addScreen",
  "addSidebarHeaderItem",
  "addWorkspaceRowBadgeItem",
  "addComposerPillItem",
];

function hostClient() {
  const registered: { method: string; contribution: Contribution }[] = [];
  const removed: string[] = [];
  const key = (method: string, { id, action }: Contribution) => `${method}:${id ?? action}`;
  const client = Object.fromEntries(
    HOST_METHODS.map((method) => [
      method,
      (contribution: Contribution) => {
        registered.push({ method, contribution });
        return () => removed.push(key(method, contribution));
      },
    ]),
  ) as unknown as PluginClientContext;
  const registeredKeys = () =>
    registered.map(({ method, contribution }) => key(method, contribution));
  const find = (method: string, id: string) =>
    registered.find((entry) => entry.method === method && entry.contribution.id === id)
      ?.contribution;
  return { client, find, registeredKeys, removed };
}

describe("client entry", () => {
  test("titles the bead screen from its params", () => {
    const { client, find } = hostClient();

    contribute(client);

    const title = find("addScreen", "bead")?.title as (params: Record<string, string>) => string;
    expect(title({ workspace: "ws-1", bead: "demo-d4f" })).toBe("demo-d4f");
    expect(title({ bead: "--help" })).toBe("Bead");
  });

  test("keys bead tabs by bead, so reopening one reveals its tab", () => {
    const { client, find } = hostClient();

    contribute(client);

    expect(find("addWorkspacePanel", "bead")?.identity?.({ bead: "demo-d4f" })).toBe("demo-d4f");
  });

  test("removes every registration on cleanup", () => {
    const { client, registeredKeys, removed } = hostClient();

    contribute(client)();
    expect(removed.sort()).toEqual(registeredKeys().sort());
  });
});
