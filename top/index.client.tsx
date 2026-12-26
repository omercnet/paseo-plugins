import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentLoad } from "./client/chat-footer";
import { joinFleet } from "./client/fleet";
import { TopFooter } from "./client/footer";
import { HOSTS_SCREEN_ID, HostsScreen, HostsSidebarItem } from "./client/hosts";
import { TopPanel, TopScreen } from "./client/screen";
import { TopSettingsScreen } from "./client/settings";
import { SCREEN_ID } from "./client/usage";
import { getUsage } from "./shared/usage";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    joinFleet(() => client.rpc(getUsage, {})),
    client.addScreen({ id: SCREEN_ID, title: "Top", Component: TopScreen }),
    client.addScreen({ id: HOSTS_SCREEN_ID, title: "All hosts", Component: HostsScreen }),
    client.addSidebarHeaderItem({
      id: HOSTS_SCREEN_ID,
      title: "All hosts",
      Component: HostsSidebarItem,
    }),
    client.addSidebarFooterItem({ id: SCREEN_ID, title: "Top", Component: TopFooter }),
    client.addWorkspacePanel({
      id: SCREEN_ID,
      title: "Top",
      icon: "Activity",
      locations: ["workspace", "explorer"],
      minWidth: 320,
      Component: TopPanel,
    }),
    client.addChatFooterItem({ id: "agent-load", Component: AgentLoad }),
    client.addSettingsScreen({
      id: "settings",
      title: "Top",
      icon: "Settings",
      Component: TopSettingsScreen,
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
