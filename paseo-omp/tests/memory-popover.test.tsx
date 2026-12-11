import type * as ReactModule from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

type QueryOptions = { queryKey: unknown[]; enabled?: boolean; queryFn: () => Promise<unknown> };

const state = vi.hoisted(() => ({
  provider: "omp-work",
  providers: { status: "success", data: undefined } as { status: string; data: unknown },
  queries: [] as QueryOptions[],
  loadMemory: vi.fn(async (_input: unknown) => ({ facts: [], bank: null })),
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof ReactModule>()),
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: (_agentId: string, select: (agent: object) => unknown) =>
    select({ cwd: "/work/repo", provider: state.provider }),
  useRpc: () => state.loadMemory,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: QueryOptions) => {
    if (options.queryKey[1] === "providers") return state.providers;
    state.queries.push(options);
    return { data: undefined, isLoading: false, error: null };
  },
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../client/popover-frame", () => ({ PopoverFrame: "PopoverFrame" }));

import { MemoryPopover } from "../client/memory-popover";

const PROVIDERS = {
  providers: [{ id: "omp" }, { id: "omp-work", store: { profile: "work" } }],
};
const colors = { foreground: "", foregroundMuted: "", statusDanger: "", border: "", surface1: "" };

/** Runs the popover body once and returns the memory query it set up. */
function memoryQuery(): QueryOptions {
  state.queries.length = 0;
  const props = { theme: { colors }, layout: { compact: false }, agentId: "a1" } as never;
  const frame = MemoryPopover(props) as unknown as {
    props: { children: { type: (props: unknown) => unknown; props: unknown } };
  };
  frame.props.children.type(frame.props.children.props);
  const query = state.queries[0];
  if (!query) throw new Error("the popover set up no memory query");
  return query;
}

beforeEach(() => {
  state.provider = "omp-work";
  state.providers = { status: "success", data: PROVIDERS };
  state.loadMemory.mockClear();
});

describe("memory popover store selection", () => {
  test("waits for the provider list, so a derived provider never shows the default store", () => {
    state.providers = { status: "pending", data: undefined };
    expect(memoryQuery().enabled).toBe(false);
  });

  test("does not fall back to the default store when the provider list fails", () => {
    state.providers = { status: "error", data: undefined };
    expect(memoryQuery().enabled).toBe(false);
  });

  test("reads a derived provider's own profile store once it is known", async () => {
    const query = memoryQuery();
    expect(query.enabled).toBe(true);
    expect(query.queryKey[2]).toBe("profile:work");
    await query.queryFn();
    expect(state.loadMemory).toHaveBeenCalledWith({
      cwd: "/work/repo",
      store: { profile: "work" },
    });
  });

  test("still reads the default store for an agent that is not an OMP agent", async () => {
    state.provider = "claude";
    const query = memoryQuery();
    expect(query.enabled).toBe(true);
    expect(query.queryKey[2]).toBe("default");
    await query.queryFn();
    expect(state.loadMemory).toHaveBeenCalledWith({ cwd: "/work/repo", store: undefined });
  });
});
