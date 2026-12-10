import type { PluginPopoverProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { formatPercent } from "../shared/format";
import { Dial } from "./gauge";
import { DIALS } from "./screen";
import { Sessions } from "./sessions";
import { SCREEN_ID, useUsage } from "./usage";

const TOP_SESSIONS = 3;
const NO_LOAD = { cores: 0, rss: 0 };

/** A glance from the sidebar footer: the dials and the busiest sessions, without leaving the page. */
export function TopPopover({ theme, host, openScreen }: PluginPopoverProps) {
  const usage = useUsage(host.id);
  const sessions = usage.data?.sessions?.slice(0, TOP_SESSIONS) ?? null;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      {usage.isError && (
        <Text style={{ color: theme.colors.statusDanger }}>
          Usage is unavailable. Check that the top plugin is running on this host.
        </Text>
      )}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: 8,
          paddingBottom: 12,
        }}
      >
        {DIALS.map(({ label, icon, pick }) => {
          const value = usage.data ? pick(usage.data) : null;
          return (
            <Dial
              key={label}
              theme={theme}
              size={100}
              icon={icon}
              label={label}
              value={value}
              text={formatPercent(value)}
            />
          );
        })}
      </View>
      {usage.data && <Sessions theme={theme} sessions={sessions} other={NO_LOAD} />}
      <Pressable accessibilityRole="button" onPress={() => openScreen({ screenId: SCREEN_ID })}>
        <Text style={{ color: theme.colors.accent, fontSize: 14 }}>Open Top</Text>
      </Pressable>
    </ScrollView>
  );
}
