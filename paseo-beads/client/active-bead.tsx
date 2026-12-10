import {
  type PluginComposerPillItemProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { getWorkspaceBeads } from "../shared/beads";
import { BEAD_PANEL_ID, BEADS_PANEL_ID, beadsSnapshotQueryKey, buildBeadsView } from "./beads-view";
import { snapshotFreshMs } from "./ready-scan";

/** Pills sit on every visible agent tab, so they poll less often than an open panel. */
const PILL_REFRESH_MS = 60_000;

/**
 * The in-progress work of the agent's workspace, above its composer. Beads does not know which
 * agent claimed a bead, so the pill shows the workspace's in-progress lane: one bead opens in a
 * tab beside the chat, several open the Beads panel.
 */
export function ActiveBeadPill({ host, workspaceId }: PluginComposerPillItemProps) {
  const loadSnapshot = useRpc(getWorkspaceBeads);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const { data } = useQuery({
    queryKey: beadsSnapshotQueryKey(host.id, workspaceId),
    queryFn: () => loadSnapshot({ workspaceId }),
    staleTime: (query) => snapshotFreshMs(query.state.data),
    refetchInterval: (query) => Math.max(snapshotFreshMs(query.state.data), PILL_REFRESH_MS),
  });
  const active = buildBeadsView(data?.issues ?? []).lanes.in_progress;
  const [first] = active;
  if (!first) return null;

  if (active.length === 1) {
    return (
      <ComposerPill
        icon="CircleDot"
        label={first.id}
        title={`${first.id}: ${first.title}`}
        // async: a layout error rejects, and the pill shows rejections as a toast.
        onPress={async () => {
          workspaceLayout.open(
            { panelId: BEAD_PANEL_ID, params: { bead: first.id } },
            { placement: { type: "beside" } },
          );
        }}
      />
    );
  }
  return (
    <ComposerPill
      icon="CircleDot"
      label={`${active.length} in progress`}
      title="Open Beads"
      onPress={async () => {
        workspaceLayout.open({ panelId: BEADS_PANEL_ID }, { placement: { type: "beside" } });
      }}
    />
  );
}
