import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@getpaseo/plugin/client", () => ({ usePaseo: vi.fn() }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ useToast: vi.fn() }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: {
    absoluteFillObject: {},
    create<T>(styles: T): T {
      return styles;
    },
    hairlineWidth: 1,
  },
  Text: "Text",
  View: "View",
}));
vi.mock("../client/completion-feedback", () => ({ CompletionFeedback: () => null }));
vi.mock("../client/game", () => ({ findConflicts: () => new Set() }));
vi.mock("../client/game-controls", () => ({ GameControls: () => null }));
vi.mock("../client/game-mark", () => ({ GameMark: () => null }));
vi.mock("../client/puzzle-selector", () => ({ PuzzleSelector: () => null }));
vi.mock("../client/queens-board", () => ({ QueensBoard: () => null }));
vi.mock("../client/use-persisted-game", () => ({ usePersistedGame: vi.fn() }));
vi.mock("../client/use-puzzle-catalog", () => ({ usePuzzleCatalog: vi.fn() }));

import { observeRunningAgentCount } from "../client/queens-surface";

afterEach(() => {
  vi.useRealTimers();
});

async function flushBootstrap() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("Queens running agent count", () => {
  test("refreshes when an owned directory update adds a running agent", async () => {
    vi.useFakeTimers();
    let agents: { agent: { id: string; status: string; provider?: string } }[] = [
      { agent: { id: "idle", status: "idle" } },
    ];
    let observer:
      | {
          snapshot(snapshot: unknown): void;
          update(message: { type: "agent_update"; payload: unknown }): void;
        }
      | undefined;
    const release = vi.fn().mockResolvedValue(undefined);
    const filters: unknown[] = [];
    const firstPage = {
      entries: agents,
      pageInfo: { hasMore: false, nextCursor: null },
    };
    const paseo = {
      agents: {
        async list(options?: { filter?: unknown; subscribe?: object }) {
          filters.push(options?.filter);
          if (options?.subscribe) {
            return {
              ...firstPage,
              subscription: {
                subscribe(nextObserver: typeof observer) {
                  observer = nextObserver;
                  nextObserver?.snapshot(firstPage);
                  return () => {
                    observer = undefined;
                  };
                },
                release,
              },
            };
          }
          return {
            entries: agents,
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    };
    const counts: number[] = [];
    const providers: (readonly string[])[] = [];

    const cleanup = observeRunningAgentCount(
      paseo as Parameters<typeof observeRunningAgentCount>[0],
      (count, running) => {
        counts.push(count);
        providers.push(running);
      },
    );
    await flushBootstrap();
    expect(counts).toEqual([0]);

    agents = [
      { agent: { id: "idle", status: "idle", provider: "claude" } },
      { agent: { id: "running", status: "running", provider: "codex" } },
      { agent: { id: "starting", status: "initializing", provider: "codex" } },
    ];
    observer?.update({ type: "agent_update", payload: {} });
    await flushBootstrap();

    expect(counts).toEqual([0, 2]);
    expect(providers).toEqual([[], ["codex"]]);
    expect(filters).toHaveLength(2);
    expect(filters).toEqual([{ includeBackground: true }, { includeBackground: true }]);

    cleanup();
    await flushBootstrap();
    expect(release).toHaveBeenCalledOnce();
  });

  test("aborts a pending owned observation during cleanup", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = Promise.withResolvers<never>();
    const paseo = {
      agents: {
        list(options: { signal?: AbortSignal }) {
          signal = options.signal;
          return pending.promise;
        },
      },
    };

    const cleanup = observeRunningAgentCount(
      paseo as unknown as Parameters<typeof observeRunningAgentCount>[0],
      () => undefined,
    );
    await vi.waitFor(() => expect(signal).toBeDefined());
    cleanup();

    expect(signal?.aborted).toBe(true);
  });

  test("does not count running helpers on any page, but counts agents in background workspaces", async () => {
    let snapshotEntries = [
      { agent: { id: "helper", status: "running", background: true } },
      { agent: { id: "idle", status: "idle" } },
    ];
    const pages: Record<string, unknown[]> = {
      "page-2": [{ agent: { id: "helper-2", status: "initializing", background: true } }],
    };
    let observer: { update(message: { type: "agent_update" }): void } | undefined;
    const paseo = {
      agents: {
        async list(options: { subscribe?: object; page: { cursor?: string } }) {
          if (options.subscribe) {
            const firstPage = {
              entries: snapshotEntries,
              pageInfo: { hasMore: true, nextCursor: "page-2" },
            };
            return {
              subscription: {
                subscribe(next: { snapshot(page: unknown): void } & typeof observer) {
                  observer = next;
                  next.snapshot(firstPage);
                  return () => undefined;
                },
                release: async () => undefined,
              },
            };
          }
          if (options.page.cursor) {
            return {
              entries: pages[options.page.cursor] ?? [],
              pageInfo: { hasMore: false, nextCursor: null },
            };
          }
          return {
            entries: snapshotEntries,
            pageInfo: { hasMore: true, nextCursor: "page-2" },
          };
        },
      },
    };
    const counts: number[] = [];

    const cleanup = observeRunningAgentCount(
      paseo as unknown as Parameters<typeof observeRunningAgentCount>[0],
      (count) => counts.push(count),
    );
    await vi.waitFor(() => expect(counts).toEqual([0]));

    // A visible agent in a background workspace has no `background` flag of its own.
    snapshotEntries = [
      { agent: { id: "helper", status: "running", background: true } },
      { agent: { id: "idle", status: "running" } },
    ];
    pages["page-2"] = [
      { agent: { id: "helper-2", status: "running", background: true } },
      { agent: { id: "bg-workspace", status: "initializing", background: false } },
    ];
    observer?.update({ type: "agent_update" });
    await vi.waitFor(() => expect(counts).toEqual([0, 2]));

    cleanup();
  });
});
