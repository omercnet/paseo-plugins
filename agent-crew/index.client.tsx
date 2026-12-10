import type {
  PluginClientContext,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { addCrewActions } from "./client/actions";
import { createAutoOpenManager } from "./client/auto-open";
import { createCrewFooter } from "./client/chat-footer";
import { AgentCrew } from "./client/main";
import { type CrewPanelParams, crewPanelParams } from "./client/panel-state";
import { AgentCrewSettingsScreen } from "./client/settings-screen";
import { createActiveCrewsItem } from "./client/sidebar";
import { agentCrewSettings } from "./shared/settings";

export default function contribute(client: PluginClientContext) {
  const autoOpen = createAutoOpenManager(client);

  function SettingsSurface(props: PluginSurfaceProps) {
    return <AgentCrewSettingsScreen {...props} onAutoOpenChange={autoOpen.setEnabled} />;
  }

  function CrewPanel(props: PluginWorkspacePanelProps<CrewPanelParams>) {
    return (
      <AgentCrew {...props} onOpenSettings={() => client.openSettings(agentCrewSettings.id)} />
    );
  }

  const removeSettings = client.addSettingsScreen({
    id: agentCrewSettings.id,
    title: "Agent Crew settings",
    icon: "Settings",
    Component: SettingsSurface,
  });
  const removeWorkspacePanel = client.addWorkspacePanel({
    id: "crew",
    title: "Agent Crew",
    icon: "Network",
    locations: ["explorer"],
    minWidth: 360,
    params: crewPanelParams,
    identity: ({ rootAgentId }) => rootAgentId ?? "",
    Component: CrewPanel,
  });
  const removeActions = addCrewActions(client);
  const removeFooter = client.addChatFooterItem({
    id: "crew-summary",
    Component: createCrewFooter(client),
  });
  const removeActiveCrews = client.addSidebarHeaderItem({
    id: "active-crews",
    title: "Active crews",
    Component: createActiveCrewsItem(client),
  });

  return () => {
    removeActiveCrews();
    removeFooter();
    removeActions();
    removeWorkspacePanel();
    removeSettings();
    autoOpen.dispose();
  };
}
