import {
  type PluginWorkspacePanelProps,
  useSettings,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon, Loading, ProviderIcon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { type ReactNode, useEffect, useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { gasCitySettings } from "../shared";
import { type RigScope, useConvoysQuery, useSessionsQuery, useWorkQuery } from "./rig-queries";
import { convoyProgress, ITEM_PANEL_ID, type ItemPanelParams } from "./view-model";

type ItemPanelProps = PluginWorkspacePanelProps<ItemPanelParams>;
type Theme = ItemPanelProps["theme"];

interface DetailRow {
  label: string;
  value: string;
  onPress?: () => void;
}

interface DetailProps {
  theme: Theme;
  tab: ItemPanelProps["tab"];
  workspaceId: string;
  scope: RigScope;
  itemId: string;
}

interface ListQuery {
  isPending: boolean;
  error: unknown;
}

function yesNo(value: boolean | null): string {
  if (value === null) return "unknown";
  return value ? "yes" : "no";
}

export function ItemPanel({ theme, host, workspaceId, params, tab }: ItemPanelProps) {
  const settings = useSettings(gasCitySettings);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <DetailView
        theme={theme}
        tab={tab}
        title={null}
        icon={null}
        rows={[]}
        note={settings.error}
      />
    );
  }
  const scope = {
    hostId: host.id,
    settings: settings.values,
    cityName: params.cityName,
    rigName: params.rigName ?? null,
  };
  const detail = { theme, tab, workspaceId, scope, itemId: params.itemId };
  if (params.kind === "session") return <SessionDetail {...detail} />;
  if (params.kind === "work") return <WorkDetail {...detail} />;
  return <ConvoyDetail {...detail} />;
}

function MissingItem({
  theme,
  tab,
  query,
}: Pick<DetailProps, "theme" | "tab"> & { query: ListQuery }) {
  if (query.isPending) return <Loading />;
  const note =
    query.error instanceof Error
      ? query.error.message
      : "Gas City no longer reports this item in the current list.";
  return <DetailView theme={theme} tab={tab} title={null} icon={null} rows={[]} note={note} />;
}

function SessionDetail({ theme, tab, workspaceId, scope, itemId }: DetailProps) {
  const query = useSessionsQuery(scope);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const session = query.data?.items.find((item) => item.id === itemId);
  if (!session) {
    return <MissingItem theme={theme} tab={tab} query={query} />;
  }
  const { activeBeadId } = session;
  const rows: DetailRow[] = [
    { label: "State", value: session.state },
    { label: "Activity", value: session.activity ?? "idle" },
    { label: "Provider", value: [session.provider, session.model].filter(Boolean).join(" / ") },
    { label: "Session", value: session.sessionName },
    { label: "Template", value: session.template },
    { label: "Rig", value: session.rigName ?? "city" },
    { label: "Running", value: yesNo(session.running) },
    { label: "Attached", value: yesNo(session.attached) },
    { label: "Submissions", value: session.submissionKinds.join(", ") || "none" },
    { label: "Created", value: session.createdAt },
    { label: "Last active", value: session.lastActiveAt ?? "never" },
    { label: "ID", value: session.id },
  ];
  if (activeBeadId) {
    rows.splice(2, 0, {
      label: "Active bead",
      value: activeBeadId,
      onPress: () =>
        workspaceLayout.open({
          panelId: ITEM_PANEL_ID,
          params: {
            kind: "work",
            itemId: activeBeadId,
            cityName: scope.cityName,
            rigName: scope.rigName ?? undefined,
          },
        }),
    });
  }
  return (
    <DetailView
      theme={theme}
      tab={tab}
      title={session.title}
      icon={<ProviderIcon provider={session.provider} size={18} color={theme.colors.foreground} />}
      rows={rows}
      note={null}
    />
  );
}

