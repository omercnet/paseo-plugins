import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  createRepositoryRefreshCoordinator,
  refreshWorkspaceRequest,
} from "./server/fresh-worktrees";
import {
  createSourceTrackingCache,
  inspectWorkspaceFreshness,
  listBehindCommits,
  refreshSourceBranch,
} from "./server/workspace-freshness";
import {
  behindCommits,
  refreshSourceBranch as refreshSourceBranchContract,
  workspaceFreshness,
} from "./shared/workspace-freshness";

export default function contribute(server: PluginServerContext) {
  // Polls share one signal per plugin instance so concurrent ones still dedupe, while plugin
  // cleanup aborts queued and in-flight poll git commands (a running fetch finishes on its own).
  const pollController = new AbortController();
  const refreshRepository = createRepositoryRefreshCoordinator();
  const trackingCache = createSourceTrackingCache();

  server.handle(workspaceFreshness, ({ projectRootPath, workspaceDirectory, recheck, baseRef }) =>
    inspectWorkspaceFreshness(projectRootPath, workspaceDirectory, {
      signal: pollController.signal,
      refreshRepository,
      trackingCache,
      recheck,
      baseRef,
    }),
  );

  server.handle(behindCommits, ({ workspaceDirectory, remoteRef }) =>
    listBehindCommits(workspaceDirectory, remoteRef, { signal: pollController.signal }),
  );

  server.handle(refreshSourceBranchContract, ({ projectRootPath }) =>
    refreshSourceBranch(projectRootPath, {
      signal: pollController.signal,
      refreshRepository,
      trackingCache,
    }),
  );

  server.before("workspace.create", async ({ request }, { paseo, signal }) => {
    return refreshWorkspaceRequest(request, {
      signal,
      refreshRepository,
      async listProjects() {
        return (await paseo.projects.list()).projects;
      },
      log(message) {
        console.log(`[fresh-worktrees] ${message}`);
      },
      warn(message) {
        console.warn(`[fresh-worktrees] ${message}`);
      },
    });
  });

  return () => {
    pollController.abort();
    trackingCache.clear();
  };
}
