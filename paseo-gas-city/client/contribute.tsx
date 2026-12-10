import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CityScreen } from "./city-screen";
import { queueSlingIntent } from "./dispatch-intent";
import { FactoryPanel } from "./factory-panel";
import { GasCitySurface } from "./gas-city-surface";
import { ItemPanel } from "./item-panel";
import { RigFooter } from "./rig-footer";
import { RigPill } from "./rig-pill";
import { GasCitySettingsScreen } from "./settings-screen";
import { GasCitySidebarItem } from "./sidebar-item";
import {
  CITY_SCREEN_ID,
  cityScreenTitle,
  FACTORY_PANEL_ID,
  factoryIdentity,
  factoryPanelParams,
  ITEM_PANEL_ID,
  itemIdentity,
  itemPanelParams,
} from "./view-model";

// The main screen keeps the old sidebar item id so saved links keep working.
function addNavigation(client: PluginClientContext) {
  return [
    client.addScreen({ id: "gas-city", title: "Gas City", Component: GasCitySurface }),
    client.addScreen({ id: CITY_SCREEN_ID, title: cityScreenTitle, Component: CityScreen }),
    client.addSidebarHeaderItem({
      id: "gas-city",
      title: "Gas City",
      Component: GasCitySidebarItem,
    }),
  ];
}

function addPanels(client: PluginClientContext) {
  return [
    client.addWorkspacePanel({
      id: FACTORY_PANEL_ID,
      title: "Factory",
      icon: "Factory",
      locations: ["workspace", "explorer"],
      minWidth: 360,
      params: factoryPanelParams,
      identity: factoryIdentity,
      Component: FactoryPanel,
    }),
    client.addWorkspacePanel({
      id: ITEM_PANEL_ID,
      title: "Gas City item",
      icon: "PanelRight",
      locations: ["workspace", "explorer"],
      minWidth: 320,
      params: itemPanelParams,
      identity: itemIdentity,
      Component: ItemPanel,
    }),
  ];
}

function addShortcuts(client: PluginClientContext) {
  return [
    client.addAction({
      id: "open",
      title: "Open Gas City",
      icon: "Factory",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: "gas-city" }),
    }),
    client.addAction({
      id: "sling",
      title: "Sling work in Gas City",
      icon: "Send",
      context: "workspace",
      run({ workspace, workspaceLayout }) {
        queueSlingIntent(workspace.id, "");
        workspaceLayout.open({ panelId: FACTORY_PANEL_ID });
      },
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Alt+G" }),
    client.addKeybinding({ action: "sling", combo: "Mod+Alt+S" }),
    client.addCommandCenterItem({
      id: "open-gas-city",
      action: "open",
      keywords: ["gas city", "supervisor", "sessions", "convoys", "operator"],
    }),
    client.addCommandCenterItem({
      id: "sling-gas-city-work",
      action: "sling",
      keywords: ["gas city", "dispatch", "bead", "agent role"],
    }),
  ];
}

export function registerGasCityClient(client: PluginClientContext) {
  const cleanups = [
    client.addSettingsScreen({
      id: "gas-city",
      title: "Gas City settings",
      icon: "Settings",
      Component: GasCitySettingsScreen,
    }),
    ...addNavigation(client),
    ...addPanels(client),
    ...addShortcuts(client),
    client.addCommandCenterItem({
      id: "configure-gas-city",
      title: "Configure Gas City",
      icon: "Settings",
      keywords: ["gas city", "endpoint", "observe only", "mutations"],
      context: "global",
      onSelect({ openSettings }) {
        openSettings("gas-city");
      },
    }),
    client.addCommandCenterItem({
      id: "open-gas-city-factory",
      title: "Open Gas City Factory",
      icon: "Factory",
      keywords: ["gas city", "workspace", "rig", "sessions", "convoys"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        workspaceLayout.open({ panelId: FACTORY_PANEL_ID });
      },
    }),
    client.addCommandCenterItem({
      id: "open-agent-gas-city-factory",
      title: "Open Gas City Factory",
      icon: "Factory",
      keywords: ["gas city", "workspace", "agent", "session"],
      context: "agent",
      onSelect({ workspaceLayout }) {
        workspaceLayout.open({ panelId: FACTORY_PANEL_ID });
      },
    }),
    client.addSlashCommand({
      name: "sling",
      description: "Confirm and dispatch a Gas City bead to an agent role",
      argumentHint: "<bead-id> [agent-role]",
      context: "workspace",
      onSubmit({ workspace, args, workspaceLayout }) {
        queueSlingIntent(workspace.id, args);
        workspaceLayout.open({ panelId: FACTORY_PANEL_ID });
      },
    }),
    client.addComposerPillItem({ id: "gas-city-rig", title: "Gas City rig", Component: RigPill }),
    client.addChatFooterItem({ id: "gas-city-rig-health", Component: RigFooter }),
  ];

  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
