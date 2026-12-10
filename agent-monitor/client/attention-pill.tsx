import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useAttentionSummary } from "./monitor-data";
import { MONITOR_SCREEN_ID } from "./sidebar";

/** "N need you" above every composer, counting other agents that need attention on any host. */
export function AttentionPill({ agentId, openScreen }: PluginComposerPillItemProps) {
  const { label } = useAttentionSummary(agentId);
  if (!label) return null;
  return (
    <ComposerPill
      icon="Radar"
      label={`${label} need you`}
      title={`${label} other agents need attention`}
      onPress={() => openScreen({ screenId: MONITOR_SCREEN_ID, params: { bucket: "attention" } })}
    />
  );
}
