import type {
  PluginButton,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { registerBehindSurfaces } from "./client/behind-surfaces";
import { registerWorkspaceFooter } from "./client/workspace-footer";
import { createWorkspaceSummary } from "./client/workspace-summary";
import { refreshSourceBranch, workspaceFreshness } from "./shared/workspace-freshness";

const REFRESH_INTERVAL_MS = 5 * 60_000;
/** The next sweep waits at least this many times as long as the last one took, so big hosts back off. */
const SWEEP_BACKOFF_FACTOR = 4;
const MAX_CONCURRENT_CHECKS = 4;

interface WorkspaceEntry {
  id: string;
  /** Null on Paseo 0.22+ for a workspace that belongs to no project. */
  projectId: string | null;
  workspaceDirectory: string | null;
  /** The ref Paseo cut the worktree from and compares it against. */
  baseBranch?: string | null;
}

interface WorkspaceLocation {
  projectId: string;
  workspaceDirectory: string;
  baseRef: string | undefined;
}

interface ReleasableSubscription {
  release(): Promise<void>;
}

interface QueuedCheck {
  run(): void;
  cancel(): void;
  promote(): void;
}

type CheckPriority = "normal" | "high";

interface CheckOptions {
  priority?: CheckPriority;
  recheck?: boolean;
}

interface ScheduledCheck {
  promise: Promise<void>;
  queued: QueuedCheck | null;
  recheck: boolean;
  followUpRecheck: Promise<void> | null;
}

export default function contribute(client: PluginClientContext) {
  const buttons = new Map<string, PluginButtonRegistration>();
  const checks = new Map<string, ScheduledCheck>();
  const workspaceLocations = new Map<string, WorkspaceLocation>();
  const projectRoots = new Map<string, string>();
  const pendingChecks: QueuedCheck[] = [];
  let activeChecks = 0;
  let stopped = false;
  let workspaceSubscription: ReleasableSubscription | undefined;
  let releaseSubscriptionPromise: Promise<void> | undefined;
  let initializationFailed = false;
  const summary = createWorkspaceSummary({
    async refreshRoot(projectRootPath) {
      return (await client.rpc(refreshSourceBranch, { projectRootPath })).kind;
    },
    async recheck(workspaceId) {
      const existing = checks.get(workspaceId);
      if (existing && !existing.queued) {
        // A check already in flight may have read the pre-fast-forward state.
        await existing.promise.catch(() => {});
      }
      await scheduleFreshnessCheck(workspaceId, { priority: "high", recheck: true });
    },
  });
  const removeFooter = registerWorkspaceFooter(client, summary);
  const removeSurfaces = registerBehindSurfaces(client, summary);

  function drainCheckQueue() {
    while (!stopped && activeChecks < MAX_CONCURRENT_CHECKS) {
      const next = pendingChecks.shift();
      if (!next) return;
      activeChecks += 1;
      next.run();
    }
  }

  function releaseWorkspaceSubscription(): Promise<void> {
    if (releaseSubscriptionPromise) return releaseSubscriptionPromise;
    const subscription = workspaceSubscription;
    workspaceSubscription = undefined;
    if (!subscription) return Promise.resolve();
    releaseSubscriptionPromise = subscription.release();
    return releaseSubscriptionPromise;
  }

  function removeIndicator(workspaceId: string) {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
    summary.remove(workspaceId);
  }

  async function projectRootFor(location: { projectId: string }) {
    let projectRootPath = projectRoots.get(location.projectId);
    if (!projectRootPath) {
      const { projects } = await client.paseo.projects.list();
      for (const project of projects) projectRoots.set(project.projectId, project.projectRootPath);
      projectRootPath = projectRoots.get(location.projectId);
    }
    return projectRootPath;
  }

  async function checkFreshness(workspaceId: string, recheck = false) {
    const location = workspaceLocations.get(workspaceId);
    if (!location) return;
    const projectRootPath = await projectRootFor(location);
    if (!projectRootPath) return;

    const freshness = await client.rpc(workspaceFreshness, {
      projectRootPath,
      workspaceDirectory: location.workspaceDirectory,
      ...(location.baseRef ? { baseRef: location.baseRef } : {}),
      ...(recheck ? { recheck: true } : {}),
    });
    if (stopped || workspaceLocations.get(workspaceId) !== location) return;
    if (freshness.kind !== "behind") {
      removeIndicator(workspaceId);
      return;
    }

    summary.set({
      id: workspaceId,
      projectRootPath,
      directory: location.workspaceDirectory,
      remoteRef: freshness.remoteRef,
      behindBy: freshness.behindBy,
    });
    const commits = freshness.behindBy === 1 ? "commit" : "commits";
    const button: PluginButton = {
      title: `Worktree is ${freshness.behindBy} ${commits} behind its base (${freshness.remoteRef}). Select to recheck.`,
      icon: "GitPullRequest",
      label: `Behind · ${freshness.behindBy}`,
      behavior: {
        kind: "action",
        onPress() {
          return scheduleFreshnessCheck(workspaceId, { priority: "high", recheck: true });
        },
      },
    };
    const existing = buttons.get(workspaceId);
    if (existing) existing.update(button);
    else {
      buttons.set(
        workspaceId,
        client.addHeaderButton({ id: "remote-behind", workspaceId, button }),
      );
    }
  }

  function scheduleFreshnessCheck(workspaceId: string, options?: CheckOptions): Promise<void> {
    if (stopped) return Promise.resolve();
    const priority = options?.priority ?? "normal";
    const recheck = Boolean(options?.recheck);

    const existing = checks.get(workspaceId);
    if (existing) {
      if (existing.queued) {
        if (recheck) existing.recheck = true;
        if (priority === "high") existing.queued.promote();
        return existing.promise;
      }
      if (recheck && !existing.recheck) {
        if (!existing.followUpRecheck) {
          existing.followUpRecheck = existing.promise
            .catch(() => {})
            .then(() => {
              if (stopped || !workspaceLocations.has(workspaceId)) return;
              return scheduleFreshnessCheck(workspaceId, { priority: "high", recheck: true });
            });
        }
        return existing.followUpRecheck;
      }
      return existing.promise;
    }

    const entry: ScheduledCheck = {
      promise: Promise.resolve(),
      queued: null,
      recheck,
      followUpRecheck: null,
    };

    entry.promise = new Promise<void>((resolve, reject) => {
      const queued: QueuedCheck = {
        run() {
          entry.queued = null;
          if (stopped) {
            activeChecks -= 1;
            resolve();
            return;
          }
          Promise.resolve()
            .then(() => checkFreshness(workspaceId, entry.recheck))
            .then(resolve, reject)
            .finally(() => {
              activeChecks -= 1;
              drainCheckQueue();
            });
        },
        cancel() {
          entry.queued = null;
          const index = pendingChecks.indexOf(queued);
          if (index !== -1) pendingChecks.splice(index, 1);
          if (checks.get(workspaceId) === entry) checks.delete(workspaceId);
          resolve();
        },
        promote() {
          if (stopped || entry.queued !== queued) return;
          const index = pendingChecks.indexOf(queued);
          if (index > 0) {
            pendingChecks.splice(index, 1);
            pendingChecks.unshift(queued);
          }
          drainCheckQueue();
        },
      };

      entry.queued = queued;
      if (priority === "high") pendingChecks.unshift(queued);
      else pendingChecks.push(queued);
      checks.set(workspaceId, entry);
      drainCheckQueue();
    });

    void entry.promise.then(
      () => {
        if (checks.get(workspaceId) === entry) checks.delete(workspaceId);
      },
      () => {
        if (checks.get(workspaceId) === entry) checks.delete(workspaceId);
      },
    );

    return entry.promise;
  }

  function trackWorkspace(workspace: WorkspaceEntry) {
    if (!workspace.workspaceDirectory || !workspace.projectId) return;
    const previous = workspaceLocations.get(workspace.id);
    const baseRef = workspace.baseBranch || undefined;
    if (
      previous?.projectId === workspace.projectId &&
      previous.workspaceDirectory === workspace.workspaceDirectory &&
      previous.baseRef === baseRef
    ) {
      return;
    }

    const location = {
      projectId: workspace.projectId,
      workspaceDirectory: workspace.workspaceDirectory,
      baseRef,
    };
    workspaceLocations.set(workspace.id, location);
    removeIndicator(workspace.id);

    const existing = checks.get(workspace.id);
    if (existing) {
      if (existing.queued) return;
      const recheckMoved = () => {
        if (stopped || workspaceLocations.get(workspace.id) !== location) return;
        void scheduleFreshnessCheck(workspace.id).catch((error) => {
          console.warn(`[fresh-worktrees] Could not inspect workspace ${workspace.id}`, error);
        });
      };
      void existing.promise.then(recheckMoved, recheckMoved);
      return;
    }

    void scheduleFreshnessCheck(workspace.id).catch((error) => {
      console.warn(`[fresh-worktrees] Could not inspect workspace ${workspace.id}`, error);
    });
  }

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert") trackWorkspace(update.workspace);
    else {
      workspaceLocations.delete(update.id);
      checks.get(update.id)?.queued?.cancel();
      removeIndicator(update.id);
    }
  });

  const workspaceList = client.paseo.workspaces.list({ subscribe: {} }).then(async (result) => {
    workspaceSubscription = result.subscription;
    if (stopped || initializationFailed) await releaseWorkspaceSubscription();
    return result;
  });

  void Promise.all([client.paseo.projects.list(), workspaceList])
    .then(([{ projects }, { entries }]) => {
      if (stopped) return;
      for (const project of projects) projectRoots.set(project.projectId, project.projectRootPath);
      for (const workspace of entries) trackWorkspace(workspace);
    })
    .catch(async (error) => {
      initializationFailed = true;
      try {
        await releaseWorkspaceSubscription();
      } catch (releaseError) {
        console.warn("[fresh-worktrees] Could not release workspace observation", releaseError);
      }
      if (!stopped) console.warn("[fresh-worktrees] Could not list workspaces", error);
    });

  let sweepTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSweep = (delay: number) => {
    sweepTimer = setTimeout(() => void sweep(), delay);
  };
  // A sweep starts only after the previous one finished, so Git never runs back to back on a big host.
  async function sweep() {
    sweepTimer = null;
    if (stopped) return;
    const startedAt = Date.now();
    await Promise.allSettled(
      [...workspaceLocations.keys()].map((workspaceId) =>
        scheduleFreshnessCheck(workspaceId).catch((error) => {
          console.warn(`[fresh-worktrees] Could not inspect workspace ${workspaceId}`, error);
        }),
      ),
    );
    if (stopped) return;
    scheduleSweep(Math.max(REFRESH_INTERVAL_MS, SWEEP_BACKOFF_FACTOR * (Date.now() - startedAt)));
  }
  scheduleSweep(REFRESH_INTERVAL_MS);

  return () => {
    stopped = true;
    if (sweepTimer) clearTimeout(sweepTimer);
    for (const queued of pendingChecks.splice(0)) queued.cancel();
    unsubscribe();
    removeFooter();
    removeSurfaces();
    summary.clear();
    for (const button of buttons.values()) button.remove();
    buttons.clear();
    workspaceLocations.clear();
    projectRoots.clear();
    return releaseWorkspaceSubscription();
  };
}
