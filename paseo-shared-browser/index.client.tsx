import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { AgentAccessSettings } from "./client/agent-access-settings";
import { SharedBrowserPanel } from "./client/browser";
import {
  type BrowserPanelParams,
  browserPanelParamsSchema,
  PANEL_ID,
} from "./client/browser-panel-state";
import { contributeSharedBrowserPill } from "./client/browser-presence";
import { contributeSharedBrowserSidebar } from "./client/sidebar";

const SETTINGS_ID = "agent-access";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Shared Browser",
      icon: "PanelsTopLeft",
      locations: ["workspace", "explorer"],
      minWidth: 360,
      params: browserPanelParamsSchema,
      Component: function SharedBrowser(props: PluginWorkspacePanelProps<BrowserPanelParams>) {
        return (
          <SharedBrowserPanel {...props} openAgentAccess={() => client.openSettings(SETTINGS_ID)} />
        );
      },
    }),
    client.addAction({
      id: "open",
      title: "Open Shared Browser",
      icon: "PanelsTopLeft",
      context: "workspace",
      run: ({ workspaceLayout }) => {
        workspaceLayout.open({ panelId: PANEL_ID });
      },
    }),
    client.addAction({
      id: "control.toggle",
      title: "Take or release Shared Browser control",
      icon: "MousePointer2",
      context: "workspace",
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Alt+B" }),
    client.addKeybinding({
      action: "control.toggle",
      combo: "Mod+Alt+K",
      when: { scope: "browser" },
    }),
    client.addCommandCenterItem({
      id: "open-shared-browser",
      action: "open",
      keywords: ["browser", "shared", "remote"],
    }),
    client.addSlashCommand({
      name: "browse",
      description: "Open an address in the Shared Browser",
      argumentHint: "[url]",
      context: "workspace",
      onSubmit({ args, workspaceLayout }) {
        workspaceLayout.open({ panelId: PANEL_ID, params: args ? { url: args } : {} });
      },
    }),
    client.addSettingsScreen({
      id: SETTINGS_ID,
      title: "Shared Browser",
      icon: "PanelsTopLeft",
      Component: AgentAccessSettings,
    }),
    contributeSharedBrowserSidebar(client),
    contributeSharedBrowserPill(client),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
