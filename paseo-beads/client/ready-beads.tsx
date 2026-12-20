import {
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
  usePaseo,
  useRpc,
} from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { getWorkspaceBeads } from "../shared/beads";
import { BEAD_SCREEN_ID, describeReadyBeads } from "./beads-view";
import { countText, errorMessage, ID_FONT_FAMILY, priorityColor } from "./paseo-beads";
import { READY_LIST_LIMIT, scanReadyBeads } from "./ready-scan";

/** The scan reads every project's Beads, so it runs rarely in the background and on popover open. */
const READY_REFRESH_INTERVAL_MS = 120_000;
/** The largest workspace page the daemon serves. */
const WORKSPACE_PAGE_SIZE = 200;

function useReadyBeads(hostId: string, refetchOnMount: true | "always") {
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  const loadSnapshot = useRpc(getWorkspaceBeads);
  return useQuery({
    queryKey: ["paseo-beads", "ready", hostId],
    queryFn: ({ signal }) =>
      scanReadyBeads({
        hostId,
        signal,
        queryClient,
        loadSnapshot,
        listWorkspaces: (cursor) =>
          paseo.workspaces.list({
            page: cursor ? { limit: WORKSPACE_PAGE_SIZE, cursor } : { limit: WORKSPACE_PAGE_SIZE },
          }),
      }),
    staleTime: READY_REFRESH_INTERVAL_MS / 2,
    refetchInterval: READY_REFRESH_INTERVAL_MS,
    refetchOnMount,
    refetchOnWindowFocus: false,
  });
}

export function ReadyBeadsItem({
  theme,
  host,
  currentScreen,
  openPopover,
}: PluginSidebarItemProps) {
  const { data } = useReadyBeads(host.id, true);
  return (
    <SidebarRow
      icon="CircleDot"
      active={currentScreen?.screenId === BEAD_SCREEN_ID}
      onPress={() => openPopover(ReadyBeadsPopover)}
      trailing={
        data?.count ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{data.count}</Text>
        ) : null
      }
    />
  );
}

/** Ready and blocked counts on a sidebar workspace row, from the scan every row shares. */
export function ReadyBeadsRowBadge({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const counts = useReadyBeads(host.id, true).data?.byWorkspace[workspaceId];
  if (!counts) return null;
  return (
    <>
      {counts.ready > 0 ? (
        <WorkspaceRowBadge
          icon="CircleDot"
          label={String(counts.ready)}
          tone="info"
          accessibilityLabel={countText(counts.ready, "ready bead")}
        />
      ) : null}
      {counts.blocked > 0 ? (
        <WorkspaceRowBadge
          icon="Ban"
          label={String(counts.blocked)}
          tone="warning"
          accessibilityLabel={countText(counts.blocked, "blocked bead")}
        />
      ) : null}
    </>
  );
}

/** Popovers get a raw bounded canvas: the list scrolls and its notes stay pinned below it. */
function ReadyBeadsPopover({ theme, layout, host, openScreen }: PluginPopoverProps) {
  const styles = useMemo(() => createStyles(theme, layout.compact), [layout.compact, theme]);
  const { data, error } = useReadyBeads(host.id, "always");

  if (!data) {
    return (
      <View style={styles.state}>
        {error ? null : <ActivityIndicator color={theme.colors.accent} />}
        <Text style={styles.note}>
          {error ? `Could not load Beads. ${errorMessage(error)}` : "Loading ready beads…"}
        </Text>
      </View>
    );
  }

  const { empty, notices } = describeReadyBeads(data, error ? errorMessage(error) : null);
  const notes =
    data.count > READY_LIST_LIMIT
      ? [`Showing ${READY_LIST_LIMIT} of ${data.count} ready beads.`, ...notices]
      : notices;

  return (
    <View style={styles.canvas}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
        {empty ? <Text style={styles.note}>{empty}</Text> : null}
        {data.groups.map(({ workspace, beads }) => (
          <View key={workspace.id} style={styles.group}>
            <View style={styles.groupHeading}>
              <Text accessibilityRole="header" style={styles.workspace} numberOfLines={1}>
                {workspace.name}
              </Text>
              {workspace.projectDisplayName ? (
                <Text style={styles.project} numberOfLines={1}>
                  {workspace.projectDisplayName}
                </Text>
              ) : null}
            </View>
            {beads.map((bead) => (
              <Pressable
                key={bead.id}
                accessibilityRole="button"
                accessibilityLabel={`Open ${bead.id}: ${bead.title}. Priority P${bead.priority}.`}
                onPress={() =>
                  openScreen({
                    screenId: BEAD_SCREEN_ID,
                    params: { workspace: workspace.id, bead: bead.id },
                  })
                }
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <Text
                  style={[styles.priority, { color: priorityColor(bead.priority, theme.colors) }]}
                >
                  P{bead.priority}
                </Text>
                <Text style={styles.id}>{bead.id}</Text>
                <Text style={styles.title} numberOfLines={1}>
                  {bead.title}
                </Text>
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
      {notes.length > 0 ? (
        <View style={styles.footer}>
          {notes.map((note) => (
            <Text key={note} style={styles.note}>
              {note}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function createStyles(theme: PluginPopoverProps["theme"], compact: boolean) {
  return StyleSheet.create({
    canvas: { flex: 1, minHeight: 0 },
    scroll: { flex: 1 },
    list: { gap: 12, padding: 12 },
    state: { alignItems: "center", gap: 8, padding: 16 },
    footer: {
      gap: 4,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    group: { gap: 2 },
    groupHeading: {
      flexDirection: "row",
      alignItems: "baseline",
      gap: 6,
      paddingHorizontal: 6,
      paddingBottom: 2,
    },
    workspace: { flexShrink: 1, color: theme.colors.foreground, fontSize: 12, fontWeight: "700" },
    project: { flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: 11 },
    row: {
      minHeight: compact ? 44 : 32,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 6,
      borderRadius: 6,
    },
    pressed: { backgroundColor: theme.colors.surface2 },
    priority: { fontSize: 11, fontWeight: "800" },
    id: { color: theme.colors.foregroundMuted, fontSize: 11, fontFamily: ID_FONT_FAMILY },
    title: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 13 },
    note: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
  });
}
