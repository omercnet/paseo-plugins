import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DETAIL_SCREEN_ID, SCREEN_ID, SETTINGS_ID } from "./client/queries";
import { SandboxScreen } from "./client/sandbox-screen";
import { SandboxesScreen } from "./client/sandboxes-screen";
import { SandboxSettingsScreen } from "./client/settings-screen";
import { SandboxesSidebarItem } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({
      id: SCREEN_ID,
      title: "Sandboxes",
      Component: (props) => (
        <SandboxesScreen {...props} openCredentials={() => client.openSettings(SETTINGS_ID)} />
      ),
    }),
    client.addScreen({
      id: DETAIL_SCREEN_ID,
      title: (params) => params.name || "Sandbox",
      Component: SandboxScreen,
    }),
    client.addSidebarHeaderItem({
      id: SCREEN_ID,
      title: "Sandboxes",
      Component: SandboxesSidebarItem,
    }),
    client.addSettingsScreen({
      id: SETTINGS_ID,
      title: "Sandbox credentials",
      icon: "Box",
      Component: SandboxSettingsScreen,
    }),
    client.addAction({
      id: "open",
      title: "Open Sandboxes",
      icon: "Box",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: SCREEN_ID }),
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Shift+X" }),
    client.addCommandCenterItem({ id: "open", action: "open", keywords: ["docker", "container"] }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
