import {
  type PluginWorkspacePanelProps,
  usePaseo,
  useTabState,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import {
  AgentChat,
  FlatList,
  Icon,
  Modal,
  ProviderIcon,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { type ListRenderItemInfo, Pressable, StyleSheet, Text, View } from "react-native";
import {
  type AgentEntry,
  agentAgeTimestamp,
  agentTitle,
  buildCrewForest,
  CREW_STATE_LABELS,
  CREW_STATES,
  type CrewNode,
  type CrewState,
  collapseCrewNodes,
  crewCounts,
  crewState,
  type DeliveryChoice,
  finishedSubagents,
  focusCrewNodes,
  formatAge,
  isWorking,
  listenToCrewDirectory,
  loadCrewData,
  MAX_PAGES,
  PAGE_LIMIT,
  parentAgentId,
  sendOptions,
} from "./crew";
import { type CrewPanelParams, DEFAULT_PANEL_STATE, panelStateSchema } from "./panel-state";

const REFRESH_DEBOUNCE_MS = 500;
const BACKSTOP_REFRESH_MS = 30_000;
const CLOCK_INTERVAL_MS = 15_000;
const QUERY_PERSIST_DELAY_MS = 300;
/** Panel width from which the chat sits beside the tree instead of under it. */
const SIDE_BY_SIDE_WIDTH = 720;

const DELIVERY_OPTIONS: ReadonlyArray<readonly [DeliveryChoice, string]> = [
  ["steer", "Steer"],
  ["queue", "Queue"],
  ["interrupt", "Interrupt"],
];

type CrewAction =
  | { kind: "send"; agentId: string; text: string; running: boolean; choice: DeliveryChoice }
  | { kind: "detach"; agentId: string }
  | { kind: "archive"; agentId: string }
  | { kind: "archive-finished"; agentIds: string[] };

type PermissionRequest = AgentEntry["agent"]["pendingPermissions"][number];

type PermissionActionInput = {
  agentId: string;
  request: PermissionRequest;
  behavior: "allow" | "deny";
};

type PermissionDialogState = { node: CrewNode; request: PermissionRequest } | null;
type DialogState =
  | { kind: "message" | "detach" | "archive"; node: CrewNode }
  | { kind: "archive-finished"; nodes: CrewNode[] }
  | null;

/** Host-wide crew directory, refreshed by agent and workspace subscriptions plus a slow backstop. */
export function useCrewDirectory(hostId: string) {
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["agent-crew", "directory", hostId], [hostId]);
  const directory = useQuery({
    queryKey,
    queryFn: () => loadCrewData(paseo),
    refetchInterval: BACKSTOP_REFRESH_MS,
  });

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const invalidate = () => {
      if (debounce) return;
      debounce = setTimeout(() => {
        debounce = undefined;
        void queryClient.invalidateQueries({ queryKey });
      }, REFRESH_DEBOUNCE_MS);
    };
    const unsubscribeDirectory = listenToCrewDirectory(paseo, invalidate);
    return () => {
      clearTimeout(debounce);
      unsubscribeDirectory();
    };
  }, [paseo, queryClient, queryKey]);

  return directory;
}

function ActionButton({
  accessibilityLabel,
  color,
  disabled,
  icon,
  onPress,
}: {
  accessibilityLabel: string;
  color: string;
  disabled?: boolean;
  icon: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Icon name={icon} size={15} color={color} />
    </Pressable>
  );
}

function stateColor(
  state: CrewState,
  colors: PluginWorkspacePanelProps["theme"]["colors"],
): string {
  if (state === "failed") return colors.statusDanger;
  if (state === "needs-input") return colors.statusWarning;
  if (state === "ready") return colors.statusSuccess;
  if (state === "working") return colors.accent;
  return colors.foregroundMuted;
}

function permissionRequestText(request: PermissionRequest): string {
  return request.title ?? request.name;
}

function permissionRequestDetails(request: PermissionRequest): string {
  return [
    `Kind: ${request.kind}`,
    request.description ? `Description: ${request.description}` : null,
    request.input ? `Input: ${JSON.stringify(request.input, null, 2)}` : null,
    request.detail ? `Detail: ${JSON.stringify(request.detail, null, 2)}` : null,
    request.actions?.length
      ? `Actions: ${request.actions.map((action) => action.label).join(" · ")}`
      : null,
    request.suggestions?.length
      ? `Suggestions: ${JSON.stringify(request.suggestions, null, 2)}`
      : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n\n");
}

function permissionErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Permission decision failed";
  const lower = message.toLowerCase();
  if (
    lower.includes("already resolved") ||
    lower.includes("not pending") ||
    lower.includes("no longer pending") ||
    lower.includes("request not found")
  ) {
    return "Permission request was already resolved.";
  }
  if (lower.includes("network") || lower.includes("transport") || lower.includes("ipc")) {
    return "Could not reach the daemon to respond to the permission request.";
  }
  return message;
}

