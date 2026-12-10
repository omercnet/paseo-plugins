import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { HOST_SCREEN_ID, SCREEN_ID } from "./hosts";

export function ConnectedHostsSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Network"
      active={currentScreen?.screenId === SCREEN_ID || currentScreen?.screenId === HOST_SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
    />
  );
}
