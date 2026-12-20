import type { PluginButton, PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, test, vi } from "vitest";
import type { createWorkspaceSummary } from "../client/workspace-summary";
import contribute from "../index.client";
import { refreshSourceBranch, workspaceFreshness } from "../shared/workspace-freshness";

let latestSummary: ReturnType<typeof createWorkspaceSummary> | undefined;

vi.mock("react-native", () => ({ Text: "Text", View: "View", Pressable: "Pressable" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ ScrollView: "ScrollView", SidebarRow: () => null }));
vi.mock("../client/behind-surfaces", () => ({ registerBehindSurfaces: () => () => {} }));
vi.mock("../client/workspace-summary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client/workspace-summary")>();
  return {
    ...actual,
    createWorkspaceSummary(actions: Parameters<typeof actual.createWorkspaceSummary>[0]) {
      const summary = actual.createWorkspaceSummary(actions);
      latestSummary = summary;
      return summary;
    },
  };
});

type WorkspaceUpdate =
  | {
      kind: "upsert";
      workspace: {
        id: string;
        projectId: string;
        workspaceDirectory: string;
      };
    }
  | {
      kind: "remove";
      id: string;
    };

type WorkspaceEntry = Extract<WorkspaceUpdate, { kind: "upsert" }>["workspace"];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("freshness scheduling", () => {
  test("checks listed workspaces with a host-owned subscription", async () => {
    const rpc = vi.fn().mockResolvedValue({ kind: "current", remoteRef: "origin/main" });
    const list = vi.fn(async (options: { subscribe?: { subscriptionId?: string } }) => {
      if (options.subscribe && "subscriptionId" in options.subscribe) {
        throw new Error("Subscription IDs are assigned by the host");
      }
      return {
        entries: [
          {
            id: "workspace-1",
            projectId: "project-1",
            workspaceDirectory: "/repo/worktree",
          },
        ],
        subscription: { release: vi.fn().mockResolvedValue(undefined) },
      };
    });
    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list,
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);

    await vi.waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(workspaceFreshness, {
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree",
      }),
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ subscribe: {} });

    await cleanup();
  });

  test("skips a workspace that belongs to no project", async () => {
    const rpc = vi.fn().mockResolvedValue({ kind: "current", remoteRef: "origin/main" });
    const projects = vi.fn(async () => ({
      projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
    }));
    const client = {
      paseo: {
        projects: { list: projects },
        workspaces: {
          list: vi.fn(async () => ({
            entries: [
              { id: "scratch", projectId: null, workspaceDirectory: "/scratch" },
              { id: "workspace-1", projectId: "project-1", workspaceDirectory: "/repo/worktree" },
            ],
            subscription: { release: vi.fn().mockResolvedValue(undefined) },
          })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);

    // Checks start in list order, so the projectless one would have looked up projects by now.
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(rpc).toHaveBeenCalledWith(workspaceFreshness, {
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/worktree",
    });
    expect(projects).toHaveBeenCalledTimes(1);

    await cleanup();
  });

  test("checks against the workspace's recorded base when Paseo reports one", async () => {
    const rpc = vi.fn().mockResolvedValue({ kind: "current", remoteRef: "origin/main" });
    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({
            entries: [
              {
                id: "workspace-1",
                projectId: "project-1",
                workspaceDirectory: "/repo/worktree",
                baseBranch: "refs/remotes/origin/main",
              },
            ],
            subscription: { release: vi.fn().mockResolvedValue(undefined) },
          })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);

    await vi.waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(workspaceFreshness, {
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree",
        baseRef: "refs/remotes/origin/main",
      }),
    );

    await cleanup();
  });

  test("releases the host-owned workspace observation during cleanup", async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const rpc = vi.fn().mockResolvedValue({ kind: "current", remoteRef: "origin/main" });
    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({
            entries: [
              {
                id: "workspace-1",
                projectId: "project-1",
                workspaceDirectory: "/repo/worktree",
              },
            ],
            subscription: { release },
          })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));

    await cleanup();

    expect(release).toHaveBeenCalledTimes(1);
  });

  test("releases a late workspace observation without scheduling work", async () => {
    const listed = deferred<{
      entries: WorkspaceEntry[];
      subscription: { release: () => Promise<void> };
    }>();
    const release = vi.fn().mockResolvedValue(undefined);
    const rpc = vi.fn().mockResolvedValue({
      kind: "behind",
      remoteRef: "origin/main",
      behindBy: 1,
    });
    const addHeaderButton = vi.fn();
    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(() => listed.promise),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton,
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    await cleanup();
    expect(release).not.toHaveBeenCalled();

    listed.resolve({
      entries: [
        {
          id: "workspace-1",
          projectId: "project-1",
          workspaceDirectory: "/repo/worktree",
        },
      ],
      subscription: { release },
    });

    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));

    expect(rpc).not.toHaveBeenCalled();
    expect(addHeaderButton).not.toHaveBeenCalled();
  });

  test("releases the workspace observation when initialization fails", async () => {
    const projects = deferred<never>();
    const release = vi.fn().mockResolvedValue(undefined);
    const client = {
      paseo: {
        projects: { list: vi.fn(() => projects.promise) },
        workspaces: {
          list: vi.fn(async () => ({ entries: [], subscription: { release } })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc: vi.fn(),
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    projects.reject(new Error("project listing failed"));

    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    await cleanup();
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("coalesces repeated updates for an unchanged workspace", async () => {
    const freshness = deferred<{ kind: "current"; remoteRef: string }>();
    const rpc = vi.fn(() => freshness.promise);
    let onWorkspaceUpdate!: (update: WorkspaceUpdate) => void;

    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({ entries: [] })),
          subscribe: vi.fn((callback) => {
            onWorkspaceUpdate = callback;
            return () => {};
          }),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    const update: WorkspaceUpdate = {
      kind: "upsert",
      workspace: {
        id: "workspace-1",
        projectId: "project-1",
        workspaceDirectory: "/repo/worktree",
      },
    };

    onWorkspaceUpdate(update);
    onWorkspaceUpdate(update);
    onWorkspaceUpdate(update);
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));

    freshness.resolve({ kind: "current", remoteRef: "origin/main" });
    await freshness.promise;
    onWorkspaceUpdate(update);
    await Promise.resolve();
    expect(rpc).toHaveBeenCalledTimes(1);

    await cleanup();
  });

  test("rechecks a moved workspace without applying its old result", async () => {
    const firstFreshness = deferred<{
      kind: "behind";
      remoteRef: string;
      behindBy: number;
    }>();
    const rpc = vi
      .fn()
      .mockImplementationOnce(() => firstFreshness.promise)
      .mockResolvedValueOnce({ kind: "current", remoteRef: "origin/main" });
    const addHeaderButton = vi.fn();
    let onWorkspaceUpdate!: (update: WorkspaceUpdate) => void;

    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({ entries: [] })),
          subscribe: vi.fn((callback) => {
            onWorkspaceUpdate = callback;
            return () => {};
          }),
        },
      },
      rpc,
      addHeaderButton,
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    onWorkspaceUpdate({
      kind: "upsert",
      workspace: {
        id: "workspace-1",
        projectId: "project-1",
        workspaceDirectory: "/repo/old-worktree",
      },
    });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));

    onWorkspaceUpdate({
      kind: "upsert",
      workspace: {
        id: "workspace-1",
        projectId: "project-1",
        workspaceDirectory: "/repo/new-worktree",
      },
    });
    firstFreshness.resolve({
      kind: "behind",
      remoteRef: "origin/main",
      behindBy: 1,
    });

    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(rpc.mock.calls[1]?.[1]).toEqual({
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/new-worktree",
    });
    expect(addHeaderButton).not.toHaveBeenCalled();

    await cleanup();
  });

  test("bounds concurrent freshness RPCs across many listed workspaces", async () => {
    const pending: Array<ReturnType<typeof deferred<{ kind: "current"; remoteRef: string }>>> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const rpc = vi.fn(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const next = deferred<{ kind: "current"; remoteRef: string }>();
      pending.push(next);
      return next.promise.finally(() => {
        inFlight -= 1;
      });
    });

    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: `workspace-${index + 1}`,
      projectId: index % 2 === 0 ? "project-1" : "project-2",
      workspaceDirectory: `/repo/worktree-${index + 1}`,
    }));

    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [
              { projectId: "project-1", projectRootPath: "/repo-1" },
              { projectId: "project-2", projectRootPath: "/repo-2" },
            ],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({
            entries,
            subscription: { release: vi.fn().mockResolvedValue(undefined) },
          })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton: vi.fn(),
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);

    await vi.waitFor(() => {
      expect(rpc).toHaveBeenCalledTimes(4);
      expect(inFlight).toBe(4);
    });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(inFlight).toBe(4);
    expect(rpc).toHaveBeenCalledTimes(4);

    let resolvedCount = 0;
    while (resolvedCount < entries.length) {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(resolvedCount));
      const next = pending[resolvedCount];
      resolvedCount += 1;
      next.resolve({ kind: "current", remoteRef: "origin/main" });
      await Promise.resolve();
      expect(maxInFlight).toBeLessThanOrEqual(4);
    }

    await vi.waitFor(() => expect(inFlight).toBe(0));
    expect(rpc).toHaveBeenCalledTimes(entries.length);
    expect(maxInFlight).toBe(4);

    await cleanup();
  });

  test("cancels queued freshness checks on cleanup without sending further RPCs", async () => {
    const pending: Array<
      ReturnType<typeof deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>>
    > = [];
    const settled: Array<Promise<void>> = [];
    const rpc = vi.fn(() => {
      const next = deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>();
      pending.push(next);
      settled.push(
        next.promise.then(
          () => {},
          () => {},
        ),
      );
      return next.promise;
    });
    const addHeaderButton = vi.fn();

    const entries = Array.from({ length: 12 }, (_, index) => ({
      id: `workspace-${index + 1}`,
      projectId: "project-1",
      workspaceDirectory: `/repo/worktree-${index + 1}`,
    }));

    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({
            entries,
            subscription: { release: vi.fn().mockResolvedValue(undefined) },
          })),
          subscribe: vi.fn(() => () => {}),
        },
      },
      rpc,
      addHeaderButton,
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);

    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(4));
    await cleanup();

    for (const item of pending) {
      item.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
    }
    await Promise.all(settled);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(rpc).toHaveBeenCalledTimes(4);
    expect(addHeaderButton).not.toHaveBeenCalled();
  });

  test("bounds concurrent freshness RPCs on periodic interval refreshes", async () => {
    vi.useFakeTimers();
    try {
      let deferRpc = false;
      let inFlight = 0;
      let maxInFlight = 0;
      const pending: Array<ReturnType<typeof deferred<{ kind: "current"; remoteRef: string }>>> =
        [];
      const rpc = vi.fn(() => {
        if (!deferRpc) {
          return Promise.resolve({ kind: "current", remoteRef: "origin/main" });
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const next = deferred<{ kind: "current"; remoteRef: string }>();
        pending.push(next);
        return next.promise.finally(() => {
          inFlight -= 1;
        });
      });

      const entries = Array.from({ length: 12 }, (_, index) => ({
        id: `workspace-${index + 1}`,
        projectId: "project-1",
        workspaceDirectory: `/repo/worktree-${index + 1}`,
      }));

      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries,
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton: vi.fn(),
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpc).toHaveBeenCalledTimes(entries.length);

      deferRpc = true;
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect(maxInFlight).toBeLessThanOrEqual(4);
      expect(inFlight).toBe(4);
      expect(pending.length).toBe(4);

      let resolvedCount = 0;
      while (resolvedCount < entries.length) {
        const next = pending[resolvedCount];
        expect(next).toBeDefined();
        resolvedCount += 1;
        next.resolve({ kind: "current", remoteRef: "origin/main" });
        await vi.advanceTimersByTimeAsync(0);
        expect(maxInFlight).toBeLessThanOrEqual(4);
      }

      expect(inFlight).toBe(0);
      expect(rpc).toHaveBeenCalledTimes(entries.length * 2);
      expect(maxInFlight).toBe(4);

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("clicking a badge promotes an already-queued workspace check in place with recheck intent and preserves dedupe", async () => {
    vi.useFakeTimers();
    try {
      let deferRpc = false;
      const pending: Array<{
        directory: string;
        deferred: ReturnType<
          typeof deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>
        >;
      }> = [];
      const rpc = vi.fn((contract: unknown, input: { workspaceDirectory?: string }) => {
        if (contract !== workspaceFreshness) {
          return Promise.resolve({ kind: "unchanged" });
        }
        if (!deferRpc) {
          if (input.workspaceDirectory === "/repo/worktree-8") {
            return Promise.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
          }
          return Promise.resolve({ kind: "current", remoteRef: "origin/main" });
        }
        const next = deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>();
        pending.push({ directory: input.workspaceDirectory ?? "", deferred: next });
        return next.promise;
      });
      const registeredButtons = new Map<string, PluginButton>();
      const addHeaderButton = vi.fn(
        ({ workspaceId, button }: { workspaceId: string; button: PluginButton }) => {
          registeredButtons.set(workspaceId, button);
          return {
            update(nextButton: PluginButton) {
              registeredButtons.set(workspaceId, nextButton);
            },
            remove() {
              registeredButtons.delete(workspaceId);
            },
          };
        },
      );

      const entries = Array.from({ length: 8 }, (_, index) => ({
        id: `workspace-${index + 1}`,
        projectId: "project-1",
        workspaceDirectory: `/repo/worktree-${index + 1}`,
      }));

      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries,
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton,
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpc).toHaveBeenCalledTimes(entries.length);
      const button = registeredButtons.get("workspace-8");
      expect(button?.behavior.kind).toBe("action");

      deferRpc = true;
      rpc.mockClear();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(rpc).toHaveBeenCalledTimes(4);
      expect(pending.map((item) => item.directory)).toEqual([
        "/repo/worktree-1",
        "/repo/worktree-2",
        "/repo/worktree-3",
        "/repo/worktree-4",
      ]);

      // workspace-8 is currently queued at the tail; clicking its badge promotes it in place.
      let clickPromise: Promise<void> | undefined;
      if (button?.behavior.kind === "action") {
        clickPromise = Promise.resolve(button.behavior.onPress());
      }
      expect(clickPromise).toBeDefined();
      expect(rpc).toHaveBeenCalledTimes(4);

      pending[0].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
      await vi.advanceTimersByTimeAsync(0);

      expect(rpc).toHaveBeenCalledTimes(5);
      expect(rpc.mock.calls[4]?.[1]).toEqual({
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree-8",
        recheck: true,
      });

      pending[4].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 3 });
      await clickPromise;

      let resolved = 5;
      for (let index = 1; index < 4; index += 1) {
        pending[index].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
        await vi.advanceTimersByTimeAsync(0);
      }
      while (resolved < pending.length) {
        pending[resolved].deferred.resolve({
          kind: "behind",
          remoteRef: "origin/main",
          behindBy: 1,
        });
        resolved += 1;
        await vi.advanceTimersByTimeAsync(0);
      }

      // Dedupe keeps the round at 8 RPCs total instead of queuing a duplicate for workspace-8.
      expect(rpc).toHaveBeenCalledTimes(8);

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("footer refresh-all promotes an already-queued workspace in place with recheck intent", async () => {
    vi.useFakeTimers();
    try {
      let deferRpc = false;
      const pending: Array<{
        directory: string;
        deferred: ReturnType<
          typeof deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>
        >;
      }> = [];
      const rpc = vi.fn((contract: unknown, input: { workspaceDirectory?: string }) => {
        if (contract === refreshSourceBranch) {
          return Promise.resolve({ kind: "updated" });
        }
        if (!deferRpc) {
          if (input.workspaceDirectory === "/repo/worktree-8") {
            return Promise.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
          }
          return Promise.resolve({ kind: "current", remoteRef: "origin/main" });
        }
        const next = deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>();
        pending.push({ directory: input.workspaceDirectory ?? "", deferred: next });
        return next.promise;
      });

      const entries = Array.from({ length: 8 }, (_, index) => ({
        id: `workspace-${index + 1}`,
        projectId: "project-1",
        workspaceDirectory: `/repo/worktree-${index + 1}`,
      }));

      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries,
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton: vi.fn(() => ({ update: vi.fn(), remove: vi.fn() })),
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(latestSummary?.getSnapshot().map((item) => item.id)).toEqual(["workspace-8"]);

      deferRpc = true;
      rpc.mockClear();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(rpc).toHaveBeenCalledTimes(4);

      const refreshPromise = latestSummary?.refreshAll();
      expect(refreshPromise).toBeDefined();
      await vi.advanceTimersByTimeAsync(0);
      expect(rpc).toHaveBeenCalledWith(refreshSourceBranch, { projectRootPath: "/repo" });

      // Resolving 1 active check immediately dispatches workspace-8 ahead of workspace-5..7.
      pending[0].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
      await vi.advanceTimersByTimeAsync(0);

      const freshnessCalls = rpc.mock.calls.filter(([contract]) => contract === workspaceFreshness);
      expect(freshnessCalls).toHaveLength(5);
      expect(freshnessCalls[4]?.[1]).toEqual({
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree-8",
        recheck: true,
      });

      pending[4].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
      await vi.advanceTimersByTimeAsync(0);
      await expect(refreshPromise).resolves.toEqual({
        updated: 1,
        unchanged: 0,
        dirty: 0,
        unavailable: 0,
        failed: 0,
      });

      for (let index = 1; index < 4; index += 1) {
        pending[index].deferred.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
        await vi.advanceTimersByTimeAsync(0);
      }
      let resolved = 5;
      while (resolved < pending.length) {
        pending[resolved].deferred.resolve({
          kind: "behind",
          remoteRef: "origin/main",
          behindBy: 1,
        });
        resolved += 1;
        await vi.advanceTimersByTimeAsync(0);
      }

      expect(rpc.mock.calls.filter(([contract]) => contract === workspaceFreshness)).toHaveLength(
        8,
      );

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("clicking a badge while a normal poll is in flight schedules a follow-up recheck", async () => {
    vi.useFakeTimers();
    try {
      let deferRpc = false;
      const pending: Array<
        ReturnType<typeof deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>>
      > = [];
      const rpc = vi.fn((_contract: unknown, _input: unknown) => {
        if (!deferRpc) {
          return Promise.resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
        }
        const next = deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>();
        pending.push(next);
        return next.promise;
      });
      let badgeButton: PluginButton | undefined;
      const addHeaderButton = vi.fn(({ button }: { button: PluginButton }) => {
        badgeButton = button;
        return {
          update(nextButton: PluginButton) {
            badgeButton = nextButton;
          },
          remove: vi.fn(),
        };
      });

      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries: [
                {
                  id: "workspace-1",
                  projectId: "project-1",
                  workspaceDirectory: "/repo/worktree-1",
                },
              ],
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton,
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(badgeButton?.behavior.kind).toBe("action");

      deferRpc = true;
      rpc.mockClear();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls[0]?.[1]).toEqual({
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree-1",
      });

      let clickPromise: Promise<void> | undefined;
      if (badgeButton?.behavior.kind === "action") {
        clickPromise = Promise.resolve(badgeButton.behavior.onPress());
      }
      pending[0].resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
      await vi.advanceTimersByTimeAsync(0);

      expect(rpc).toHaveBeenCalledTimes(2);
      expect(rpc.mock.calls[1]?.[1]).toEqual({
        projectRootPath: "/repo",
        workspaceDirectory: "/repo/worktree-1",
        recheck: true,
      });

      pending[1].resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 3 });
      await clickPromise;

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a slow sweep pushes the next one out to four times its length", async () => {
    vi.useFakeTimers();
    try {
      let slowMs = 0;
      const rpc = vi.fn(async () => {
        if (slowMs) await new Promise((resolve) => setTimeout(resolve, slowMs));
        return { kind: "current", remoteRef: "origin/main" };
      });
      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries: [
                { id: "workspace-1", projectId: "project-1", workspaceDirectory: "/repo/wt-1" },
              ],
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton: vi.fn(),
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpc).toHaveBeenCalledTimes(1);

      // A sweep that takes two minutes is followed by an eight-minute wait, not five.
      slowMs = 2 * 60_000;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(rpc).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(slowMs);
      slowMs = 0;
      await vi.advanceTimersByTimeAsync(8 * 60_000 - 1);
      expect(rpc).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpc).toHaveBeenCalledTimes(3);

      // A fast sweep returns to the five-minute floor.
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      expect(rpc).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpc).toHaveBeenCalledTimes(4);

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a second timer tick while a round is still running does not duplicate queued or in-flight checks", async () => {
    vi.useFakeTimers();
    try {
      let deferRpc = false;
      let inFlight = 0;
      let maxInFlight = 0;
      const pending: Array<ReturnType<typeof deferred<{ kind: "current"; remoteRef: string }>>> =
        [];
      const rpc = vi.fn(() => {
        if (!deferRpc) {
          return Promise.resolve({ kind: "current", remoteRef: "origin/main" });
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const next = deferred<{ kind: "current"; remoteRef: string }>();
        pending.push(next);
        return next.promise.finally(() => {
          inFlight -= 1;
        });
      });

      const entries = Array.from({ length: 10 }, (_, index) => ({
        id: `workspace-${index + 1}`,
        projectId: "project-1",
        workspaceDirectory: `/repo/worktree-${index + 1}`,
      }));

      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries,
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton: vi.fn(),
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;

      const cleanup = contribute(client);
      await vi.advanceTimersByTimeAsync(0);
      expect(rpc).toHaveBeenCalledTimes(10);

      deferRpc = true;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(inFlight).toBe(4);
      expect(rpc).toHaveBeenCalledTimes(14);

      // Second timer tick fires before any check in the current round has settled.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(inFlight).toBe(4);
      expect(rpc).toHaveBeenCalledTimes(14);

      let resolved = 0;
      while (resolved < entries.length) {
        const next = pending[resolved];
        expect(next).toBeDefined();
        resolved += 1;
        next.resolve({ kind: "current", remoteRef: "origin/main" });
        await vi.advanceTimersByTimeAsync(0);
      }

      expect(inFlight).toBe(0);
      expect(maxInFlight).toBe(4);
      expect(rpc).toHaveBeenCalledTimes(20);

      await cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("removing a queued workspace cancels its pending check without sending an RPC", async () => {
    const pending: Array<
      ReturnType<typeof deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>>
    > = [];
    const rpc = vi.fn((_contract: unknown, _input: unknown) => {
      const next = deferred<{ kind: "behind"; remoteRef: string; behindBy: number }>();
      pending.push(next);
      return next.promise;
    });
    const addHeaderButton = vi.fn((_arg: { workspaceId: string }) => ({
      update: vi.fn(),
      remove: vi.fn(),
    }));
    let onWorkspaceUpdate!: (update: WorkspaceUpdate) => void;

    const entries = Array.from({ length: 8 }, (_, index) => ({
      id: `workspace-${index + 1}`,
      projectId: "project-1",
      workspaceDirectory: `/repo/worktree-${index + 1}`,
    }));

    const client = {
      paseo: {
        projects: {
          list: vi.fn(async () => ({
            projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
          })),
        },
        workspaces: {
          list: vi.fn(async () => ({
            entries,
            subscription: { release: vi.fn().mockResolvedValue(undefined) },
          })),
          subscribe: vi.fn((callback) => {
            onWorkspaceUpdate = callback;
            return () => {};
          }),
        },
      },
      rpc,
      addHeaderButton,
      addSidebarFooterItem: vi.fn(() => () => {}),
    } as unknown as PluginClientContext;

    const cleanup = contribute(client);
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(4));

    onWorkspaceUpdate({ kind: "remove", id: "workspace-7" });

    let resolved = 0;
    while (resolved < 7) {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(resolved));
      pending[resolved].resolve({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
      resolved += 1;
      await Promise.resolve();
    }
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(rpc).toHaveBeenCalledTimes(7);
    expect(
      rpc.mock.calls.map(
        ([, input]) => (input as { workspaceDirectory: string }).workspaceDirectory,
      ),
    ).not.toContain("/repo/worktree-7");
    expect(addHeaderButton.mock.calls.map(([arg]) => arg.workspaceId)).not.toContain("workspace-7");

    await cleanup();
  });

  test("client stop followed by a fresh contribution checks workspaces normally", async () => {
    const createClient = () => {
      const rpc = vi.fn().mockResolvedValue({
        kind: "behind",
        remoteRef: "origin/main",
        behindBy: 1,
      });
      const addHeaderButton = vi.fn(() => ({ update: vi.fn(), remove: vi.fn() }));
      const client = {
        paseo: {
          projects: {
            list: vi.fn(async () => ({
              projects: [{ projectId: "project-1", projectRootPath: "/repo" }],
            })),
          },
          workspaces: {
            list: vi.fn(async () => ({
              entries: [
                {
                  id: "workspace-1",
                  projectId: "project-1",
                  workspaceDirectory: "/repo/worktree-1",
                },
              ],
              subscription: { release: vi.fn().mockResolvedValue(undefined) },
            })),
            subscribe: vi.fn(() => () => {}),
          },
        },
        rpc,
        addHeaderButton,
        addSidebarFooterItem: vi.fn(() => () => {}),
      } as unknown as PluginClientContext;
      return { client, rpc, addHeaderButton };
    };

    const first = createClient();
    const cleanup1 = contribute(first.client);
    await vi.waitFor(() => expect(first.addHeaderButton).toHaveBeenCalledTimes(1));
    await cleanup1();

    const second = createClient();
    const cleanup2 = contribute(second.client);
    await vi.waitFor(() => expect(second.addHeaderButton).toHaveBeenCalledTimes(1));
    expect(second.rpc).toHaveBeenCalledWith(workspaceFreshness, {
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/worktree-1",
    });

    await cleanup2();
  });
});
