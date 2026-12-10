import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ActiveBeadPill } from "./client/active-bead";
import {
  BEAD_PANEL_ID,
  BEAD_SCREEN_ID,
  BEADS_ACTIONS,
  BEADS_PANEL_ID,
  beadPanelParamsSchema,
  parseBeadScreenParams,
} from "./client/beads-view";
import { BeadPanel, BeadScreen, PaseoBeads } from "./client/paseo-beads";
import { ReadyBeadsItem, ReadyBeadsRowBadge } from "./client/ready-beads";
import { draftReadyBead } from "./client/send-bead";

const KEYWORDS = ["beads", "issues", "dependencies", "ready", "work queue"];

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addWorkspacePanel({
      id: BEADS_PANEL_ID,
      title: "Beads",
      icon: "CircleDot",
      locations: ["workspace", "explorer"],
      // The list and the detail sit side by side.
      minWidth: 560,
      Component: PaseoBeads,
    }),
    client.addWorkspacePanel({
      id: BEAD_PANEL_ID,
      title: "Bead",
      icon: "CircleDot",
      locations: ["workspace", "explorer"],
      minWidth: 360,
      params: beadPanelParamsSchema,
      identity: ({ bead }) => bead,
      Component: BeadPanel,
    }),
    client.addAction({
      id: BEADS_ACTIONS.open,
      title: "Open Beads",
      icon: "CircleDot",
      context: "workspace",
      run({ workspaceLayout }) {
        workspaceLayout.open({ panelId: BEADS_PANEL_ID });
      },
    }),
    // Handled by a focused Beads panel, which selects the next bead in its Ready lane.
    client.addAction({
      id: BEADS_ACTIONS.readyNext,
      title: "Next ready bead",
      icon: "CircleDot",
      context: "workspace",
    }),
    client.addKeybinding({ action: BEADS_ACTIONS.open, combo: "Mod+Alt+B" }),
    client.addKeybinding({ action: BEADS_ACTIONS.readyNext, combo: "J" }),
    client.addCommandCenterItem({
      id: "open-beads",
      action: BEADS_ACTIONS.open,
      keywords: KEYWORDS,
    }),
    client.addCommandCenterItem({
      id: "next-ready-bead",
      action: BEADS_ACTIONS.readyNext,
      keywords: KEYWORDS,
    }),
    client.addCommandCenterItem({
      id: "draft-ready-bead",
      title: "Add next ready bead to composer",
      icon: "CircleDot",
      keywords: [...KEYWORDS, "agent", "send", "prompt"],
      context: "agent",
      onSelect: draftReadyBead,
    }),
    client.addScreen({
      id: BEAD_SCREEN_ID,
      title: (params) => parseBeadScreenParams(params)?.issueId ?? "Bead",
      Component: BeadScreen,
    }),
    client.addSidebarHeaderItem({
      id: "ready-beads",
      title: "Ready beads",
      Component: ReadyBeadsItem,
    }),
    client.addWorkspaceRowBadgeItem({
      id: "lane-counts",
      title: "Ready and blocked beads",
      icon: "CircleDot",
      Component: ReadyBeadsRowBadge,
    }),
    client.addComposerPillItem({
      id: "active-bead",
      title: "Beads in progress",
      Component: ActiveBeadPill,
    }),
  ];

  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
