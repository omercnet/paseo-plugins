import type { PluginClientContext } from "@getpaseo/plugin/client";
import { registerQueensActions } from "./actions";
import { QueensPill } from "./composer-pill";
import { QueensSidebar } from "./queens-sidebar";
import { PaseoQueensScreen } from "./queens-surface";
import { queensScreenTitle } from "./screen-navigation";
import { disposePersistedGames } from "./use-persisted-game";

export function registerPaseoQueensClient(client: PluginClientContext) {
  const cleanups = [
    disposePersistedGames,
    client.addScreen({
      id: "queens",
      title: queensScreenTitle,
      Component: PaseoQueensScreen,
    }),
    client.addSidebarHeaderItem({ id: "queens", title: "Queens", Component: QueensSidebar }),
    client.addComposerPillItem({ id: "queens", title: "Queens", Component: QueensPill }),
    ...registerQueensActions(client),
  ];

  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}

export default registerPaseoQueensClient;
