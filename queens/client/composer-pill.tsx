import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { QueenPillIcon, QueensPopover } from "./queens-popover";

export function QueensPill({ openPopover }: PluginComposerPillItemProps) {
  return (
    <ComposerPill
      icon={QueenPillIcon}
      label="Queens"
      title="Play Queens"
      onPress={() => openPopover(QueensPopover)}
    />
  );
}
