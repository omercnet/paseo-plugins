import type {
  PluginButton,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { registerWorkspaceFooter } from "./client/workspace-footer";
import { createWorkspaceSummary } from "./client/workspace-summary";
import { refreshSourceBranch, workspaceFreshness } from "./shared/workspace-freshness";

const REFRESH_INTERVAL_MS = 5 * 60_000;
const MAX_CONCURRENT_CHECKS = 4;

interface WorkspaceEntry {
  id: string;
  projectId: string;
  workspaceDirectory: string | null;
}

interface ReleasableSubscription {
  release(): Promise<void>;
}

interface QueuedCheck {
  run(): void;
  cancel(): void;
}

type CheckPriority = "normal" | "high";

export default function contribute(client: PluginClientContext) {
  const buttons = new Map<string, PluginButtonRegistration>();
  const checks = new Map<string, Promise<void>>();
  const workspaceLocations = new Map<string, { projectId: string; workspaceDirectory: string }>();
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
      // A check already in flight may have read the pre-fast-forward state.
      await checks.get(workspaceId)?.catch(() => {});
      await scheduleFreshnessCheck(workspaceId, { priority: "high" });
    },
  });
  const removeFooter = registerWorkspaceFooter(client, summary);

  function drainCheckQueue() {
    while (!stopped && activeChecks < MAX_CONCURRENT_CHECKS) {
      const next = pendingChecks.shift();
      if (!next) return;
      activeChecks += 1;
      next.run();
    }
  }

  function enqueueCheck(task: () => Promise<void>, priority: CheckPriority = "normal") {
    if (stopped) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const queued: QueuedCheck = {
        run() {
          if (stopped) {
            activeChecks -= 1;
            resolve();
            return;
          }
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              activeChecks -= 1;
              drainCheckQueue();
            });
        },
        cancel() {
          resolve();
        },
      };
      if (priority === "high") pendingChecks.unshift(queued);
      else pendingChecks.push(queued);
      drainCheckQueue();
    });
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

  async function checkFreshness(workspaceId: string) {
    const location = workspaceLocations.get(workspaceId);
    if (!location) return;
    const projectRootPath = await projectRootFor(location);
    if (!projectRootPath) return;

    const freshness = await client.rpc(workspaceFreshness, {
      projectRootPath,
      workspaceDirectory: location.workspaceDirectory,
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
      title: `Worktree is ${freshness.behindBy} ${commits} behind its source branch (${freshness.remoteRef}). Select to recheck.`,
      icon: "GitPullRequest",
      label: `Behind · ${freshness.behindBy}`,
      behavior: {
        kind: "action",
        onPress() {
          return scheduleFreshnessCheck(workspaceId, { priority: "high" });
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

  function scheduleFreshnessCheck(
    workspaceId: string,
    options?: { priority?: CheckPriority },
  ): Promise<void> {
    const existing = checks.get(workspaceId);
    if (existing) return existing;

    const scheduled = enqueueCheck(() => checkFreshness(workspaceId), options?.priority);
    checks.set(workspaceId, scheduled);
    void scheduled.then(
      () => {
        if (checks.get(workspaceId) === scheduled) checks.delete(workspaceId);
      },
      () => {
        if (checks.get(workspaceId) === scheduled) checks.delete(workspaceId);
      },
    );
    return scheduled;
  }

  function trackWorkspace(workspace: WorkspaceEntry) {
    if (!workspace.workspaceDirectory) return;
    const previous = workspaceLocations.get(workspace.id);
    if (
      previous?.projectId === workspace.projectId &&
      previous.workspaceDirectory === workspace.workspaceDirectory
    ) {
      return;
    }

    const location = {
      projectId: workspace.projectId,
      workspaceDirectory: workspace.workspaceDirectory,
    };
    workspaceLocations.set(workspace.id, location);
    removeIndicator(workspace.id);

    const existing = checks.get(workspace.id);
    if (existing) {
      const recheck = () => {
        if (stopped || workspaceLocations.get(workspace.id) !== location) return;
        void scheduleFreshnessCheck(workspace.id).catch((error) => {
          console.warn(`[fresh-worktrees] Could not inspect workspace ${workspace.id}`, error);
        });
      };
      void existing.then(recheck, recheck);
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

  const interval = setInterval(() => {
    for (const workspaceId of workspaceLocations.keys()) {
      void scheduleFreshnessCheck(workspaceId).catch((error) => {
        console.warn(`[fresh-worktrees] Could not inspect workspace ${workspaceId}`, error);
      });
    }
  }, REFRESH_INTERVAL_MS);

  return () => {
    stopped = true;
    clearInterval(interval);
    for (const queued of pendingChecks.splice(0)) queued.cancel();
    unsubscribe();
    removeFooter();
    summary.clear();
    for (const button of buttons.values()) button.remove();
    buttons.clear();
    workspaceLocations.clear();
    projectRoots.clear();
    return releaseWorkspaceSubscription();
  };
}
