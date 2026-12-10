import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { BUCKET_TITLES, BUCKETS } from "./radar";
import { BUCKET_TONES } from "./screen-state";
import { useRadar } from "./use-radar";

/** The most urgent PR Radar bucket among the workspace's pull requests. Rows share one query. */
export function RadarRowBadge({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { rows } = useRadar(host.id, 30, false);
  const linked = rows.filter((row) => row.workspaceIds.includes(workspaceId));
  const bucket = BUCKETS.find((candidate) => linked.some((row) => row.bucket === candidate));
  if (!bucket) return null;
  const row = linked.find((candidate) => candidate.bucket === bucket);
  return (
    <WorkspaceRowBadge
      icon="Radar"
      label={BUCKET_TITLES[bucket]}
      tone={BUCKET_TONES[bucket]}
      accessibilityLabel={`PR Radar: ${BUCKET_TITLES[bucket]}${row ? `, ${row.reason}` : ""}`}
    />
  );
}
