import type { PluginClientContext, PluginGlobalCommandContext } from "@getpaseo/plugin/client";

/** Active while a Queens game (screen or popover) is mounted; its letter keys apply only there. */
export const QUEENS_SCOPE = "queens";

const openQueens = ({ openScreen }: PluginGlobalCommandContext) =>
  openScreen({ screenId: "queens" });

export function registerQueensActions(client: PluginClientContext) {
  return [
    client.addAction({
      id: "open",
      title: "Open Queens",
      icon: "Crown",
      context: "global",
      run: openQueens,
    }),
    // Taken by the mounted game; with no game on screen it opens Queens instead.
    client.addAction({
      id: "puzzle.next",
      title: "Next Queens puzzle",
      icon: "SkipForward",
      context: "global",
      run: openQueens,
    }),
    client.addAction({ id: "hint", title: "Queens hint", icon: "Lightbulb", context: "global" }),
    client.addAction({ id: "undo", title: "Undo Queens move", icon: "Undo2", context: "global" }),
    client.addKeybinding({ action: "open", combo: "Mod+Alt+Q" }),
    client.addKeybinding({ action: "puzzle.next", combo: "N", when: { scope: QUEENS_SCOPE } }),
    client.addKeybinding({ action: "hint", combo: "H", when: { scope: QUEENS_SCOPE } }),
    client.addKeybinding({ action: "undo", combo: "U", when: { scope: QUEENS_SCOPE } }),
    client.addCommandCenterItem({
      id: "open-queens",
      action: "open",
      keywords: ["queens", "logic", "puzzle", "game", "resume"],
    }),
    client.addCommandCenterItem({
      id: "next-queens-puzzle",
      action: "puzzle.next",
      keywords: ["queens", "new", "puzzle", "game"],
    }),
  ];
}
