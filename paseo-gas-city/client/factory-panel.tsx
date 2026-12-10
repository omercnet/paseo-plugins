import {
  type PluginWorkspacePanelProps,
  useSettings,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useCallback, useEffect, useMemo } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  type GasCityDiagnostic,
  type GasCitySettings,
  gasCitySettings,
  type WorkspaceRigMapping,
} from "../shared";
import { CityOperations } from "./city-operations";
import { dismissSlingIntent, useSlingIntent } from "./dispatch-intent";
import { useAttentionQuery, useWorkspaceMapping } from "./rig-queries";
import {
  CITY_SCREEN_ID,
  cityScreenParams,
  FACTORY_PANEL_ID,
  type FactoryPanelParams,
  factoryTabTitle,
  ITEM_PANEL_ID,
  type ItemPanelParams,
  type PinnedRig,
  pinnedRig,
} from "./view-model";

type FactoryPanelProps = PluginWorkspacePanelProps<FactoryPanelParams>;
type ReadyProps = FactoryPanelProps & { settings: GasCitySettings };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "An unexpected error occurred.";
}

export function FactoryPanel(props: FactoryPanelProps) {
  const settings = useSettings(gasCitySettings);
  if (settings.status === "loading") {
    return (
      <FactoryState
        {...props}
        title="Loading Factory"
        body="Reading persisted Gas City settings."
        loading
      />
    );
  }
  if (settings.status !== "ready") {
    return (
      <FactoryState
        {...props}
        title="Factory settings unavailable"
        body={settings.error}
        onRetry={() => void settings.reload()}
      />
    );
  }
  const pinned = pinnedRig(props.params);
  const key = `${props.workspaceId}:${settings.revision}`;
  if (pinned) {
    return (
      <RigFactory
        key={key}
        {...props}
        settings={settings.values}
        rig={pinned}
        pinned
        sourceLabel="pinned tab"
        diagnostics={[]}
        fetching={false}
      />
    );
  }
  return <MappedFactory key={key} {...props} settings={settings.values} />;
}

function MappedFactory(props: ReadyProps) {
  const { theme, layout, host, workspaceId, settings } = props;
  const mapping = useWorkspaceMapping(host.id, settings, workspaceId);
  const retryMapping = () => void mapping.refetch();

  if (mapping.isPending && !mapping.data) {
    return (
      <FactoryState
        theme={theme}
        title="Mapping workspace"
        body="Resolving this workspace to a Gas City rig."
        loading
      />
    );
  }
  if (mapping.error && !mapping.data) {
    return (
      <FactoryState
        theme={theme}
        title="Could not map workspace"
        body={errorMessage(mapping.error)}
        onRetry={retryMapping}
      />
    );
  }
  if (!mapping.data) {
    return (
      <FactoryState
        theme={theme}
        title="No workspace mapping"
        body="The supervisor returned no usable mapping result."
        onRetry={retryMapping}
      />
    );
  }

  const resolved = mapping.data;
  if (resolved.state !== "mapped" || !resolved.cityName || !resolved.rigName) {
    return (
      <MappingState
        theme={theme}
        layout={layout}
        workspaceId={workspaceId}
        mapping={resolved}
        onRetry={retryMapping}
      />
    );
  }
  return (
    <RigFactory
      {...props}
      rig={{ cityName: resolved.cityName, rigName: resolved.rigName }}
      pinned={false}
      sourceLabel={resolved.source === "explicit" ? "explicit mapping" : "path mapping"}
      diagnostics={resolved.diagnostics}
      fetching={mapping.isFetching}
    />
  );
}

