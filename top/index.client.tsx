import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentLoad } from "./client/chat-footer";
import { TopFooter } from "./client/footer";
import { TopPanel, TopScreen } from "./client/screen";
import { TopSettingsScreen } from "./client/settings";
import { SCREEN_ID } from "./client/usage";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: SCREEN_ID, title: "Top", Component: TopScreen }),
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
