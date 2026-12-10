import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listOpen: vi.fn(),
  queryOptions: undefined as undefined | Record<string, unknown>,
  data: undefined as undefined | string[],
}));

vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => mocks.listOpen }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ ComposerPill: "ComposerPill" }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: Record<string, unknown>) => {
    mocks.queryOptions = options;
    return { data: mocks.data };
  },
}));

import type { PluginClientContext, PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { contributeSharedBrowserPill, useOpenBrowserWorkspaceIds } from "./browser-presence";

type Item = {
  id: string;
  Component: (props: PluginComposerPillItemProps) => ReactElement<{ onPress(): void }> | null;
};

function setup() {
  const remove = vi.fn();
  const open = vi.fn();
  const workspaceLayout = vi.fn(() => ({ open }));
  let item: Item | undefined;
  const client = {
    addComposerPillItem: (next: Item) => {
      item = next;
      return remove;
    },
    workspaceLayout,
  } as unknown as PluginClientContext;
  const dispose = contributeSharedBrowserPill(client);
  const render = (workspaceId: string) =>
    item!.Component({ workspaceId } as PluginComposerPillItemProps);
  return { dispose, remove, open, workspaceLayout, render };
}

beforeEach(() => {
  mocks.data = undefined;
  mocks.queryOptions = undefined;
  mocks.listOpen.mockReset();
});

describe("open browser presence", () => {
  it("polls the open workspaces through one shared query", async () => {
    mocks.listOpen.mockResolvedValue({ workspaceIds: ["ws-1"] });
    expect(useOpenBrowserWorkspaceIds()).toEqual([]);
    expect(mocks.queryOptions).toMatchObject({
      queryKey: ["shared-browser", "presence"],
      refetchInterval: 5_000,
      retry: false,
    });
    const queryFn = mocks.queryOptions!.queryFn as () => Promise<string[]>;
    await expect(queryFn()).resolves.toEqual(["ws-1"]);
    expect(mocks.listOpen).toHaveBeenCalledWith({});
    mocks.data = ["ws-1"];
    expect(useOpenBrowserWorkspaceIds()).toEqual(["ws-1"]);
  });
});

describe("shared browser composer pill", () => {
  it("shows only in workspaces with an open browser", () => {
    const { render } = setup();
    mocks.data = ["ws-1"];
    expect(render("ws-1")).not.toBeNull();
    expect(render("ws-2")).toBeNull();
  });

  it("opens the browser panel in its own workspace", () => {
    const { render, open, workspaceLayout } = setup();
    mocks.data = ["ws-1"];
    render("ws-1")!.props.onPress();
    expect(workspaceLayout).toHaveBeenCalledWith("ws-1");
    expect(open).toHaveBeenCalledWith({ panelId: "shared-browser" });
  });

  it("returns the host's removal", () => {
    const { dispose, remove } = setup();
    dispose();
    expect(remove).toHaveBeenCalledOnce();
  });
});
