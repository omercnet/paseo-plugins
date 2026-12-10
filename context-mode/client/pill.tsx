import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";

/** Opens Knowledge scoped to the agent whose composer shows the pill. */
export function ContextModeComposerPill({
  agentId,
  workspaceId,
  openScreen,
}: PluginComposerPillItemProps) {
  return (
    <ComposerPill
      icon="Gauge"
      label="Context Mode"
      title="Open Context Mode knowledge"
      onPress={() =>
        openScreen({
          screenId: "context-mode",
          params: { section: "knowledge", agentId, workspaceId },
        })
      }
    />
  );
}
