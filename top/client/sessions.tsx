import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { formatBytes, formatCores, sessionLabel } from "../shared/format";
import { HISTORY_LENGTH, type Session } from "../shared/usage";
import { Sparkline } from "./gauge";

export type SessionSort = "cpu" | "memory";

const SORTS: ReadonlyArray<readonly [SessionSort, string]> = [
  ["cpu", "CPU"],
  ["memory", "Memory"],
];

export function toSessionSort(value: unknown): SessionSort {
  return value === "memory" ? "memory" : "cpu";
}

/** The host lists sessions flagged first, then busiest; memory order is by resident memory alone. */
export function sortSessions(sessions: readonly Session[], sort: SessionSort): Session[] {
  return sort === "memory" ? [...sessions].sort((a, b) => b.rss - a.rss) : [...sessions];
}

interface SessionsProps {
  theme: PluginTheme;
  /** `null` where the host cannot attribute processes to agents, or scanning is turned off. */
  sessions: Session[] | null;
  other: { cores: number; rss: number };
  onOpenAgent?: (agentId: string) => void;
  sort?: SessionSort;
  /** Shows the sort control. */
  onSort?: (sort: SessionSort) => void;
}

/** Load by agent session, with what is actually burning it and a few minutes of its CPU. */
export function Sessions({
  theme,
  sessions,
  other,
  onOpenAgent,
  sort = "cpu",
  onSort,
}: SessionsProps) {
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  const rows = [
    <View key="heading" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <Text style={{ ...muted, letterSpacing: 0.6, flex: 1 }}>LOAD BY SESSION</Text>
      {onSort &&
        SORTS.map(([value, label]) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityState={{ selected: sort === value }}
            accessibilityLabel={`Sort by ${label}`}
            onPress={() => onSort(value)}
          >
            <Text
              style={{
                fontSize: 12,
                color: sort === value ? theme.colors.foreground : theme.colors.foregroundMuted,
              }}
            >
              {label}
            </Text>
          </Pressable>
        ))}
    </View>,
  ];

  if (sessions === null) {
    rows.push(
      <Text key="unsupported" style={muted}>
        Per-session load is turned off in Top's settings, or not available on this host.
      </Text>,
    );
  } else if (sessions.length === 0) {
    rows.push(
      <Text key="empty" style={muted}>
        No agent is running anything right now.
      </Text>,
    );
  }
  const listed = sortSessions(sessions ?? [], sort);
  const allCores = listed.flatMap((session) => session.history);
  // One scale for every row, so their graphs compare; at least a core, so near-idle ones stay low.
  const scale = Math.max(1, ...allCores);
  for (const session of listed) {
    const detail = [session.workspace, session.command].filter(Boolean).join(" · ");
    const tone = session.heavy ? theme.colors.statusDanger : theme.colors.foreground;
    rows.push(
      <Pressable
        key={session.agentId}
        accessibilityRole={onOpenAgent ? "button" : undefined}
        disabled={!onOpenAgent}
        onPress={() => onOpenAgent?.(session.agentId)}
        style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }}
      >
        <View style={{ width: 14 }}>
          {session.heavy && <Icon name="Flame" size={14} color={theme.colors.statusDanger} />}
        </View>
        {session.provider && (
          <ProviderIcon
            provider={session.provider}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        )}
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14 }}>
            {sessionLabel(session)}
          </Text>
          <Text numberOfLines={1} style={muted}>
            {detail}
          </Text>
        </View>
        <Sparkline
          theme={theme}
          values={session.history}
          scale={scale}
          width={72}
          height={18}
          slots={HISTORY_LENGTH}
          color={() => (session.heavy ? theme.colors.statusDanger : theme.colors.accent)}
        />
        <View style={{ alignItems: "flex-end" }}>
          <Text style={{ color: tone, fontSize: 14, fontVariant: ["tabular-nums"] }}>
            {formatCores(session.cores)}
          </Text>
          <Text style={{ ...muted, fontVariant: ["tabular-nums"] }}>
            {formatBytes(session.rss)}
          </Text>
        </View>
      </Pressable>,
    );
  }
  if (sessions !== null && (other.cores > 0 || other.rss > 0)) {
    rows.push(
      <View key="other" style={{ flexDirection: "row", gap: 10, paddingTop: 6 }}>
        <View style={{ width: 14 }} />
        <Text style={{ ...muted, flex: 1 }}>Everything else</Text>
        <Text style={{ ...muted, fontVariant: ["tabular-nums"] }}>
          {`${formatCores(other.cores)} · ${formatBytes(other.rss)}`}
        </Text>
      </View>,
    );
  }
  return <View style={{ gap: 2 }}>{rows}</View>;
}
