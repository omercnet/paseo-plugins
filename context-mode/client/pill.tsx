import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useMessages } from "./messages";

/** Opens Knowledge scoped to the agent whose composer shows the pill. */
export function ContextModeComposerPill({
  agentId,
  workspaceId,
  openScreen,
}: PluginComposerPillItemProps) {
  const { t } = useMessages();
  return (
    <ComposerPill
      icon="Gauge"
      label="Context Mode"
      title={t("menu.knowledge")}
      onPress={() =>
        openScreen({
          screenId: "context-mode",
          params: { section: "knowledge", agentId, workspaceId },
        })
      }
    />
  );
}
