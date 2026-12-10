import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { PrChatFooter } from "./client/chat-footer";
import { findPrAgent } from "./client/directory-load";
import { PrPanel, prPanelParams } from "./client/pr-panel";
import { PrRadar } from "./client/pr-radar";
import { RadarRowBadge } from "./client/row-badge";
import { PrRadarSettingsScreen } from "./client/settings-screen";
import { RadarSidebar } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  function RadarScreen(props: PluginScreenProps) {
    return (
      <PrRadar
        {...props}
        onOpenSettings={() => client.openSettings("pr-radar")}
        workspaceLayout={(workspaceId) => client.workspaceLayout(workspaceId)}
      />
    );
  }

  const removers = [
    client.addSettingsScreen({
      id: "pr-radar",
      title: "PR Radar settings",
      icon: "Settings",
      Component: PrRadarSettingsScreen,
    }),
    client.addScreen({ id: "radar", title: "PR Radar", Component: RadarScreen }),
    client.addSidebarHeaderItem({ id: "radar", title: "PR Radar", Component: RadarSidebar }),
    client.addWorkspaceRowBadgeItem({
      id: "bucket",
      title: "PR Radar",
      icon: "Radar",
      Component: RadarRowBadge,
    }),
    client.addChatFooterItem({ id: "pr-status", Component: PrChatFooter }),
    client.addWorkspacePanel({
      id: "pr",
      title: "Pull request",
      icon: "GitPullRequest",
      params: prPanelParams,
      identity: ({ pr }) => pr,
      Component: PrPanel,
    }),
    client.addAction({
      id: "open",
      title: "Open PR Radar",
      icon: "GitPullRequest",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: "radar" }),
    }),
    // Handled by the open radar screen.
    client.addAction({ id: "refresh", title: "Refresh PR Radar", context: "global" }),
    client.addAction({ id: "needs-you.next", title: "Next PR that needs you", context: "global" }),
    client.addAction({
      id: "needs-you.previous",
      title: "Previous PR that needs you",
      context: "global",
    }),
    client.addAction({ id: "mark-seen", title: "Mark PR updates seen", context: "global" }),
    client.addKeybinding({ action: "open", combo: "Mod+Alt+R" }),
    client.addKeybinding({ action: "refresh", combo: "R", when: { scope: "radar" } }),
    client.addKeybinding({ action: "needs-you.next", combo: "J", when: { scope: "radar" } }),
    client.addKeybinding({ action: "needs-you.previous", combo: "K", when: { scope: "radar" } }),
    client.addKeybinding({ action: "mark-seen", combo: "Shift+M", when: { scope: "radar" } }),
    client.addCommandCenterItem({
      id: "open-radar",
      action: "open",
      keywords: ["pull requests", "delivery", "merge", "agents"],
    }),
    // A needs-you notification opens the PR's agent when it has one, else the PR in the radar.
    client.onNotificationOpen(async ({ event, paseo, navigation, openScreen }) => {
      const pr = typeof event.data?.pr === "string" ? event.data.pr : null;
      const agentId = pr ? await findPrAgent(paseo, pr) : null;
      if (agentId) navigation.openAgent({ agentId });
      else openScreen({ screenId: "radar", params: pr ? { pr } : {} });
    }),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}
