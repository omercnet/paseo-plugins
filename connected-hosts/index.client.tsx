import type { PluginClientContext } from "@getpaseo/plugin/client";
import { followHostCommands } from "./client/commands";
import { ConnectedHostScreen } from "./client/host-screen";
import { ADD_ACTION, HOST_SCREEN_ID, OPEN_ACTION, SCREEN_ID } from "./client/hosts";
import { ConnectedHostsScreen } from "./client/screen";
import { ConnectedHostsSidebarItem } from "./client/sidebar";

const KEYWORDS = ["hosts", "daemon", "remote", "connect", "ssh"];

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({ id: SCREEN_ID, title: "Connected hosts", Component: ConnectedHostsScreen }),
    client.addScreen({
      id: HOST_SCREEN_ID,
      title: "Connected host",
      Component: ConnectedHostScreen,
    }),
    client.addSidebarHeaderItem({
      id: SCREEN_ID,
      title: "Connected hosts",
      Component: ConnectedHostsSidebarItem,
    }),
    client.addAction({
      id: OPEN_ACTION,
      title: "Manage connected hosts",
      icon: "Network",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: SCREEN_ID }),
    }),
    client.addKeybinding({ action: OPEN_ACTION, combo: "Mod+Shift+H" }),
    client.addAction({
      id: ADD_ACTION,
      title: "Add connected host",
      icon: "Plus",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: SCREEN_ID, params: { add: "1" } }),
    }),
    client.addCommandCenterItem({
      id: "manage-connected-hosts",
      action: OPEN_ACTION,
      keywords: KEYWORDS,
    }),
    client.addCommandCenterItem({
      id: "add-connected-host",
      action: ADD_ACTION,
      keywords: KEYWORDS,
    }),
    followHostCommands(client),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