function WorkDetail({ theme, tab, scope, itemId }: DetailProps) {
  const query = useWorkQuery(scope);
  const work = query.data?.items.find((item) => item.id === itemId);
  if (!work) {
    return <MissingItem theme={theme} tab={tab} query={query} />;
  }
  const rows: DetailRow[] = [
    { label: "Status", value: work.status },
    { label: "Type", value: work.type },
    { label: "Priority", value: work.priority === null ? "none" : `P${work.priority}` },
    { label: "Assignee", value: work.assignee ?? "unassigned" },
    { label: "Blocked", value: yesNo(work.blocked) },
    { label: "Rig", value: work.rigName ?? "city" },
    { label: "Created", value: work.createdAt },
    { label: "Updated", value: work.updatedAt ?? "never" },
    { label: "ID", value: work.id },
  ];
  return (
    <DetailView
      theme={theme}
      tab={tab}
      title={work.title}
      icon={<Icon name="CircleDot" size={18} color={theme.colors.foreground} />}
      rows={rows}
      note={null}
    />
  );
}

function ConvoyDetail({ theme, tab, scope, itemId }: DetailProps) {
  const query = useConvoysQuery(scope);
  const convoy = query.data?.items.find((item) => item.id === itemId);
  if (!convoy) {
    return <MissingItem theme={theme} tab={tab} query={query} />;
  }
  const rows: DetailRow[] = [
    { label: "Status", value: convoy.status },
    { label: "Progress", value: convoyProgress(convoy) },
    { label: "Priority", value: convoy.priority === null ? "none" : `P${convoy.priority}` },
    { label: "Assignee", value: convoy.assignee ?? "unassigned" },
    { label: "Blocked", value: yesNo(convoy.blocked) },
    { label: "Rig", value: convoy.rigName ?? "city" },
    { label: "Created", value: convoy.createdAt },
    { label: "Updated", value: convoy.updatedAt ?? "never" },
    { label: "ID", value: convoy.id },
  ];
  return (
    <DetailView
      theme={theme}
      tab={tab}
      title={convoy.title}
      icon={<Icon name="Workflow" size={18} color={theme.colors.foreground} />}
      rows={rows}
      note={null}
    />
  );
}

function DetailView({
  theme,
  tab,
  title,
  icon,
  rows,
  note,
}: {
  theme: Theme;
  tab: ItemPanelProps["tab"];
  title: string | null;
  icon: ReactNode;
  rows: readonly DetailRow[];
  note: string | null;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { setTitle } = tab;
  useEffect(() => setTitle(title), [setTitle, title]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {title ? (
        <View style={styles.header}>
          {icon}
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
        </View>
      ) : null}
      {note ? <Text style={styles.note}>{note}</Text> : null}
      {rows.length > 0 ? (
        <View style={styles.card}>
          {rows.map((row, index) => (
            <Pressable
              key={row.label}
              accessibilityRole={row.onPress ? "button" : undefined}
              disabled={!row.onPress}
              onPress={row.onPress}
              style={({ pressed }) => [
                styles.row,
                index > 0 && styles.rowBorder,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.label}>{row.label}</Text>
              <Text style={[styles.value, row.onPress && styles.link]} selectable>
                {row.value}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.colors.surface0 },
    content: { gap: 14, padding: 18 },
    header: { flexDirection: "row", alignItems: "center", gap: 10 },
    title: { flex: 1, color: theme.colors.foreground, fontSize: 15, fontWeight: "500" },
    note: { color: theme.colors.foregroundMuted, fontSize: 12 },
    card: {
      borderRadius: 8,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
    },
    row: { flexDirection: "row", gap: 12, paddingHorizontal: 12, paddingVertical: 10 },
    rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border },
    label: { width: 96, color: theme.colors.foregroundMuted, fontSize: 12 },
    value: { flex: 1, color: theme.colors.foreground, fontSize: 12 },
    link: { color: theme.colors.accent },
    pressed: { opacity: 0.72 },
  });
}
