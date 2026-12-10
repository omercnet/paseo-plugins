import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import contributeServer from "../index.server";
import {
  createLimitedGitRunner,
  createRepositoryRefreshCoordinator,
  executeGit,
  refreshWorkspaceRequest,
  type WorkspaceCreateRequest,
} from "../server/fresh-worktrees";
import {
  createSourceTrackingCache,
  inspectWorkspaceFreshness,
  listBehindCommits,
  POLL_CACHE_TTL_MS,
  refreshSourceBranch,
} from "../server/workspace-freshness";
import { workspaceFreshness } from "../shared/workspace-freshness";

const temporaryDirectories: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

beforeEach(() => {
  for (const name of [
    "PASEO_HOME",
    "PASEO_HOST",
    "PASEO_WORKSPACE_ID",
    "PASEO_AGENT_ID",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createStaleRepository() {
  const root = await mkdtemp(join(tmpdir(), "fresh-worktrees-"));
  temporaryDirectories.push(root);
  const remote = join(root, "remote.git");
  const source = join(root, "source");
  const publisher = join(root, "publisher");

  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(root, "clone", remote, source);
  git(source, "config", "user.name", "Fresh Worktrees Test");
  git(source, "config", "user.email", "fresh-worktrees@example.test");
  await writeFile(join(source, "version.txt"), "one\n");
  git(source, "add", "version.txt");
  git(source, "commit", "-m", "initial");
  git(source, "push", "--set-upstream", "origin", "main");
  const staleLocalHead = git(source, "rev-parse", "main");

  git(root, "clone", remote, publisher);
  git(publisher, "config", "user.name", "Fresh Worktrees Test");
  git(publisher, "config", "user.email", "fresh-worktrees@example.test");
  await writeFile(join(publisher, "version.txt"), "two\n");
  git(publisher, "add", "version.txt");
  git(publisher, "commit", "-m", "advance remote");
  git(publisher, "push", "origin", "main");
  const currentRemoteHead = git(publisher, "rev-parse", "HEAD");
  expect(staleLocalHead).not.toBe(currentRemoteHead);

  return { root, source, staleLocalHead, currentRemoteHead };
}

describe("worktree refresh", () => {
  test("fast-forwards an explicit clean local base before creating a worktree", async () => {
    const { root, source, currentRemoteHead } = await createStaleRepository();
    const worktree = join(root, "worktree");

    const request: WorkspaceCreateRequest = {
      source: {
        kind: "worktree",
        projectId: "project-1",
        action: "branch-off",
        branchName: "feature/fresh",
        refName: "refs/heads/main",
      },
    };
    const refreshed = await refreshWorkspaceRequest(request, {
      signal: new AbortController().signal,
      listProjects: async () => [
        {
          projectId: "project-1",
          projectRootPath: source,
          projectKind: "git",
        },
      ],
      refreshRepository: createRepositoryRefreshCoordinator(),
    });

    expect(refreshed).toBe(request);
    expect(git(source, "rev-parse", "main")).toBe(currentRemoteHead);

    git(source, "worktree", "add", "-b", "feature/fresh", worktree, "main");
    expect(git(worktree, "rev-parse", "HEAD")).toBe(currentRemoteHead);
    expect(
      await inspectWorkspaceFreshness(source, worktree, {
        signal: new AbortController().signal,
        refreshRepository: createRepositoryRefreshCoordinator(),
      }),
    ).toEqual({ kind: "current", remoteRef: "origin/main" });
  });

  test("warns and preserves a dirty local base branch", async () => {
    const { root, source, staleLocalHead, currentRemoteHead } = await createStaleRepository();
    await writeFile(join(source, "local.txt"), "uncommitted\n");
    const warnings: string[] = [];
    const request: WorkspaceCreateRequest = {
      source: {
        kind: "worktree",
        cwd: source,
        action: "branch-off",
        branchName: "feature/dirty",
        refName: "refs/heads/main",
      },
    };

    const refreshed = await refreshWorkspaceRequest(request, {
      signal: new AbortController().signal,
      listProjects: async () => [],
      refreshRepository: createRepositoryRefreshCoordinator(),
      warn(message) {
        warnings.push(message);
      },
    });

    expect(refreshed).toBe(request);
    expect(git(source, "rev-parse", "main")).toBe(staleLocalHead);
    expect(git(source, "rev-parse", "origin/main")).toBe(currentRemoteHead);
    expect(warnings).toEqual([
      `Skipped refreshing local branch main in ${source} because the source checkout is not clean`,
    ]);

    const worktree = join(root, "dirty-worktree");
    git(source, "worktree", "add", "-b", "feature/dirty", worktree, "main");
    expect(
      await inspectWorkspaceFreshness(source, worktree, {
        signal: new AbortController().signal,
        refreshRepository: createRepositoryRefreshCoordinator(),
      }),
    ).toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
  });

  test("refresh-source fast-forwards a clean checkout and never touches a dirty or diverged one", async () => {
    const deps = {
      signal: new AbortController().signal,
      refreshRepository: createRepositoryRefreshCoordinator(),
    };
    const clean = await createStaleRepository();
    expect(await refreshSourceBranch(clean.source, deps)).toEqual({ kind: "updated" });
    expect(git(clean.source, "rev-parse", "main")).toBe(clean.currentRemoteHead);
    expect(await refreshSourceBranch(clean.source, deps)).toEqual({ kind: "unchanged" });

    const dirty = await createStaleRepository();
    await writeFile(join(dirty.source, "local.txt"), "uncommitted\n");
    expect(await refreshSourceBranch(dirty.source, deps)).toEqual({ kind: "dirty" });
    expect(git(dirty.source, "rev-parse", "main")).toBe(dirty.staleLocalHead);

    const diverged = await createStaleRepository();
    await writeFile(join(diverged.source, "local.txt"), "local commit\n");
    git(diverged.source, "add", "local.txt");
    git(diverged.source, "commit", "-m", "local divergence");
    const divergedHead = git(diverged.source, "rev-parse", "main");
    expect(await refreshSourceBranch(diverged.source, deps)).toEqual({ kind: "unavailable" });
    expect(git(diverged.source, "rev-parse", "main")).toBe(divergedHead);
  });

  test("refresh-source reports unavailable without an upstream or on a detached HEAD", async () => {
    const deps = {
      signal: new AbortController().signal,
      refreshRepository: createRepositoryRefreshCoordinator(),
    };
    const noUpstream = await createStaleRepository();
    git(noUpstream.source, "branch", "--unset-upstream");
    expect(await refreshSourceBranch(noUpstream.source, deps)).toEqual({ kind: "unavailable" });
    expect(git(noUpstream.source, "rev-parse", "main")).toBe(noUpstream.staleLocalHead);

    const detached = await createStaleRepository();
    git(detached.source, "checkout", "--detach");
    expect(await refreshSourceBranch(detached.source, deps)).toEqual({ kind: "unavailable" });
  });

  test("leaves implicit, remote-first and checkout requests to Paseo", async () => {
    const dependencies = {
      signal: new AbortController().signal,
      listProjects: async () => {
        throw new Error("Project lookup must not run");
      },
      refreshRepository: async () => {
        throw new Error("Fetch must not run");
      },
      runGit: async () => {
        throw new Error("Git inspection must not run");
      },
    };
    for (const source of [
      { kind: "worktree", cwd: "/unused", action: "branch-off", branchName: "a" },
      { kind: "worktree", cwd: "/unused", action: "branch-off", branchName: "b", refName: "main" },
      {
        kind: "worktree",
        cwd: "/unused",
        action: "branch-off",
        branchName: "c",
        refName: "refs/remotes/origin/main",
      },
    ] as const) {
      const request: WorkspaceCreateRequest = { source };
      expect(await refreshWorkspaceRequest(request, dependencies)).toBe(request);
    }
  });

  test("leaves explicit checkout requests alone", async () => {
    const request: WorkspaceCreateRequest = {
      source: {
        kind: "worktree",
        cwd: "/unused",
        action: "checkout",
        refName: "feature/existing",
      },
    };

    const refreshed = await refreshWorkspaceRequest(request, {
      signal: new AbortController().signal,
      listProjects: async () => {
        throw new Error("Project lookup must not run");
      },
      refreshRepository: async () => {
        throw new Error("Fetch must not run");
      },
      runGit: async () => {
        throw new Error("Git inspection must not run");
      },
    });

    expect(refreshed).toBe(request);
  });

  test("allows workspace creation when fetching fails", async () => {
    const { source } = await createStaleRepository();
    const warnings: string[] = [];
    const request: WorkspaceCreateRequest = {
      source: {
        kind: "worktree",
        cwd: source,
        action: "branch-off",
        branchName: "feature/offline",
        refName: "refs/heads/main",
      },
    };

    const refreshed = await refreshWorkspaceRequest(request, {
      signal: new AbortController().signal,
      listProjects: async () => [],
      refreshRepository: async () => {
        throw new Error("network unavailable");
      },
      warn(message) {
        warnings.push(message);
      },
    });

    expect(refreshed).toBe(request);
    expect(warnings).toEqual([
      `Skipped refreshing local branch main in ${source}: network unavailable`,
    ]);
  });

  test("reports freshness as unavailable when fetching fails", async () => {
    const { root, source } = await createStaleRepository();
    const worktree = join(root, "offline-worktree");
    git(source, "worktree", "add", "-b", "feature/offline", worktree, "main");

    await expect(
      inspectWorkspaceFreshness(source, worktree, {
        signal: new AbortController().signal,
        refreshRepository: async () => {
          throw new Error("network unavailable");
        },
      }),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  test("checks against a recorded base even when the source checkout is on another branch", async () => {
    const { root, source } = await createStaleRepository();
    const worktree = join(root, "based-worktree");
    git(source, "worktree", "add", "-b", "feature/based", worktree, "main");
    git(source, "checkout", "-b", "scratch");
    const deps = {
      signal: new AbortController().signal,
      refreshRepository: createRepositoryRefreshCoordinator(),
    };

    expect(await inspectWorkspaceFreshness(source, worktree, deps)).toEqual({
      kind: "unavailable",
    });
    for (const baseRef of ["refs/remotes/origin/main", "refs/heads/main", "main"]) {
      expect(await inspectWorkspaceFreshness(source, worktree, { ...deps, baseRef })).toEqual({
        kind: "behind",
        remoteRef: "origin/main",
        behindBy: 1,
      });
    }
    expect(await listBehindCommits(worktree, "origin/main", deps)).toEqual({
      commits: [{ sha: expect.any(String), subject: "advance remote" }],
    });
  });

  test("an aborted fetch rejects at once but runs to completion", async () => {
    const { source, currentRemoteHead } = await createStaleRepository();
    const controller = new AbortController();
    const fetch = executeGit(source, ["fetch", "--quiet", "origin"], controller.signal);
    controller.abort(new Error("stopped"));

    await expect(fetch).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(git(source, "rev-parse", "origin/main")).toBe(currentRemoteHead));
  });

  test("does not share a refresh between callers with different signals", async () => {
    const aborted = new AbortController();
    let calls = 0;
    const refresh = createRepositoryRefreshCoordinator(async (_cwd, _args, signal) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((_resolve, reject) => {
          if (signal.aborted) reject(new Error("aborted"));
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return "";
    });

    const first = refresh("/repo", "origin", null, null, aborted.signal);
    const second = refresh("/repo", "origin", null, null, new AbortController().signal);
    aborted.abort();

    await expect(first).rejects.toThrow("aborted");
    await expect(second).resolves.toEqual({ kind: "unchanged" });
    expect(calls).toBe(2);
  });

  test("shares one refresh between callers with the same signal", async () => {
    const signal = new AbortController().signal;
    let calls = 0;
    const refresh = createRepositoryRefreshCoordinator(async () => {
      calls += 1;
      return "";
    });

    const results = await Promise.all([
      refresh("/repo", "origin", null, null, signal),
      refresh("/repo", "origin", null, null, signal),
    ]);

    expect(results).toEqual([{ kind: "unchanged" }, { kind: "unchanged" }]);
    expect(calls).toBe(1);
  });

  test("a later caller rejoins its own signal's run after another signal started one", async () => {
    const signalA = new AbortController().signal;
    const signalB = new AbortController().signal;
    let calls = 0;
    const refresh = createRepositoryRefreshCoordinator(async () => {
      calls += 1;
      return "";
    });

    const results = await Promise.all([
      refresh("/repo", "origin", null, null, signalA),
      refresh("/repo", "origin", null, null, signalB),
      refresh("/repo", "origin", null, null, signalA),
    ]);

    expect(results).toEqual([{ kind: "unchanged" }, { kind: "unchanged" }, { kind: "unchanged" }]);
    expect(calls).toBe(2);
  });

  test("reuses a recent fetch within the poll TTL while explicit refreshes still fetch fresh", async () => {
    let fetchCalls = 0;
    const runGit = async (cwd: string, args: readonly string[]) => {
      const [command] = args;
      if (command === "symbolic-ref") return "main";
      if (command === "config" && args[2] === "branch.main.remote") return "origin";
      if (command === "config" && args[2] === "branch.main.merge") return "refs/heads/main";
      if (command === "fetch") {
        fetchCalls += 1;
        return "";
      }
      if (command === "rev-list") return cwd === "/repo/wt-1" ? "2" : "0";
      if (command === "rev-parse") return "abc123";
      if (command === "remote") return "origin";
      if (command === "show-ref") return "";
      if (command === "for-each-ref") return "origin/main";
      if (command === "status") return "";
      if (command === "merge") return "";
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };

    const pollSignal = new AbortController().signal;
    const refreshRepository = createRepositoryRefreshCoordinator(runGit);

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal: pollSignal,
        refreshRepository,
        runGit,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
    expect(fetchCalls).toBe(1);

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-2", {
        signal: pollSignal,
        refreshRepository,
        runGit,
      }),
    ).resolves.toEqual({ kind: "current", remoteRef: "origin/main" });
    expect(fetchCalls).toBe(1);

    await expect(
      refreshSourceBranch("/repo", {
        signal: pollSignal,
        refreshRepository,
        runGit,
      }),
    ).resolves.toEqual({ kind: "unchanged" });
    expect(fetchCalls).toBe(2);

    await refreshWorkspaceRequest(
      {
        source: {
          kind: "worktree",
          cwd: "/repo",
          action: "branch-off",
          branchName: "feature/fresh",
          refName: "refs/heads/main",
        },
      },
      {
        signal: new AbortController().signal,
        listProjects: async () => [],
        refreshRepository,
        runGit,
      },
    );
    expect(fetchCalls).toBe(3);
  });

  test("fetches again after the poll TTL expires and caches non-aborted poll failures until explicit refresh", async () => {
    let now = 1_000;
    let fetchCalls = 0;
    let shouldFailFetch = false;

    const runGit = async (_cwd: string, args: readonly string[]) => {
      const [command] = args;
      if (command === "symbolic-ref") return "main";
      if (command === "config" && args[2] === "branch.main.remote") return "origin";
      if (command === "config" && args[2] === "branch.main.merge") return "refs/heads/main";
      if (command === "fetch") {
        fetchCalls += 1;
        if (shouldFailFetch) throw new Error("network unavailable");
        return "";
      }
      if (command === "rev-list") return "1";
      if (command === "rev-parse") return "abc123";
      if (command === "show-ref") return "";
      if (command === "status") return "";
      if (command === "merge") return "";
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };

    const signal = new AbortController().signal;
    const refreshRepository = createRepositoryRefreshCoordinator(runGit, { now: () => now });

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
    expect(fetchCalls).toBe(1);

    now += POLL_CACHE_TTL_MS - 1;
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-2", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
    expect(fetchCalls).toBe(1);

    now += 1;
    shouldFailFetch = true;
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(fetchCalls).toBe(2);

    // A second poll inside the TTL reuses the recent non-aborted failure instead of hammering an offline remote.
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-2", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(fetchCalls).toBe(2);

    // Explicit refresh bypasses the failure cooldown and updates the cache on recovery.
    shouldFailFetch = false;
    await expect(
      refreshSourceBranch("/repo", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "unchanged" });
    expect(fetchCalls).toBe(3);

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-2", { signal, refreshRepository, runGit }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
    expect(fetchCalls).toBe(3);
  });

  test("bounds concurrent git executions with a semaphore and removes aborted waiters", async () => {
    interface PendingGit {
      cwd: string;
      resolve(value: string): void;
    }
    const pending: PendingGit[] = [];
    const started: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const limitedGit = createLimitedGitRunner(async (cwd) => {
      started.push(cwd);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<string>((resolve) => {
        pending.push({
          cwd,
          resolve(value) {
            inFlight -= 1;
            resolve(value);
          },
        });
      });
    }, 4);

    const controllers = Array.from({ length: 20 }, () => new AbortController());
    const calls = controllers.map((controller, index) =>
      limitedGit(`/repo-${index + 1}`, ["rev-parse", "HEAD"], controller.signal),
    );

    await Promise.resolve();
    expect(inFlight).toBe(4);
    expect(maxInFlight).toBe(4);
    expect(pending.length).toBe(4);

    // Abort two queued callers before they receive a slot.
    controllers[5].abort(new Error("cancelled-6"));
    controllers[6].abort(new Error("cancelled-7"));
    await expect(calls[5]).rejects.toThrow("cancelled-6");
    await expect(calls[6]).rejects.toThrow("cancelled-7");

    let drained = 0;
    while (drained < 18) {
      const next = pending[drained];
      expect(next).toBeDefined();
      drained += 1;
      next.resolve(next.cwd);
      await Promise.resolve();
      await Promise.resolve();
      expect(maxInFlight).toBeLessThanOrEqual(4);
    }

    const settled = await Promise.allSettled(calls);
    expect(settled.filter((entry) => entry.status === "fulfilled")).toHaveLength(18);
    expect(started).not.toContain("/repo-6");
    expect(started).not.toContain("/repo-7");
    expect(inFlight).toBe(0);
    expect(maxInFlight).toBe(4);
  });

  test("caches source branch tracking metadata per repository within poll TTL while refreshSourceBranch bypasses it", async () => {
    let now = 10_000;
    let symbolicRefCalls = 0;
    let configCalls = 0;
    let currentBranch = "main";

    const runGit = async (_cwd: string, args: readonly string[]) => {
      const [command] = args;
      if (command === "symbolic-ref") {
        symbolicRefCalls += 1;
        return currentBranch;
      }
      if (command === "config") {
        configCalls += 1;
        if (args[2] === `branch.${currentBranch}.remote`) return "origin";
        if (args[2] === `branch.${currentBranch}.merge`) return `refs/heads/${currentBranch}`;
      }
      if (command === "fetch") return "";
      if (command === "rev-list") return "0";
      if (command === "rev-parse") return "abc123";
      if (command === "show-ref") return "";
      if (command === "status") return "";
      if (command === "merge") return "";
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };

    const signal = new AbortController().signal;
    const refreshRepository = createRepositoryRefreshCoordinator(runGit, { now: () => now });
    const trackingCache = createSourceTrackingCache({ ttlMs: POLL_CACHE_TTL_MS, now: () => now });

    await Promise.all([
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
      inspectWorkspaceFreshness("/repo", "/repo/wt-2", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ]);
    expect(symbolicRefCalls).toBe(1);
    expect(configCalls).toBe(2);

    await inspectWorkspaceFreshness("/repo", "/repo/wt-3", {
      signal,
      refreshRepository,
      runGit,
      trackingCache,
    });
    expect(symbolicRefCalls).toBe(1);
    expect(configCalls).toBe(2);

    // Explicit refresh invalidates cached tracking metadata and reads the updated branch.
    // refreshRepository also verifies HEAD via symbolic-ref before fast-forwarding.
    currentBranch = "release";
    await expect(
      refreshSourceBranch("/repo", { signal, refreshRepository, runGit, trackingCache }),
    ).resolves.toEqual({ kind: "unchanged" });
    expect(symbolicRefCalls).toBe(3);
    expect(configCalls).toBe(4);

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "current", remoteRef: "origin/release" });
    expect(symbolicRefCalls).toBe(4);
    expect(configCalls).toBe(6);

    // After TTL expires, tracking metadata is re-read.
    now += POLL_CACHE_TTL_MS;
    await inspectWorkspaceFreshness("/repo", "/repo/wt-2", {
      signal,
      refreshRepository,
      runGit,
      trackingCache,
    });
    expect(symbolicRefCalls).toBe(5);
    expect(configCalls).toBe(8);
  });

  test("server plugin cleanup aborts the shared poll signal", async () => {
    let freshnessHandler:
      | ((input: { projectRootPath: string; workspaceDirectory: string }) => Promise<unknown>)
      | undefined;
    const server = {
      handle(contract: unknown, handler: unknown) {
        if (contract === workspaceFreshness) {
          freshnessHandler = handler as typeof freshnessHandler;
        }
      },
      before() {},
    } as unknown as PluginServerContext;

    const cleanup = contributeServer(server);
    expect(freshnessHandler).toBeDefined();

    cleanup();
    await expect(
      freshnessHandler?.({ projectRootPath: "/unused", workspaceDirectory: "/unused/wt" }),
    ).rejects.toThrow();
  });

  test("explicit recheck bypasses tracking and fetch caches, sees new upstream commits and changed upstream, without fast-forwarding", async () => {
    const now = 10_000;
    let currentBranch = "main";
    const remoteHeads = new Map<string, number>([
      ["origin/main", 1],
      ["origin/release", 3],
    ]);
    const fetchedHeads = new Map<string, number>([
      ["origin/main", 0],
      ["origin/release", 0],
    ]);
    let fetchCalls = 0;
    let symbolicRefCalls = 0;
    let mergeCalls = 0;

    const runGit = async (_cwd: string, args: readonly string[]) => {
      const [command] = args;
      if (command === "symbolic-ref") {
        symbolicRefCalls += 1;
        return currentBranch;
      }
      if (command === "config" && args[2] === `branch.${currentBranch}.remote`) return "origin";
      if (command === "config" && args[2] === `branch.${currentBranch}.merge`) {
        return `refs/heads/${currentBranch}`;
      }
      if (command === "fetch") {
        fetchCalls += 1;
        for (const [ref, head] of remoteHeads) fetchedHeads.set(ref, head);
        return "";
      }
      if (command === "rev-list") {
        const ref = args[2]?.replace("HEAD..refs/remotes/", "") ?? "";
        return String(fetchedHeads.get(ref) ?? 0);
      }
      if (command === "merge") {
        mergeCalls += 1;
        return "";
      }
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };

    const signal = new AbortController().signal;
    const refreshRepository = createRepositoryRefreshCoordinator(runGit, { now: () => now });
    const trackingCache = createSourceTrackingCache({ ttlMs: POLL_CACHE_TTL_MS, now: () => now });

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
    expect(fetchCalls).toBe(1);
    expect(symbolicRefCalls).toBe(1);

    // Advance upstream on main and switch upstream branch within the poll TTL.
    remoteHeads.set("origin/main", 2);
    currentBranch = "release";

    // A regular poll within TTL reuses both caches and still sees the old state.
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });
    expect(fetchCalls).toBe(1);
    expect(symbolicRefCalls).toBe(1);

    // Explicit recheck bypasses both caches without fast-forwarding.
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
        recheck: true,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/release", behindBy: 3 });
    expect(fetchCalls).toBe(2);
    expect(symbolicRefCalls).toBe(2);
    expect(mergeCalls).toBe(0);

    // New upstream commit on the current upstream is also picked up on explicit recheck.
    remoteHeads.set("origin/release", 4);
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
        recheck: true,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/release", behindBy: 4 });
    expect(fetchCalls).toBe(3);
    expect(mergeCalls).toBe(0);
  });

  test("explicit recheck retries after a cached poll failure within TTL without fast-forwarding", async () => {
    const now = 5_000;
    let fetchCalls = 0;
    let shouldFailFetch = true;
    let mergeCalls = 0;

    const runGit = async (_cwd: string, args: readonly string[]) => {
      const [command] = args;
      if (command === "symbolic-ref") return "main";
      if (command === "config" && args[2] === "branch.main.remote") return "origin";
      if (command === "config" && args[2] === "branch.main.merge") return "refs/heads/main";
      if (command === "fetch") {
        fetchCalls += 1;
        if (shouldFailFetch) throw new Error("network unavailable");
        return "";
      }
      if (command === "rev-list") return "2";
      if (command === "merge") {
        mergeCalls += 1;
        return "";
      }
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };

    const signal = new AbortController().signal;
    const refreshRepository = createRepositoryRefreshCoordinator(runGit, { now: () => now });
    const trackingCache = createSourceTrackingCache({ ttlMs: POLL_CACHE_TTL_MS, now: () => now });

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(fetchCalls).toBe(1);

    // Normal poll inside TTL reuses cached failure.
    shouldFailFetch = false;
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(fetchCalls).toBe(1);

    // Explicit recheck bypasses cached failure, recovers, and updates the cache.
    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
        recheck: true,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
    expect(fetchCalls).toBe(2);
    expect(mergeCalls).toBe(0);

    await expect(
      inspectWorkspaceFreshness("/repo", "/repo/wt-1", {
        signal,
        refreshRepository,
        runGit,
        trackingCache,
      }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 2 });
    expect(fetchCalls).toBe(2);
  });

  test("server plugin stop followed by a fresh contribution handles freshness checks normally", async () => {
    const { root, source } = await createStaleRepository();
    const worktree = join(root, "wt-1");
    git(source, "worktree", "add", "-b", "feature/recheck", worktree, "main");

    let firstHandler:
      | ((input: {
          projectRootPath: string;
          workspaceDirectory: string;
          recheck?: boolean;
        }) => Promise<unknown>)
      | undefined;
    let secondHandler: typeof firstHandler;

    const cleanup1 = contributeServer({
      handle(contract: unknown, handler: unknown) {
        if (contract === workspaceFreshness) firstHandler = handler as typeof firstHandler;
      },
      before() {},
    } as unknown as PluginServerContext);
    cleanup1();

    const cleanup2 = contributeServer({
      handle(contract: unknown, handler: unknown) {
        if (contract === workspaceFreshness) secondHandler = handler as typeof secondHandler;
      },
      before() {},
    } as unknown as PluginServerContext);

    await expect(
      firstHandler?.({ projectRootPath: source, workspaceDirectory: worktree }),
    ).rejects.toThrow();
    await expect(
      secondHandler?.({ projectRootPath: source, workspaceDirectory: worktree, recheck: true }),
    ).resolves.toEqual({ kind: "behind", remoteRef: "origin/main", behindBy: 1 });

    cleanup2();
  });
});