function RigFactory({
  theme,
  layout,
  host,
  workspaceId,
  settings,
  tab,
  openScreen,
  rig,
  pinned,
  sourceLabel,
  diagnostics,
  fetching,
}: ReadyProps & {
  rig: PinnedRig;
  pinned: boolean;
  sourceLabel: string;
  diagnostics: readonly GasCityDiagnostic[];
  fetching: boolean;
}) {
  const styles = useMemo(() => createStyles(theme, layout.compact), [layout.compact, theme]);
  const workspace = useWorkspace(workspaceId, ({ name, title }) => ({ name, title }));
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const attention = useAttentionQuery({ hostId: host.id, settings, ...rig });
  const slingIntent = useSlingIntent(workspaceId);
  const dismissIntent = useCallback(
    (id: number) => dismissSlingIntent(workspaceId, id),
    [workspaceId],
  );
  const openItem = useCallback(
    (params: ItemPanelParams) => {
      workspaceLayout.open({ panelId: ITEM_PANEL_ID, params }, { placement: { type: "beside" } });
    },
    [workspaceLayout],
  );
  const { setTitle } = tab;
  const title = factoryTabTitle(pinned ? rig.rigName : null, attention.data?.items.length ?? 0);
  useEffect(() => setTitle(title), [setTitle, title]);
  useEffect(() => () => setTitle(null), [setTitle]);

  return (
    <View style={styles.screen}>
      <View style={styles.mappingBar}>
        <View style={styles.mappingIcon}>
          <Icon name="Factory" size={15} color={theme.colors.accent} />
        </View>
        <View style={styles.mappingText}>
          <Text style={styles.mappingTitle} numberOfLines={1}>
            {workspace?.title?.trim() || workspace?.name || "Workspace Factory"}
          </Text>
          <Text style={styles.mappingMeta} numberOfLines={1}>
            {rig.cityName} / {rig.rigName} · {sourceLabel}
          </Text>
        </View>
        {fetching ? <ActivityIndicator size="small" color={theme.colors.accent} /> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open ${rig.cityName} city screen`}
          onPress={() =>
            openScreen({ screenId: CITY_SCREEN_ID, params: cityScreenParams(rig.cityName) })
          }
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Icon name="Building2" size={15} color={theme.colors.foreground} />
        </Pressable>
      </View>
      {diagnostics.length > 0 ? (
        <View accessibilityRole="alert" style={styles.diagnostics}>
          <Icon name="TriangleAlert" size={14} color={theme.colors.statusWarning} />
          <Text style={styles.diagnosticText} numberOfLines={2}>
            {diagnostics.map((diagnostic) => diagnostic.message).join(" · ")}
          </Text>
        </View>
      ) : null}
      <View style={styles.body}>
        <CityOperations
          key={`${settings.endpointUrl}:${rig.cityName}:${rig.rigName}`}
          theme={theme}
          layout={layout}
          host={host}
          cityName={rig.cityName}
          rigName={rig.rigName}
          settings={settings}
          slingIntent={pinned ? null : slingIntent}
          onDismissSlingIntent={dismissIntent}
          onOpenItem={openItem}
        />
      </View>
    </View>
  );
}

function MappingState({
  theme,
  layout,
  workspaceId,
  mapping,
  onRetry,
}: Pick<FactoryPanelProps, "theme" | "layout" | "workspaceId"> & {
  mapping: WorkspaceRigMapping;
  onRetry: () => void;
}) {
  const styles = useMemo(() => createStyles(theme, layout.compact), [layout.compact, theme]);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const title =
    mapping.state === "ambiguous"
      ? "Choose an explicit mapping"
      : mapping.state === "unavailable"
        ? "Supervisor mapping unavailable"
        : "Workspace is not mapped";
  const body =
    mapping.diagnostics.map((diagnostic) => diagnostic.message).join(" ") ||
    (mapping.state === "ambiguous"
      ? "Multiple Gas City rigs contain this workspace. Open one in its own tab, or add an explicit override in Gas City settings."
      : "No Gas City rig contains this workspace path. Add an explicit override in Gas City settings.");
  return (
    <View style={styles.mappingStateScreen}>
      <FactoryState theme={theme} title={title} body={body} onRetry={onRetry} />
      {mapping.candidates.length > 0 ? (
        <ScrollView style={styles.candidates} contentContainerStyle={styles.candidatesContent}>
          <Text accessibilityRole="header" style={styles.candidatesTitle}>
            Mapping candidates
          </Text>
          {mapping.candidates.map((candidate) => (
            <Pressable
              key={`${candidate.cityName}:${candidate.rigPath}`}
              accessibilityRole="button"
              accessibilityLabel={`Open ${candidate.cityName} / ${candidate.rigName} in its own Factory tab`}
              onPress={() =>
                workspaceLayout.open({
                  panelId: FACTORY_PANEL_ID,
                  params: { cityName: candidate.cityName, rigName: candidate.rigName },
                })
              }
              style={({ pressed }) => [styles.candidateRow, pressed && styles.pressed]}
            >
              <Icon name="GitBranch" size={14} color={theme.colors.foregroundMuted} />
              <View style={styles.mappingText}>
                <Text style={styles.mappingTitle}>
                  {candidate.cityName} / {candidate.rigName}
                </Text>
                <Text style={styles.mappingMeta} numberOfLines={1}>
                  {candidate.rigPath}
                </Text>
              </View>
              <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function FactoryState({
  theme,
  title,
  body,
  loading,
  onRetry,
}: Pick<FactoryPanelProps, "theme"> & {
  title: string;
  body: string;
  loading?: boolean;
  onRetry?: () => void;
}) {
  const styles = useMemo(() => createStyles(theme, true), [theme]);
  return (
    <View style={styles.stateCard}>
      {loading ? (
        <ActivityIndicator color={theme.colors.accent} />
      ) : (
        <Icon name="Factory" size={28} color={theme.colors.foregroundMuted} />
      )}
      <Text accessibilityRole="header" style={styles.stateTitle}>
        {title}
      </Text>
      <Text style={styles.stateBody}>{body}</Text>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry Gas City workspace mapping"
          onPress={onRetry}
          style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
        >
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createStyles(theme: FactoryPanelProps["theme"], compact: boolean) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.colors.surface0 },
    body: { flex: 1 },
    mappingBar: {
      minHeight: 54,
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      paddingHorizontal: compact ? 12 : 18,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    mappingIcon: {
      width: 30,
      height: 30,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 6,
      backgroundColor: theme.colors.surface0,
    },
    mappingText: { flex: 1, minWidth: 0, gap: 2 },
    mappingTitle: { color: theme.colors.foreground, fontSize: 12, fontWeight: "700" },
    mappingMeta: { color: theme.colors.foregroundMuted, fontSize: 10 },
    iconButton: {
      width: 32,
      height: 32,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 999,
    },
    diagnostics: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingHorizontal: compact ? 12 : 18,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    diagnosticText: { flex: 1, color: theme.colors.statusWarning, fontSize: 10 },
    mappingStateScreen: { flex: 1, backgroundColor: theme.colors.surface0 },
    stateCard: {
      alignItems: "center",
      justifyContent: "center",
      gap: 9,
      padding: 24,
      backgroundColor: theme.colors.surface0,
    },
    stateTitle: {
      color: theme.colors.foreground,
      fontSize: 17,
      fontWeight: "800",
      textAlign: "center",
    },
    stateBody: {
      maxWidth: 480,
      color: theme.colors.foregroundMuted,
      fontSize: 12,
      lineHeight: 18,
      textAlign: "center",
    },
    retryButton: {
      minHeight: 36,
      justifyContent: "center",
      paddingHorizontal: 13,
      borderRadius: 6,
      backgroundColor: theme.colors.accent,
    },
    retryText: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" },
    candidates: {
      flex: 1,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    candidatesContent: { gap: 7, padding: compact ? 12 : 18 },
    candidatesTitle: {
      color: theme.colors.foreground,
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 0.9,
      textTransform: "uppercase",
      marginBottom: 4,
    },
    candidateRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingVertical: 12,
      paddingHorizontal: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
    },
    pressed: { opacity: 0.72 },
  });
}
