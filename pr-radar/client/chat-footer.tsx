import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Pressable, Text, View } from "react-native";
import { BUCKET_TITLES, checkSummary } from "./radar";
import { bucketColor } from "./screen-state";
import { useRadar } from "./use-radar";

/** The pull request this agent works on, with its radar bucket and checks; opens it in the radar. */
export function PrChatFooter({ agentId, host, theme, openScreen }: PluginChatFooterItemProps) {
  const { rows } = useRadar(host.id, 30, false);
  const row = rows.find(({ agents }) => agents.some(({ id }) => id === agentId));
  if (!row) return null;
  const pr = `${row.repository}#${row.number ?? "PR"}`;
  const summary = `${BUCKET_TITLES[row.bucket]} · ${row.reason} · ${checkSummary(row)}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${pr}: ${summary}. Open in PR Radar`}
      onPress={() => openScreen({ screenId: "radar", params: { pr: row.id } })}
      style={({ pressed }) => ({
        marginHorizontal: 16,
        marginVertical: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          backgroundColor: bucketColor(row.bucket, theme.colors),
        }}
      />
      <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{pr}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, flex: 1 }} numberOfLines={1}>
        {summary}
      </Text>
    </Pressable>
  );
}
