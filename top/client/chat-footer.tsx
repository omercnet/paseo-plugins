import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "react-native";
import { formatBytes, formatCores } from "../shared/format";
import { SCREEN_ID, useUsage } from "./usage";

/** What this agent's process tree costs right now, at the bottom of its chat. */
export function AgentLoad({ theme, host, agentId, openScreen }: PluginChatFooterItemProps) {
  const usage = useUsage(host.id);
  const session = usage.data?.sessions?.find((listed) => listed.agentId === agentId);
  if (!session) return null;
  const color = session.heavy ? theme.colors.statusDanger : theme.colors.foregroundMuted;
  const text = `${formatCores(session.cores)} · ${formatBytes(session.rss)} · ${session.command}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${session.heavy ? "Heavy: " : ""}${text}. Open Top`}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 }}
    >
      <Icon name={session.heavy ? "Flame" : "Activity"} size={12} color={color} />
      <Text numberOfLines={1} style={{ color, fontSize: 12, fontVariant: ["tabular-nums"] }}>
        {text}
      </Text>
    </Pressable>
  );
}
