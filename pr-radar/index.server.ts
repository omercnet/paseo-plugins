import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  runRoutingScriptHandler,
  startRoutingScripts,
  stopRoutingScripts,
} from "./server/routing-script";
import {
  acknowledgeViewerUpdates,
  resolveViewerScope,
  setGitHubHost,
  setNeedsYouListener,
  startBackgroundRefresh,
} from "./server/viewer-scope";
import {
  listLocalDirsHandler,
  prepareWorkspaceCwdHandler,
  type ReadWorkspaceSettings,
} from "./server/workspace-ops";
import { type PrRadarSettings, prRadarSettings } from "./shared/settings";
import {
  acknowledgeViewerScope,
  type GitHubInboxItem,
  listLocalDirs,
  prepareWorkspaceCwd,
  runRoutingScript,
  viewerScope,
} from "./shared/viewer-scope";

export default function contribute(server: PluginServerContext) {
  startRoutingScripts();
  const settings = server.registerSettings(prRadarSettings);
  // Directories and the routing script come from these registered settings, never from RPC input.
  const readSettings: ReadWorkspaceSettings = async () => {
    const state = await settings.read();
    if (state.status !== "ready") {
      throw new Error(`PR Radar settings are invalid: ${state.error}`);
    }
    return state.values;
  };
  server.handle(viewerScope, resolveViewerScope);
  server.handle(acknowledgeViewerScope, acknowledgeViewerUpdates);
  server.handle(listLocalDirs, (input) => listLocalDirsHandler(input, readSettings));
  server.handle(prepareWorkspaceCwd, (input, { paseo }) =>
    prepareWorkspaceCwdHandler(input, readSettings, paseo),
  );
  server.handle(runRoutingScript, (input) => runRoutingScriptHandler(input, readSettings));

  // The client's tap handler opens the PR's agent; the screen target is the fallback.
  const notifyNeedsYou = (item: GitHubInboxItem, reason: string) => {
    const pr = `${item.repository.toLowerCase()}#${item.number}`;
    server.notifications
      .send({
        title: `${reason}: ${item.repository}#${item.number}`,
        body: item.title,
        key: `needs-you:${item.id}:${reason}`,
        open: { type: "screen", screenId: "radar", params: { pr } },
        data: { pr },
      })
      .catch((error) => console.error("PR Radar: needs-you notification failed", error));
  };
  const applySettings = (values: PrRadarSettings) => {
    setGitHubHost(values.githubHost);
    setNeedsYouListener(values.notifyNeedsYou ? notifyNeedsYou : null);
  };
  const unsubscribe = settings.subscribe((state) => {
    if (state.status === "ready") applySettings(state.values);
  });
  let stopRefresh = () => {};
  let stopped = false;
  // Keep GitHub data warm so opening the radar never waits on gh. It starts once the host setting
  // is known, so the first sweep goes to the right GitHub.
  void settings
    .read()
    .catch(() => null)
    .then((state) => {
      if (stopped) return;
      if (state?.status === "ready") applySettings(state.values);
      stopRefresh = startBackgroundRefresh();
    });
  // Cleanup runs when the daemon stops, reloads or disables the plugin; the routing script is
  // detached from the plugin process, so it is ended here.
  return async () => {
    stopped = true;
    unsubscribe();
    stopRefresh();
    setNeedsYouListener(null);
    await stopRoutingScripts();
  };
}