export function AgentCrew({
  theme,
  layout,
  host,
  workspaceId,
  navigation,
  tab,
  params,
  onOpenSettings,
}: PluginWorkspacePanelProps<CrewPanelParams> & { onOpenSettings(): void }) {
  const paseo = usePaseo();
  const toast = useToast();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const workspaceTitle = useWorkspace(workspaceId, ({ name, title }) => title?.trim() || name);
  const { data, error, isPending, isFetching, refetch } = useCrewDirectory(host.id);
  const { rootAgentId } = params;

  const [panelState, setPanelState] = useTabState(tab, panelStateSchema, DEFAULT_PANEL_STATE);
  const { state: selectedState } = panelState;
  const collapsedAgentIds = useMemo(
    () => new Set(panelState.collapsedAgentIds),
    [panelState.collapsedAgentIds],
  );
  const setSelectedState = (state: CrewState | null) => setPanelState({ ...panelState, state });
  const selectAgent = (agentId: string | null) =>
    setPanelState({
      ...panelState,
      selectedAgentId: agentId === panelState.selectedAgentId ? null : agentId,
    });
  // The input edits a local draft; only the settled text is written to the persisted tab state.
  const [query, setQuery] = useState(panelState.query);
  useEffect(() => {
    if (query === panelState.query) return;
    const timer = setTimeout(() => setPanelState({ ...panelState, query }), QUERY_PERSIST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query, panelState, setPanelState]);
  const [now, setNow] = useState(() => Date.now());
  const [width, setWidth] = useState(0);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [permissionDialog, setPermissionDialog] = useState<PermissionDialogState>(null);
  const [message, setMessage] = useState("");
  const [delivery, setDelivery] = useState<DeliveryChoice>("steer");

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(clock);
  }, []);

  const allNodes = useMemo(() => {
    const forest = buildCrewForest(data?.entries ?? [], workspaceId, {
      state: null,
      query: "",
      workspaceNames: data?.workspaceNames,
    });
    return rootAgentId ? focusCrewNodes(forest, rootAgentId) : forest;
  }, [data, rootAgentId, workspaceId]);
  const nodes = useMemo(() => {
    const forest = buildCrewForest(data?.entries ?? [], workspaceId, {
      state: selectedState,
      query,
      workspaceNames: data?.workspaceNames,
    });
    return rootAgentId ? focusCrewNodes(forest, rootAgentId) : forest;
  }, [data, query, rootAgentId, selectedState, workspaceId]);
  const visibleNodes = useMemo(
    () => collapseCrewNodes(nodes, collapsedAgentIds),
    [collapsedAgentIds, nodes],
  );
  const counts = useMemo(() => crewCounts(allNodes), [allNodes]);
  const memberNodes = useMemo(() => allNodes.filter(({ member }) => member), [allNodes]);
  const finishedNodes = useMemo(() => finishedSubagents(allNodes), [allNodes]);
  const crewCount = useMemo(
    () =>
      allNodes.filter(({ depth, descendantCount }) => depth === 0 && descendantCount > 0).length,
    [allNodes],
  );
  const externalCount = useMemo(
    () =>
      memberNodes.filter(
        ({ entry }) => entry.agent.workspaceId && entry.agent.workspaceId !== workspaceId,
      ).length,
    [memberNodes, workspaceId],
  );
  const selectedNode = allNodes.find(({ entry }) => entry.agent.id === panelState.selectedAgentId);
  const focusTitle = rootAgentId
    ? `Crew: ${allNodes[0] ? agentTitle(allNodes[0].entry) : "agent"}`
    : null;

  const attention = counts["needs-input"] + counts.failed;
  const { setTitle } = tab;
  useEffect(() => {
    setTitle(
      attention > 0
        ? `${focusTitle ?? "Agent Crew"} (${attention} ${attention === 1 ? "needs" : "need"} you)`
        : focusTitle,
    );
  }, [attention, focusTitle, setTitle]);

  const action = useMutation({
    mutationFn: async (input: CrewAction) => {
      if (input.kind === "archive-finished") {
        const results = await Promise.allSettled(
          input.agentIds.map((agentId) => paseo.agents.ref(agentId).archive()),
        );
        const failed = results.filter(({ status }) => status === "rejected").length;
        if (failed > 0) {
          throw new Error(`${failed} of ${input.agentIds.length} subagents could not be archived`);
        }
        return;
      }
      const handle = paseo.agents.ref(input.agentId);
      if (input.kind === "send") {
        await handle.send(input.text, sendOptions(input.running, input.choice));
      } else if (input.kind === "detach") {
        await handle.detach();
      } else {
        await handle.archive();
      }
    },
    onSuccess: (_result, input) => {
      if (input.kind === "send") {
        const sent = !input.running
          ? "Nudge sent"
          : input.choice === "interrupt"
            ? "Agent redirected"
            : input.choice === "queue"
              ? "Message queued"
              : "Message sent";
        toast.show(sent, { variant: "success" });
      } else if (input.kind === "detach") {
        toast.show("Subagent detached", { variant: "success" });
      } else if (input.kind === "archive-finished") {
        toast.show(`Archived ${input.agentIds.length} finished subagents`, { variant: "success" });
      } else {
        toast.show("Subagent archived", { variant: "success" });
      }
      setDialog(null);
      setMessage("");
    },
    onError: (mutationError) => {
      toast.error(mutationError instanceof Error ? mutationError.message : "Agent action failed");
    },
    onSettled: async () => {
      await refetch();
    },
  });

  const permissionAction = useMutation({
    mutationFn: async (input: PermissionActionInput) => {
      await paseo.agents.ref(input.agentId).respondToPermission({
        requestId: input.request.id,
        response:
          input.behavior === "allow"
            ? { behavior: "allow" }
            : { behavior: "deny", message: "Denied from Agent Crew" },
      });
    },
    onSuccess: (_result, input) => {
      toast.show(input.behavior === "allow" ? "Permission allowed" : "Permission denied", {
        variant: "success",
      });
      setPermissionDialog(null);
    },
    onError: (mutationError) => {
      const message = permissionErrorMessage(mutationError);
      toast.error(message);
      if (message === "Permission request was already resolved.") {
        setPermissionDialog(null);
      }
    },
    onSettled: async () => {
      await refetch();
    },
  });

  const panelStyles = useMemo(
    () =>
      StyleSheet.create({
        screen: {
          flex: 1,
          backgroundColor: theme.colors.surface0,
        },
        header: {
          paddingHorizontal: layout.compact ? 14 : 20,
          paddingTop: layout.compact ? 14 : 18,
          paddingBottom: 12,
          gap: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.colors.border,
        },
        titleRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        },
        titleBlock: { flex: 1, minWidth: 0 },
        eyebrow: {
          color: theme.colors.foregroundMuted,
          fontSize: 11,
          fontWeight: "600",
          letterSpacing: 0.8,
          textTransform: "uppercase",
        },
        title: {
          color: theme.colors.foreground,
          fontSize: layout.compact ? 19 : 22,
          fontWeight: "700",
        },
        summary: {
          color: theme.colors.foregroundMuted,
          fontSize: 12,
        },
        toolbar: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        },
        search: {
          flex: 1,
          minWidth: 120,
          height: 36,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface1,
          fontSize: 13,
        },
        refreshButton: {
          minHeight: 36,
          paddingHorizontal: 10,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          borderRadius: 8,
          flexDirection: "row",
          gap: 4,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.surface1,
        },
        chipRail: { gap: 6 },
        chip: {
          minHeight: 30,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 9,
          borderRadius: 15,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        chipSelected: {
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface2,
        },
        chipText: { color: theme.colors.foregroundMuted, fontSize: 12 },
        chipTextSelected: { color: theme.colors.foreground, fontWeight: "600" },
        dot: { width: 7, height: 7, borderRadius: 4 },
        row: {
          minHeight: layout.compact ? 78 : 68,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingVertical: 10,
          paddingRight: layout.compact ? 10 : 16,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.colors.border,
        },
        contextRow: { opacity: 0.58 },
        treeRail: {
          alignSelf: "stretch",
          width: 10,
          borderLeftWidth: 2,
          borderLeftColor: theme.colors.border,
        },
        rowBody: { flex: 1, minWidth: 0, gap: 3 },
        rowTitleLine: { flexDirection: "row", alignItems: "center", gap: 7 },
        rowTitle: {
          flexShrink: 1,
          color: theme.colors.foreground,
          fontSize: 14,
          fontWeight: "600",
        },
        rootRow: { backgroundColor: theme.colors.surface1 },
        childCount: { flexShrink: 0, color: theme.colors.foregroundMuted, fontSize: 11 },
        collapseSpacer: { width: 30, height: 30 },
        metadata: { color: theme.colors.foregroundMuted, fontSize: 11 },
        lastError: { color: theme.colors.statusDanger, fontSize: 11 },
        permissionCount: { color: theme.colors.statusWarning, fontSize: 11, fontWeight: "600" },
        statusColumn: { alignItems: "flex-end", gap: 5 },
        status: { fontSize: 11, fontWeight: "600" },
        age: { color: theme.colors.foregroundMuted, fontSize: 10 },
        rowActions: { flexDirection: "row", alignItems: "center", gap: 2 },
        empty: { padding: 24, gap: 6, alignItems: "center" },
        emptyTitle: { color: theme.colors.foreground, fontSize: 16, fontWeight: "600" },
        emptyBody: { color: theme.colors.foregroundMuted, fontSize: 13, textAlign: "center" },
        error: {
          margin: 12,
          padding: 10,
          color: theme.colors.statusDanger,
          backgroundColor: theme.colors.surface1,
          borderRadius: 8,
        },
        contextBadge: {
          color: theme.colors.foregroundMuted,
          fontSize: 10,
          fontWeight: "600",
          textTransform: "uppercase",
        },
        truncated: { paddingHorizontal: 16, paddingVertical: 8, color: theme.colors.statusWarning },
        modalBody: { gap: 14, padding: 18 },
        modalCopy: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
        messageInput: {
          minHeight: 112,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          borderRadius: 8,
          padding: 10,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface1,
          textAlignVertical: "top",
        },
        deliveryRow: { flexDirection: "row", gap: 8 },
        deliveryOption: {
          flex: 1,
          minHeight: 36,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 8,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        deliveryOptionActive: { backgroundColor: theme.colors.accent },
        modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
        secondaryButton: {
          minHeight: 36,
          justifyContent: "center",
          paddingHorizontal: 12,
          borderRadius: 8,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        primaryButton: {
          minHeight: 36,
          justifyContent: "center",
          paddingHorizontal: 12,
          borderRadius: 8,
          backgroundColor: theme.colors.accent,
        },
        dangerButton: { backgroundColor: theme.colors.statusDanger },
        buttonText: { color: theme.colors.foreground, fontWeight: "600", fontSize: 13 },
        primaryButtonText: {
          color: theme.colors.accentForeground,
          fontWeight: "600",
          fontSize: 13,
        },
        permissionBody: { gap: 12 },
        permissionSection: { gap: 4 },
        permissionLabel: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
        permissionValue: { color: theme.colors.foreground, fontSize: 13, lineHeight: 18 },
        permissionJson: {
          color: theme.colors.foreground,
          fontSize: 12,
          lineHeight: 17,
          fontFamily: "monospace",
          backgroundColor: theme.colors.surface1,
          borderRadius: 8,
          padding: 10,
        },
        permissionActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
        permissionButton: {
          minHeight: 36,
          justifyContent: "center",
          paddingHorizontal: 12,
          borderRadius: 8,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
        permissionPrimary: { backgroundColor: theme.colors.accent },
        permissionDeny: { backgroundColor: theme.colors.statusDanger },
        permissionButtonText: { color: theme.colors.foreground, fontWeight: "600", fontSize: 13 },
        permissionDenyText: { color: theme.colors.surface0, fontWeight: "600", fontSize: 13 },
        permissionPrimaryText: {
          color: theme.colors.accentForeground,
          fontWeight: "600",
          fontSize: 13,
        },
        body: { flex: 1, minHeight: 0 },
        bodyWide: { flexDirection: "row" },
        list: { flex: 1 },
        selectedRow: { backgroundColor: theme.colors.surface2 },
        providerLine: { flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 },
        focusBar: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: 8,
          backgroundColor: theme.colors.surface1,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.colors.border,
        },
        focusText: { flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 },
        linkText: { color: theme.colors.accent, fontSize: 12, fontWeight: "600" },
        preview: {
          flex: 1.5,
          minHeight: 0,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: theme.colors.border,
        },
        previewWide: {
          borderTopWidth: 0,
          borderStartWidth: StyleSheet.hairlineWidth,
          borderStartColor: theme.colors.border,
        },
        previewHeader: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingStart: 14,
          paddingEnd: 6,
          paddingVertical: 6,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.colors.border,
        },
        previewTitle: {
          flex: 1,
          color: theme.colors.foreground,
          fontSize: 14,
          fontWeight: "600",
        },
        previewPermission: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          padding: 10,
          backgroundColor: theme.colors.surface1,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.colors.border,
        },
        previewPermissionText: {
          flex: 1,
          minWidth: 120,
          color: theme.colors.statusWarning,
          fontSize: 12,
          fontWeight: "600",
        },
        chat: { flex: 1, minHeight: 0 },
      }),
    [layout.compact, theme],
  );
  function openDialog(kind: "message" | "detach" | "archive", node: CrewNode) {
    setMessage("");
    setDelivery("steer");
    setDialog({ kind, node });
  }

  function submitDialog() {
    if (!dialog || action.isPending) return;
    if (dialog.kind === "archive-finished") {
      action.mutate({
        kind: "archive-finished",
        // Only agents that are still finished: one may have resumed since the dialog opened.
        agentIds: dialog.nodes
          .map(({ entry }) => entry.agent.id)
          .filter((id) => finishedNodes.some(({ entry }) => entry.agent.id === id)),
      });
      return;
    }
    const agent = dialog.node.entry.agent;
    if (dialog.kind === "message") {
      const text = message.trim();
      if (!text) return;
      action.mutate({
        kind: "send",
        agentId: agent.id,
        text,
        running: isWorking(agent),
        choice: delivery,
      });
      return;
    }
    action.mutate({ kind: dialog.kind, agentId: agent.id });
  }

  function showWholeWorkspace() {
    try {
      workspaceLayout.open({ panelId: "crew" }, { placement: { type: "explorer" } });
    } catch (openError) {
      toast.error(openError instanceof Error ? openError.message : "Could not open Agent Crew");
    }
  }

  function toggleCollapsed(agentId: string) {
    const next = new Set(collapsedAgentIds);
    if (next.has(agentId)) next.delete(agentId);
    else next.add(agentId);
    setPanelState({ ...panelState, collapsedAgentIds: [...next] });
  }

  function openPermissionDialog(node: CrewNode, request: PermissionRequest) {
    setPermissionDialog({ node, request });
  }

  function submitPermissionAction(behavior: "allow" | "deny") {
    if (!permissionDialog || permissionAction.isPending) return;
    permissionAction.mutate({
      agentId: permissionDialog.node.entry.agent.id,
      request: permissionDialog.request,
      behavior,
    });
  }

  function renderRow({ item }: ListRenderItemInfo<CrewNode>) {
    const agent = item.entry.agent;
    const state = crewState(agent);
    const color = stateColor(state, theme.colors);
    const workspaceName = agent.workspaceId
      ? data?.workspaceNames.get(agent.workspaceId)
      : undefined;
    const external = Boolean(agent.workspaceId && agent.workspaceId !== workspaceId);
    const workspaceDetail = workspaceName
      ? `${external ? "Elsewhere: " : ""}${workspaceName}`
      : external
        ? "Elsewhere"
        : undefined;
    const providerModel = agent.model ? `${agent.provider}/${agent.model}` : agent.provider;
    const metadata = workspaceDetail ? `${providerModel} · ${workspaceDetail}` : providerModel;
    const age = formatAge(agentAgeTimestamp(agent), now);
    const expandable = item.descendantCount > 0;
    const collapsed = collapsedAgentIds.has(agent.id);
    const pendingPermissions = agent.pendingPermissions ?? [];
    const pendingPermission = pendingPermissions[0];
    const pendingPermissionCount = pendingPermissions.length;
    const rowBody = (
      <>
        <View style={panelStyles.rowTitleLine}>
          <View style={[panelStyles.dot, { backgroundColor: color }]} />
          <Text style={panelStyles.rowTitle} numberOfLines={1}>
            {agentTitle(item.entry)}
          </Text>
          {!item.member ? <Text style={panelStyles.contextBadge}>Context</Text> : null}
          {expandable ? (
            <Text style={panelStyles.childCount} numberOfLines={1}>
              {item.descendantCount} {item.descendantCount === 1 ? "descendant" : "descendants"}
            </Text>
          ) : null}
        </View>
        <View style={panelStyles.providerLine}>
          <ProviderIcon
            provider={agent.provider}
            hostId={host.id}
            size={12}
            color={theme.colors.foregroundMuted}
          />
          <Text style={[panelStyles.metadata, { flexShrink: 1 }]} numberOfLines={1}>
            {metadata}
          </Text>
        </View>
        {agent.lastError ? (
          <Text style={panelStyles.lastError} numberOfLines={1}>
            {agent.lastError}
          </Text>
        ) : null}
      </>
    );

    const selected = agent.id === panelState.selectedAgentId;
    return (
      <View
        style={[
          panelStyles.row,
          item.depth === 0 && panelStyles.rootRow,
          item.contextOnly && panelStyles.contextRow,
          selected && panelStyles.selectedRow,
          { paddingLeft: 12 + Math.min(item.depth, 6) * 16 },
        ]}
      >
        {item.depth > 0 ? <View style={panelStyles.treeRail} /> : null}
        {expandable ? (
          <ActionButton
            accessibilityLabel={`${collapsed ? "Expand" : "Collapse"} ${agentTitle(item.entry)}`}
            color={theme.colors.foregroundMuted}
            icon={collapsed ? "ChevronRight" : "ChevronDown"}
            onPress={() => toggleCollapsed(agent.id)}
          />
        ) : (
          <View style={panelStyles.collapseSpacer} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${selected ? "Hide" : "Show"} the chat of ${agentTitle(item.entry)}`}
          accessibilityState={{ selected }}
          onPress={() => selectAgent(agent.id)}
          style={({ pressed }) => [panelStyles.rowBody, pressed && styles.pressed]}
        >
          {rowBody}
        </Pressable>
        <View style={panelStyles.statusColumn}>
          <Text
            style={[
              panelStyles.status,
              { color: item.member ? color : theme.colors.foregroundMuted },
            ]}
          >
            {item.member ? CREW_STATE_LABELS[state] : "Context"}
          </Text>
          {pendingPermissionCount > 0 ? (
            <Text style={panelStyles.permissionCount} numberOfLines={1}>
              {pendingPermissionCount} pending
            </Text>
          ) : null}
          {age ? <Text style={panelStyles.age}>{age}</Text> : null}
          {item.member ? (
            <View style={panelStyles.rowActions}>
              {pendingPermission ? (
                <ActionButton
                  accessibilityLabel={`Review ${pendingPermissionCount} pending permission ${pendingPermissionCount === 1 ? "request" : "requests"} for ${agentTitle(item.entry)}`}
                  color={theme.colors.statusWarning}
                  disabled={permissionAction.isPending}
                  icon="Lock"
                  onPress={() => openPermissionDialog(item, pendingPermission)}
                />
              ) : null}
              <ActionButton
                accessibilityLabel={`${isWorking(agent) ? "Redirect" : "Nudge"} ${agentTitle(item.entry)}`}
                color={isWorking(agent) ? theme.colors.statusWarning : theme.colors.foregroundMuted}
                disabled={action.isPending}
                icon={isWorking(agent) ? "CornerDownRight" : "MessageSquareMore"}
                onPress={() => openDialog("message", item)}
              />
              {parentAgentId(agent) ? (
                <ActionButton
                  accessibilityLabel={`Detach ${agentTitle(item.entry)}`}
                  color={theme.colors.foregroundMuted}
                  disabled={action.isPending}
                  icon="Unlink"
                  onPress={() => openDialog("detach", item)}
                />
              ) : null}
              <ActionButton
                accessibilityLabel={`Archive ${agentTitle(item.entry)}`}
                color={theme.colors.foregroundMuted}
                disabled={action.isPending}
                icon="Archive"
                onPress={() => openDialog("archive", item)}
              />
            </View>
          ) : null}
        </View>
      </View>
    );
  }
  const currentWorkspaceTitle = workspaceTitle?.trim() || "Current workspace";
  let dialogTitle = "";
  let dialogCopy = "";
  let confirmLabel = "";
  if (dialog?.kind === "archive-finished") {
    const count = dialog.nodes.length;
    dialogTitle = `Archive ${count} finished ${count === 1 ? "subagent" : "subagents"}?`;
    dialogCopy =
      "Archives subagents that are ready, idle, or closed, together with their finished descendants. Agents that are working, need input, or failed stay.";
    confirmLabel = "Archive all";
  } else if (dialog) {
    const target = agentTitle(dialog.node.entry);
    if (dialog.kind === "message") {
      const state = crewState(dialog.node.entry.agent);
      const running = isWorking(dialog.node.entry.agent);
      if (!running) {
        dialogTitle = `Nudge ${target}`;
        dialogCopy =
          state === "needs-input"
            ? "This agent is waiting for a permission decision. Sending a message dismisses that request and starts the new direction."
            : "Send a concise follow-up with the missing context or next step.";
        confirmLabel = state === "needs-input" ? "Dismiss request & nudge" : "Send nudge";
      } else if (delivery === "steer") {
        dialogTitle = `Steer ${target}`;
        dialogCopy =
          "This agent is working. The message joins the running turn; a provider that cannot steer holds it until the turn ends.";
        confirmLabel = "Steer";
      } else if (delivery === "queue") {
        dialogTitle = `Queue a message for ${target}`;
        dialogCopy = "This agent is working. The message is sent when the current turn ends.";
        confirmLabel = "Queue message";
      } else {
        dialogTitle = `Interrupt and redirect ${target}`;
        dialogCopy =
          "This agent is working. Sending a message stops its current turn and starts the new direction.";
        confirmLabel = "Interrupt & redirect";
      }
    } else if (dialog.kind === "detach") {
      dialogTitle = `Detach ${target}?`;
      dialogCopy =
        dialog.node.descendantCount > 0
          ? `This agent and its ${dialog.node.descendantCount} descendants will leave this crew view and continue as standalone agents.`
          : "This agent will leave this crew view and continue as a standalone agent.";
      confirmLabel = "Detach";
    } else {
      dialogTitle = `Archive ${target}?`;
      dialogCopy =
        dialog.node.descendantCount > 0
          ? `This agent has ${dialog.node.descendantCount} managed descendants. Same-workspace descendants are archived with it; cross-workspace descendants detach and continue.`
          : isWorking(dialog.node.entry.agent)
            ? "This agent is still working. Archiving stops it and removes it from the crew."
            : "This agent will stop and be removed from the crew.";
      confirmLabel = "Archive";
    }
  }
  const permissionDialogTitle = permissionDialog
    ? `Permission request from ${agentTitle(permissionDialog.node.entry)}`
    : "Permission request";

  const wide = width >= SIDE_BY_SIDE_WIDTH;
  // Compact layouts give the chat the whole panel, with a close button back to the tree.
  const previewOnly = layout.compact && selectedNode !== undefined;
  const selectedAgent = selectedNode?.entry.agent;
  const selectedRequests = selectedNode?.member ? (selectedAgent?.pendingPermissions ?? []) : [];
  const selectedRequest = selectedRequests[0];
  // FlatList re-renders rows only when this changes; rows read selection, time, and pending state.
  const rowsKey = [panelState.selectedAgentId, now, action.isPending, permissionAction.isPending];

  return (
    <View style={panelStyles.screen} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {previewOnly ? null : (
        <>
          <View style={panelStyles.header}>
            <View style={panelStyles.titleRow}>
              <View style={panelStyles.titleBlock}>
                <Text style={panelStyles.eyebrow}>Agent Crew</Text>
                <Text style={panelStyles.title} numberOfLines={1}>
                  {currentWorkspaceTitle}
                </Text>
                <Text style={panelStyles.summary}>
                  {memberNodes.length} {memberNodes.length === 1 ? "agent" : "agents"} · {crewCount}{" "}
                  {crewCount === 1 ? "crew" : "crews"}
                  {externalCount > 0 ? ` · ${externalCount} elsewhere` : ""}
                </Text>
              </View>
              {finishedNodes.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Archive ${finishedNodes.length} finished subagents`}
                  disabled={action.isPending}
                  onPress={() => setDialog({ kind: "archive-finished", nodes: finishedNodes })}
                  style={({ pressed }) => [panelStyles.refreshButton, pressed && styles.pressed]}
                >
                  <Icon name="Archive" size={16} color={theme.colors.foregroundMuted} />
                  <Text style={panelStyles.summary}>{finishedNodes.length}</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Agent Crew settings"
                onPress={onOpenSettings}
                style={({ pressed }) => [panelStyles.refreshButton, pressed && styles.pressed]}
              >
                <Icon name="Settings" size={16} color={theme.colors.foregroundMuted} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Refresh Agent Crew"
                onPress={() => void refetch()}
                style={({ pressed }) => [panelStyles.refreshButton, pressed && styles.pressed]}
              >
                <Icon
                  name="RefreshCw"
                  size={16}
                  color={isFetching ? theme.colors.accent : theme.colors.foregroundMuted}
                />
              </Pressable>
            </View>
            <View style={panelStyles.toolbar}>
              <TextInput
                accessibilityLabel="Filter agents"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setQuery}
                placeholder="Filter by task, model, workspace"
                placeholderTextColor={theme.colors.foregroundMuted}
                value={query}
                style={panelStyles.search}
              />
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={panelStyles.chipRail}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: selectedState === null }}
                onPress={() => setSelectedState(null)}
                style={[panelStyles.chip, selectedState === null && panelStyles.chipSelected]}
              >
                <Text
                  style={[
                    panelStyles.chipText,
                    selectedState === null && panelStyles.chipTextSelected,
                  ]}
                >
                  All {memberNodes.length}
                </Text>
              </Pressable>
              {CREW_STATES.map((state) => (
                <Pressable
                  key={state}
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedState === state }}
                  onPress={() => setSelectedState(state)}
                  style={[panelStyles.chip, selectedState === state && panelStyles.chipSelected]}
                >
                  <View
                    style={[panelStyles.dot, { backgroundColor: stateColor(state, theme.colors) }]}
                  />
                  <Text
                    style={[
                      panelStyles.chipText,
                      selectedState === state && panelStyles.chipTextSelected,
                    ]}
                  >
                    {CREW_STATE_LABELS[state]} {counts[state]}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>

          {rootAgentId ? (
            <View style={panelStyles.focusBar}>
              <Icon name="Crosshair" size={14} color={theme.colors.foregroundMuted} />
              <Text style={panelStyles.focusText} numberOfLines={1}>
                {allNodes[0]
                  ? `Only the crew of ${agentTitle(allNodes[0].entry)}`
                  : "This agent is not in this workspace's crew."}
              </Text>
              <Pressable accessibilityRole="button" onPress={showWholeWorkspace}>
                <Text style={panelStyles.linkText}>Show all</Text>
              </Pressable>
            </View>
          ) : null}
          {data?.truncated ? (
            <Text style={panelStyles.truncated}>
              Showing the first {PAGE_LIMIT * MAX_PAGES} daemon agents. Some agents in this
              workspace or their crew may be missing.
            </Text>
          ) : null}
          {error ? (
            <Text style={panelStyles.error}>
              {error instanceof Error ? error.message : "Could not load agents"}
            </Text>
          ) : null}
        </>
      )}
      <View style={[panelStyles.body, wide && panelStyles.bodyWide]}>
        {previewOnly ? null : (
          <FlatList
            style={panelStyles.list}
            data={visibleNodes}
            extraData={rowsKey.join("|")}
            keyExtractor={(node) => node.entry.agent.id}
            renderItem={renderRow}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <View style={panelStyles.empty}>
                <Icon name="Network" size={24} color={theme.colors.foregroundMuted} />
                <Text style={panelStyles.emptyTitle}>
                  {isPending
                    ? "Loading crew"
                    : memberNodes.length === 0
                      ? "No agents yet"
                      : "No matches"}
                </Text>
                <Text style={panelStyles.emptyBody}>
                  {isPending
                    ? "Reading this workspace’s agents."
                    : memberNodes.length === 0
                      ? "Start an agent or ask one to delegate. Crews will appear here."
                      : "Change the status filter or search text."}
                </Text>
              </View>
            }
          />
        )}
        {selectedNode && selectedAgent ? (
          <View
            style={[
              panelStyles.preview,
              wide && panelStyles.previewWide,
              previewOnly && { borderTopWidth: 0 },
            ]}
          >
            <View style={panelStyles.previewHeader}>
              <View
                style={[
                  panelStyles.dot,
                  { backgroundColor: stateColor(crewState(selectedAgent), theme.colors) },
                ]}
              />
              <Text style={panelStyles.previewTitle} numberOfLines={1}>
                {agentTitle(selectedNode.entry)}
              </Text>
              {navigation ? (
                <ActionButton
                  accessibilityLabel={`Open ${agentTitle(selectedNode.entry)} in a tab`}
                  color={theme.colors.foregroundMuted}
                  icon="ExternalLink"
                  onPress={() =>
                    navigation.openAgent({ agentId: selectedAgent.id, serverId: host.id })
                  }
                />
              ) : null}
              <ActionButton
                accessibilityLabel="Close the chat"
                color={theme.colors.foregroundMuted}
                icon="X"
                onPress={() => selectAgent(null)}
              />
            </View>
            {selectedRequest ? (
              <View style={panelStyles.previewPermission}>
                <Text style={panelStyles.previewPermissionText} numberOfLines={2}>
                  {permissionRequestText(selectedRequest)}
                  {selectedRequests.length > 1 ? ` (+${selectedRequests.length - 1} more)` : ""}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => openPermissionDialog(selectedNode, selectedRequest)}
                  style={({ pressed }) => [panelStyles.permissionButton, pressed && styles.pressed]}
                >
                  <Text style={panelStyles.permissionButtonText}>Details</Text>
                </Pressable>
                {(["deny", "allow"] as const).map((behavior) => (
                  <Pressable
                    key={behavior}
                    accessibilityRole="button"
                    disabled={permissionAction.isPending}
                    onPress={() =>
                      permissionAction.mutate({
                        agentId: selectedAgent.id,
                        request: selectedRequest,
                        behavior,
                      })
                    }
                    style={({ pressed }) => [
                      panelStyles.permissionButton,
                      behavior === "allow"
                        ? panelStyles.permissionPrimary
                        : panelStyles.permissionDeny,
                      pressed && styles.pressed,
                      permissionAction.isPending && styles.disabled,
                    ]}
                  >
                    <Text
                      style={
                        behavior === "allow"
                          ? panelStyles.permissionPrimaryText
                          : panelStyles.permissionDenyText
                      }
                    >
                      {behavior === "allow" ? "Allow" : "Deny"}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={panelStyles.chat}>
              <AgentChat
                agentId={selectedAgent.id}
                hostId={host.id}
                composer={{ controls: "none" }}
              />
            </View>
          </View>
        ) : null}
      </View>

      <Modal
        title={dialogTitle}
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !action.isPending) {
            setDialog(null);
            setMessage("");
          }
        }}
        icon={
          dialog ? (
            <Icon
              name={
                dialog.kind === "message"
                  ? "MessageSquareMore"
                  : dialog.kind === "detach"
                    ? "Unlink"
                    : "Archive"
              }
              size={18}
              color={
                dialog.kind === "message" || dialog.kind === "detach"
                  ? theme.colors.foreground
                  : theme.colors.statusDanger
              }
            />
          ) : undefined
        }
      >
        <Modal.Content>
          <View style={panelStyles.modalBody}>
            <Text style={panelStyles.modalCopy}>{dialogCopy}</Text>
            {dialog?.kind === "message" && isWorking(dialog.node.entry.agent) ? (
              <View style={panelStyles.deliveryRow}>
                {DELIVERY_OPTIONS.map(([value, label]) => (
                  <Pressable
                    key={value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: delivery === value }}
                    disabled={action.isPending}
                    onPress={() => setDelivery(value)}
                    style={[
                      panelStyles.deliveryOption,
                      delivery === value && panelStyles.deliveryOptionActive,
                    ]}
                  >
                    <Text
                      style={
                        delivery === value ? panelStyles.primaryButtonText : panelStyles.buttonText
                      }
                    >
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {dialog?.kind === "message" ? (
              <TextInput
                accessibilityLabel="Message to subagent"
                autoFocus
                multiline
                onChangeText={setMessage}
                placeholder="What should this agent do next?"
                placeholderTextColor={theme.colors.foregroundMuted}
                value={message}
                style={panelStyles.messageInput}
              />
            ) : null}
            <View style={panelStyles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={action.isPending}
                onPress={() => {
                  setDialog(null);
                  setMessage("");
                }}
                style={({ pressed }) => [panelStyles.secondaryButton, pressed && styles.pressed]}
              >
                <Text style={panelStyles.buttonText}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={action.isPending || (dialog?.kind === "message" && !message.trim())}
                onPress={submitDialog}
                style={({ pressed }) => [
                  panelStyles.primaryButton,
                  dialog?.kind.startsWith("archive") && panelStyles.dangerButton,
                  pressed && styles.pressed,
                  (action.isPending || (dialog?.kind === "message" && !message.trim())) &&
                    styles.disabled,
                ]}
              >
                <Text style={panelStyles.primaryButtonText}>
                  {action.isPending ? "Working…" : confirmLabel}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={permissionDialogTitle}
        open={permissionDialog !== null}
        onOpenChange={(open) => {
          if (!open && !permissionAction.isPending) {
            setPermissionDialog(null);
          }
        }}
        icon={
          permissionDialog ? (
            <Icon name="Lock" size={18} color={theme.colors.foreground} />
          ) : undefined
        }
      >
        <Modal.Content contentContainerStyle={panelStyles.permissionBody}>
          {permissionDialog ? (
            <>
              <Text style={panelStyles.modalCopy}>
                Review the pending permission request below. Allow or deny it explicitly.
              </Text>
              <View style={panelStyles.permissionSection}>
                <Text style={panelStyles.permissionLabel}>Request</Text>
                <Text style={panelStyles.permissionValue}>
                  {permissionRequestText(permissionDialog.request)}
                </Text>
              </View>
              <View style={panelStyles.permissionSection}>
                <Text style={panelStyles.permissionLabel}>Kind</Text>
                <Text style={panelStyles.permissionValue}>{permissionDialog.request.kind}</Text>
              </View>
              {permissionDialog.request.description ? (
                <View style={panelStyles.permissionSection}>
                  <Text style={panelStyles.permissionLabel}>Description</Text>
                  <Text style={panelStyles.permissionValue}>
                    {permissionDialog.request.description}
                  </Text>
                </View>
              ) : null}
              <View style={panelStyles.permissionSection}>
                <Text style={panelStyles.permissionLabel}>Payload</Text>
                <Text selectable style={panelStyles.permissionJson}>
                  {permissionRequestDetails(permissionDialog.request)}
                </Text>
              </View>
              <View style={panelStyles.permissionActions}>
                <Pressable
                  accessibilityRole="button"
                  disabled={permissionAction.isPending}
                  onPress={() => setPermissionDialog(null)}
                  style={({ pressed }) => [panelStyles.permissionButton, pressed && styles.pressed]}
                >
                  <Text style={panelStyles.permissionButtonText}>Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={permissionAction.isPending}
                  onPress={() => submitPermissionAction("deny")}
                  style={({ pressed }) => [
                    panelStyles.permissionButton,
                    panelStyles.permissionDeny,
                    pressed && styles.pressed,
                    permissionAction.isPending && styles.disabled,
                  ]}
                >
                  <Text style={panelStyles.permissionDenyText}>
                    {permissionAction.isPending ? "Working…" : "Deny"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={permissionAction.isPending}
                  onPress={() => submitPermissionAction("allow")}
                  style={({ pressed }) => [
                    panelStyles.permissionButton,
                    panelStyles.permissionPrimary,
                    pressed && styles.pressed,
                    permissionAction.isPending && styles.disabled,
                  ]}
                >
                  <Text style={panelStyles.permissionPrimaryText}>
                    {permissionAction.isPending ? "Working…" : "Allow"}
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  actionButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 7,
  },
  pressed: { opacity: 0.58 },
  disabled: { opacity: 0.38 },
});
