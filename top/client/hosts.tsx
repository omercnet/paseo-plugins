import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useHosts,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { Pressable, ScrollView, Text, View } from "react-native";
import { type HostReading, type HostState, highest } from "../shared/fleet";
import { formatPercent, formatRate, sessionLabel } from "../shared/format";
import { HISTORY_LENGTH } from "../shared/usage";
import { useFleet } from "./fleet";
import { levelColor, zoneColor } from "./format";
import { Dial, Sparkline } from "./gauge";
import { DIALS, UsageView } from "./screen";
import { toSessionSort } from "./sessions";

export const HOSTS_SCREEN_ID = "hosts";
const CARD = 320;
const DIAL = 92;

const STATE: Record<Exclude<HostState, "live">, string> = {
  loading: "Reading…",
  silent: "Top is not answering here. Install or update it on this host.",
  offline: "Not connected",
};

/** Only with two hosts or more: for a single one the Top screen already shows everything. */
export function HostsSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  if (useHosts().length < 2) return null;
  return (
    <SidebarRow
      icon="Server"
      active={currentScreen?.screenId === HOSTS_SCREEN_ID}
      onPress={() => openScreen({ screenId: HOSTS_SCREEN_ID })}
    />
  );
}

function HostCard({
  theme,
  entry,
  onPress,
}: {
  theme: PluginTheme;
  entry: HostReading;
  onPress: () => void;
}) {
  const { label, state, usage } = entry;
  const { colors } = theme;
  const heavy = usage?.sessions?.filter((session) => session.heavy).length ?? 0;
  const busiest = usage?.sessions?.[0];
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={usage ? `${label}, details` : `${label}, ${STATE[state as "offline"]}`}
      disabled={!usage}
      onPress={onPress}
      style={{
        flexGrow: 1,
        flexBasis: CARD,
        maxWidth: 480,
        gap: 12,
        padding: 16,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: usage ? colors.statusSuccess : colors.foregroundMuted,
          }}
        />
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: colors.foreground, fontSize: 16, fontWeight: "600" }}
        >
          {label}
        </Text>
        {heavy > 0 && (
          <View
            accessible
            accessibilityLabel={`${heavy} heavy ${heavy === 1 ? "session" : "sessions"}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
          >
            <Icon name="Flame" size={13} color={colors.statusDanger} />
            <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{heavy}</Text>
          </View>
        )}
        {usage && <Icon name="ChevronRight" size={16} color={colors.foregroundMuted} />}
      </View>
      {usage ? (
        <>
          <View style={{ flexDirection: "row", justifyContent: "space-around" }}>
            {DIALS.map(({ label: name, icon, pick }) => (
              <Dial
                key={name}
                theme={theme}
                size={DIAL}
                icon={icon}
                label={name}
                value={pick(usage)}
                text={formatPercent(pick(usage))}
              />
            ))}
          </View>
          <Sparkline
            theme={theme}
            values={usage.history.map((sample) => sample.cpu)}
            scale={100}
            width={CARD - 32}
            slots={HISTORY_LENGTH}
            color={(sample) =>
              sample === null ? colors.foregroundMuted : zoneColor(theme, sample)
            }
          />
          <Text numberOfLines={1} style={muted}>
            {`Disk I/O ${formatRate(usage.io)}`}
            {busiest ? ` · ${sessionLabel(busiest)}` : ""}
          </Text>
        </>
      ) : (
        <Text style={muted}>{STATE[state as Exclude<HostState, "live">]}</Text>
      )}
    </Pressable>
  );
}

/** Every connected host side by side; pressing one shows its dials, history and sessions. */
export function HostsScreen({ theme, layout, navigation, params, openScreen }: PluginScreenProps) {
  const entries = useFleet();
  const { colors } = theme;
  const open = (next: Record<string, string>) =>
    openScreen({ screenId: HOSTS_SCREEN_ID, params: next });
  const chosen = entries.find((entry) => entry.serverId === params.host);

  if (params.host && chosen) {
    const { serverId, label, usage } = chosen;
    return (
      <UsageView
        theme={theme}
        layout={layout}
        label={label}
        usage={usage}
        failed={chosen.state === "silent" || chosen.state === "offline"}
        onBack={() => open({})}
        onOpenAgent={
          navigation ? (agentId) => navigation.openAgent({ agentId, serverId }) : undefined
        }
        sort={toSessionSort(params.sort)}
        onSort={(sort) => open({ host: serverId, sort })}
      />
    );
  }

  const live = entries.filter((entry) => entry.usage).length;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 20 }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 16 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {`${live} of ${entries.length} reporting${live > 1 ? " · highest:" : ""}`}
        </Text>
        {DIALS.map(({ label, icon, pick }) => {
          const top = highest(entries, pick);
          return (
            top && (
              <View
                key={label}
                accessible
                accessibilityLabel={`Highest ${label}: ${top.label} ${formatPercent(top.value)}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
              >
                <Icon name={icon} size={13} color={levelColor(theme, top.value)} />
                <Text style={{ color: colors.foreground, fontSize: 13 }}>
                  {`${top.label} ${formatPercent(top.value)}`}
                </Text>
              </View>
            )
          );
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {entries.map((entry) => (
          <HostCard
            key={entry.serverId}
            theme={theme}
            entry={entry}
            onPress={() => open({ host: entry.serverId })}
          />
        ))}
      </View>
    </ScrollView>
  );
}
