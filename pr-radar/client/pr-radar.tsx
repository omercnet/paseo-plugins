import { settingsRpc } from "@getpaseo/plugin";
import {
  openExternalUrl,
  type PluginSurfaceProps,
  type PluginWorkspaceLayout,
  useActionHandler,
  useActionScope,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/react-native";
import { Shortcut } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { DEFAULT_PR_RADAR_SETTINGS, prRadarSettings } from "../shared/settings";
import {
  acknowledgeViewerScope,
  prepareWorkspaceCwd,
  runRoutingScript,
} from "../shared/viewer-scope";
import { HighlightedText } from "./highlighted-text";
import {
  applyAutoRouting,
  defaultLaunchOverrides,
  launchNewAgent,
  readCurrentLabelPolicy,
} from "./launch";
import { openPrWithAgent } from "./open-beside";
import {
  type AgentLaunchOverrides,
  type AskMode,
  agentActionFor,
  askAgentMessage,
  autoLaunchRequiresModal,
  BUCKET_TITLES,
  BUCKETS,
  buildAgentPrompt,
  checkSummary,
  formatAge,
  hasActiveAgent,
  matchesRow,
  openPullRequestUrl,
  profileAgentConfig,
  type RadarBucket,
  type RadarRow,
  type SortKey,
  sortRows,
  splitDraftRows,
} from "./radar";
import {
  bucketColor,
  DIRECTORY_PARTIAL,
  LOOKUP_CAPPED,
  parseRadarParams,
  type RadarFilter,
  stepFocus,
  VIEWER_URL_LIMIT,
  viewerCoverage,
} from "./screen-state";
import { SortControls } from "./sort-controls";
import { type StartAgentLaunchRequest, StartAgentModal } from "./start-agent-modal";
import { useRadar } from "./use-radar";
import { revealFocusedChip } from "./web";

const CLOCK_TICK_MS = 30_000;
const readPrRadarSettingsRpc = settingsRpc(prRadarSettings.id).read;

type SavedView = "security" | "updated" | "stale" | "automation";

const SAVED_VIEW_TITLES: Record<SavedView, string> = {
  security: "Security",
  updated: "Updated",
  stale: "Stale",
  automation: "Automation",
};

const ASK_LABELS: Record<AskMode, { label: string; a11y: string }> = {
  ask: { label: "Ask agent", a11y: "Ask an agent to handle" },
  steer: { label: "Steer agent", a11y: "Steer the running agent to" },
  queue: { label: "Queue for agent", a11y: "Queue for the running agent:" },
};

const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1_000;

function agentState(row: RadarRow): string {
  const agent = row.agents[0];
  if (!agent) return "No active agent";
  const extra = row.agents.length > 1 ? ` +${row.agents.length - 1}` : "";
  if (agent.pendingPermissions > 0) return `${agent.title} · permission${extra}`;
  if (agent.requiresAttention && agent.attentionReason !== "finished") {
    return `${agent.title} · needs input${extra}`;
  }
  return `${agent.title} · ${agent.status}${extra}`;
}

// Below this width (px) the radar uses its compact card layout: actions under the text.
const NARROW_PANE_WIDTH = 640;

export function PrRadar({
  theme,
  layout: hostLayout,
  host,
  navigation,
  params = {},
  onOpenSettings,
  workspaceLayout,
}: PluginSurfaceProps & {
  params?: Record<string, string>;
  onOpenSettings?: () => void;
  workspaceLayout?: (workspaceId: string) => PluginWorkspaceLayout;
}) {
  const queryClient = useQueryClient();
  const acknowledgeUpdates = useRpc(acknowledgeViewerScope);
  const prepareCwd = useRpc(prepareWorkspaceCwd);
  const invokeRouter = useRpc(runRoutingScript);
  const readSettings = useRpc(readPrRadarSettingsRpc);
  const settingsState = useSettings(prRadarSettings);
  const settings =
    settingsState.status === "ready" ? settingsState.values : DEFAULT_PR_RADAR_SETTINGS;
  const parsed = parseRadarParams(params);
  // The host's compact flag follows the window, so a pane narrower than the window (the screen
  // sits beside a sidebar) kept the wide card. Measure the radar's own width as well.
  const [narrow, setNarrow] = useState(false);
  const layout = { ...hostLayout, compact: hostLayout.compact || narrow };
  const [filter, setFilterState] = useState<RadarFilter | null>(parsed.filter);
  const [activeTab, setActiveTab] = useState<"prs" | "issues">("prs");
  const [focusedPr, setFocusedPr] = useState<string | null>(parsed.pr);
  const [modalRow, setModalRow] = useState<RadarRow | null>(null);
  const [dprCollapsed, setDprCollapsed] = useState(false);
  // Chips are local state: openScreen would push a new screen per tap. A chip press also ends PR focus.
  const setFilter = (value: RadarFilter | null) => {
    setFilterState(value);
    setFocusedPr(null);
  };
  const selected = BUCKETS.includes(filter as RadarBucket) ? (filter as RadarBucket) : null;
  const activeOnly = filter === "active";
  const savedView =
    filter && ["security", "updated", "stale", "automation"].includes(filter)
      ? (filter as SavedView)
      : null;
  const [windowDays, setWindowDays] = useState(30);
  const [sortKey, setSortKey] = useState<SortKey>("attention");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [openError, setOpenError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  // A fresh object per copy re-arms the reset timer; the effect cleanup cancels it on re-copy and unmount.
  const [copied, setCopied] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const {
    paseo,
    queryKey,
    data,
    error,
    isPending,
    refetch,
    rawRows,
    rows,
    issues,
    viewerData,
    viewerError,
    refetchViewer,
  } = useRadar(host.id, windowDays);
  // Only a press shows "Scanning": agent updates and the poll refetch in the background, and keying
  // the label on those flashed it every second or two while agents ran.
  const refreshMutation = useMutation({
    mutationFn: () => Promise.all([refetch(), refetchViewer()]),
  });

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(clock);
  }, []);

  const acknowledgeMutation = useMutation({
    mutationFn: () => acknowledgeUpdates({ windowDays }),
    onSuccess: async () => {
      setActionNotice("PR Radar updates marked as seen.");
      await refetchViewer();
    },
    onError: (mutationError) => {
      setOpenError(
        mutationError instanceof Error ? mutationError.message : "Could not clear radar updates.",
      );
    },
  });
  const agentMutation = useMutation({
    mutationFn: async ({ row, mode }: { row: RadarRow; mode: AskMode }) => {
      const action = agentActionFor(row);
      if (!action) throw new Error("No agent action is available for this pull request.");
      const prompt = buildAgentPrompt(row);
      if (action.kind === "ask") {
        const agent = row.agents.find(({ id }) => id === action.agentId);
        const message = askAgentMessage(row, mode, agent?.title ?? "the agent");
        await paseo.agents
          .ref(action.agentId)
          .send(message.text, mode === "ask" ? undefined : { activeTurnBehavior: mode });
        return message.notice;
      }

      const { config } = await paseo.config.get();
      const profiles = config.agentProfiles ?? [];
      const profile =
        profiles.find((candidate) => candidate.name.toLowerCase() === "model router") ??
        profiles[0];
      if (!profile) {
        throw new Error("Configure an agent profile in Paseo before starting an agent.");
      }
      const agentOptions = {
        config: profileAgentConfig(profile),
        title: `PR Radar: ${row.repository}#${row.number ?? "PR"}`,
        prompt,
      };
      const targetWorkspace =
        action.kind === "checkout"
          ? await paseo.workspaces.create({
              title: `${row.reviewRequestedFromMe ? "Review" : "Work on"} ${row.repository}#${action.number}`,
              source: {
                kind: "worktree",
                cwd: action.cwd,
                action: "checkout",
                checkoutSource: {
                  kind: "change_request",
                  forge: "github",
                  number: action.number,
                  projectPath: action.repository,
                },
              },
            })
          : paseo.workspaces.ref(action.workspaceId);
      const created = await targetWorkspace.agents.create(agentOptions);
      if (navigation) {
        const target = { agentId: created.id, serverId: host.id };
        navigation.openAgent(target);
      }
      return `Started ${profile.name} for ${row.repository}#${row.number ?? "PR"}.`;
    },
    onMutate: () => {
      setOpenError(null);
      setActionNotice(null);
    },
    onSuccess: (message) => {
      setActionNotice(message);
    },
    onError: (mutationError) => {
      setOpenError(
        mutationError instanceof Error ? mutationError.message : "Could not contact an agent.",
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const startNewAgentMutation = useMutation({
    mutationFn: async (request: StartAgentLaunchRequest) => {
      const launched = await launchNewAgent(
        {
          paseo,
          prepareCwd,
          readPolicy: () => readCurrentLabelPolicy(readSettings),
          now: Date.now,
        },
        request,
      );
      if (navigation) {
        navigation.openAgent({ agentId: launched.agentId, serverId: host.id });
      }
      return launched.message;
    },
    onMutate: (request) => {
      setOpenError(null);
      setActionNotice(request.routingWarning ?? null);
    },
    onSuccess: (message) => {
      setModalRow(null);
      setActionNotice(message);
    },
    onError: (mutationError) => {
      setOpenError(
        mutationError instanceof Error ? mutationError.message : "Could not start new agent.",
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const autoLaunchingRef = useRef(false);

  const handleStartNewAgentPress = useCallback(
    async (row: RadarRow) => {
      if (autoLaunchingRef.current || startNewAgentMutation.isPending) return;
      setOpenError(null);
      if (autoLaunchRequiresModal(settings, row)) {
        if (settings.defaultCwdMode === "CWD-BASE") {
          setActionNotice("CWD-BASE will switch the selected checkout before the agent starts.");
        }
        setModalRow(row);
        return;
      }

      autoLaunchingRef.current = true;
      try {
        let overrides: AgentLaunchOverrides = defaultLaunchOverrides(settings);
        let profileName = settings.defaultProfile;
        let routingWarning: string | undefined;

        if (settings.routingScriptPath.trim()) {
          try {
            const routed = await invokeRouter({
              payload: {
                pr: {
                  id: row.id,
                  number: row.number,
                  url: row.url,
                  title: row.title,
                  repository: row.repository,
                  baseRefName: row.baseRefName,
                  headRefName: row.headRefName,
                  isDraft: row.isDraft,
                  author: row.author,
                  authorKind: row.authorKind,
                  isSecurity: row.isSecurity,
                  comments: row.comments,
                  labels: row.labels,
                  bucket: row.bucket,
                  reason: row.reason,
                  reviewRequestedFromMe: row.reviewRequestedFromMe,
                  ownership: row.ownership,
                  checksStatus: row.checksStatus,
                  reviewDecision: row.reviewDecision,
                  mergeable: row.mergeable,
                  linkedIssues: row.linkedIssues,
                },
                workspace: {
                  targetDir: row.localProjectRoot ?? null,
                  cwdMode: settings.defaultCwdMode,
                  localProjectRoot: row.localProjectRoot,
                  workspaceIds: row.workspaceIds,
                },
                defaults: {
                  profile: settings.defaultProfile,
                  provider: settings.defaultProvider,
                  model: settings.defaultModel,
                  effort: settings.defaultEffort,
                  modeId: settings.defaultModeId,
                  contextMode: settings.defaultContextMode,
                },
              },
            });
            const profiles = routed.profile
              ? ((await paseo.config.get()).config.agentProfiles ?? [])
              : [];
            const applied = applyAutoRouting({ settings, routed, profiles, row, now: Date.now() });
            if (applied.status === "blocked") {
              setActionNotice(applied.message);
              return;
            }
            profileName = applied.profileName;
            overrides = applied.overrides;
            routingWarning = applied.routingWarning;
            if (routingWarning) setActionNotice(routingWarning);
          } catch (routerError) {
            const reason =
              routerError instanceof Error ? routerError.message : "Routing script failed.";
            routingWarning = `Routing script failed (${reason}); using PR Radar defaults.`;
            setActionNotice(routingWarning);
          }
        }

        // onError reports the failure; the guard stays held until the mutation has settled.
        await startNewAgentMutation
          .mutateAsync({
            row,
            targetDir: row.localProjectRoot ?? null,
            allowClone: settings.autoLaunchMode === "existing_or_clone",
            cwdMode: settings.defaultCwdMode,
            worktreeName: null,
            profileName,
            overrides,
            routingWarning,
          })
          .catch(() => undefined);
      } finally {
        autoLaunchingRef.current = false;
      }
    },
    [invokeRouter, settings, startNewAgentMutation],
  );
  const counts = useMemo(() => {
    const result: Record<RadarBucket, number> = {
      "needs-you": 0,
      ready: 0,
      "being-handled": 0,
      waiting: 0,
    };
    for (const row of rows) result[row.bucket] += 1;
    return result;
  }, [rows]);
  const activeCount = useMemo(
    () => rows.filter((row) => hasActiveAgent(row.agents)).length,
    [rows],
  );
  const savedViewCounts = useMemo<Record<SavedView, number>>(
    () => ({
      security: rows.filter(({ isSecurity }) => isSecurity).length,
      updated: rows.filter(({ changes }) => changes.length > 0).length,
      stale: rows.filter(
        ({ activityAt }) => activityAt && now - Date.parse(activityAt) >= STALE_AFTER_MS,
      ).length,
      automation: rows.filter(({ authorKind }) => authorKind === "bot").length,
    }),
    [now, rows],
  );
  const visibleRows = useMemo(
    () =>
      rows.filter((row) => {
        const matchesSavedView =
          !savedView ||
          (savedView === "security" && row.isSecurity) ||
          (savedView === "updated" && row.changes.length > 0) ||
          (savedView === "stale" &&
            Boolean(row.activityAt && now - Date.parse(row.activityAt) >= STALE_AFTER_MS)) ||
          (savedView === "automation" && row.authorKind === "bot");
        return (
          (!focusedPr || row.id === focusedPr) &&
          (!selected || row.bucket === selected) &&
          (!activeOnly || hasActiveAgent(row.agents)) &&
          matchesSavedView &&
          matchesRow(row, search)
        );
      }),
    [activeOnly, now, rows, savedView, search, selected, focusedPr],
  );
  const sortedRows = useMemo(() => sortRows(visibleRows, sortKey), [visibleRows, sortKey]);
  const { pullRequests, draftPullRequests } = useMemo(
    () => splitDraftRows(sortedRows),
    [sortedRows],
  );
  const sortedIssues = useMemo(
    () =>
      sortRows(
        issues.filter((row) => matchesRow(row, search)),
        sortKey,
      ),
    [issues, search, sortKey],
  );
  // Keys for these actions are bound to the "radar" scope in index.client.tsx.
  useActionScope("radar");
  useActionHandler("refresh", () => refreshMutation.mutate(), {
    enabled: !refreshMutation.isPending,
  });
  const stepNeedsYou = (step: 1 | -1) => {
    const needsYou = rows.filter(({ bucket }) => bucket === "needs-you");
    const next = stepFocus(
      sortRows(needsYou, sortKey).map(({ id }) => id),
      focusedPr,
      step,
    );
    if (!next) return;
    setFilterState(null);
    setActiveTab("prs");
    setFocusedPr(next);
  };
  useActionHandler("needs-you.next", () => stepNeedsYou(1));
  useActionHandler("needs-you.previous", () => stepNeedsYou(-1));
  useActionHandler("mark-seen", () => acknowledgeMutation.mutate(), {
    enabled: Boolean(viewerData?.updates) && !acknowledgeMutation.isPending,
  });

  const styles = useMemo(() => {
    const gutter = layout.compact ? 14 : 24;
    const mutedBorder = `${theme.colors.foregroundMuted}35`;
    return {
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: {
        width: "100%" as const,
        maxWidth: 1180,
        alignSelf: "center" as const,
        paddingBottom: 48,
      },
      header: {
        width: "100%" as const,
        paddingHorizontal: gutter,
        paddingTop: layout.compact ? 18 : 28,
        paddingBottom: 18,
        gap: 14,
      },
      signalLine: {
        width: "100%" as const,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
      },
      signalLabel: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        flexShrink: 1,
      },
      headerActions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        flexShrink: 0,
      },
      signalDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: theme.colors.statusSuccess,
      },
      eyebrow: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "700" as const,
        letterSpacing: 1.8,
      },
      heroTitle: {
        color: theme.colors.foreground,
        fontSize: layout.compact ? 28 : 38,
        lineHeight: layout.compact ? 32 : 42,
        fontWeight: "800" as const,
        letterSpacing: -1.2,
      },
      heroDetail: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
      summary: {
        flexDirection: layout.compact ? ("column" as const) : ("row" as const),
        gap: 1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.border,
        borderRadius: 12,
        overflow: "hidden" as const,
      },
      metric: {
        flex: 1,
        paddingHorizontal: layout.compact ? 13 : 16,
        paddingVertical: layout.compact ? 10 : 14,
        backgroundColor: theme.colors.surface1,
        flexDirection: layout.compact ? ("row" as const) : ("column" as const),
        alignItems: layout.compact ? ("center" as const) : ("flex-start" as const),
        justifyContent: "space-between" as const,
        gap: 3,
      },
      metricValue: {
        color: theme.colors.foreground,
        fontSize: layout.compact ? 22 : 30,
        fontWeight: "800" as const,
      },
      metricLabel: {
        color: theme.colors.foregroundMuted,
        fontSize: 10,
        fontWeight: "700" as const,
        letterSpacing: 0.7,
        textTransform: "uppercase" as const,
      },
      refresh: {
        minHeight: 36,
        justifyContent: "center" as const,
        alignItems: "center" as const,
        paddingHorizontal: 12,
        borderWidth: 1,
        borderColor: theme.colors.accent,
        borderRadius: 8,
        backgroundColor: theme.colors.accent,
      },
      refreshButton: {
        minWidth: 92,
      },
      refreshPressed: { opacity: 0.72 },
      refreshText: {
        color: theme.colors.accentForeground,
        fontSize: 13,
        fontWeight: "700" as const,
      },
      // Filter chips stay on one line and scroll sideways instead of wrapping.
      chipScroller: { flexGrow: 0 },
      chipRow: { flexDirection: "row" as const, gap: 7, paddingRight: 6 },
      chip: {
        minHeight: 32,
        justifyContent: "center" as const,
        paddingHorizontal: 10,
        borderWidth: 1,
        borderColor: mutedBorder,
        borderRadius: 16,
      },
      chipActive: {
        backgroundColor: theme.colors.foreground,
        borderColor: theme.colors.foreground,
      },
      chipText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" as const },
      chipTextActive: { color: theme.colors.surface0 },
      tabBar: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "center" as const,
        gap: 7,
      },
      highlight: {
        backgroundColor: theme.colors.accent,
        color: theme.colors.accentForeground,
      },
      search: {
        flexGrow: 1,
        flexBasis: 140,
        minHeight: 32,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 4,
        fontSize: 13,
      },
      warning: {
        marginHorizontal: gutter,
        marginBottom: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderLeftWidth: 3,
        borderLeftColor: theme.colors.statusWarning,
        backgroundColor: theme.colors.surface1,
      },
      warningText: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      row: {
        position: "relative" as const,
        flexDirection: "row" as const,
        marginHorizontal: gutter,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        minHeight: layout.compact ? 152 : 122,
      },
      rail: { width: 3, marginVertical: 14, borderRadius: 2 },
      rowBody: {
        flex: 1,
        paddingVertical: 14,
        paddingLeft: 12,
        gap: 6,
      },
      rowTop: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingRight: 80,
      },
      copyButton: {
        position: "absolute" as const,
        top: 10,
        right: 0,
        minHeight: 28,
        justifyContent: "center" as const,
        paddingHorizontal: 8,
        borderRadius: 6,
      },
      copyText: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" as const },
      identifier: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "700" as const,
        letterSpacing: 0.4,
        textTransform: "uppercase" as const,
      },
      badge: {
        color: theme.colors.foregroundMuted,
        fontSize: 10,
        fontWeight: "700" as const,
        borderWidth: 1,
        borderColor: mutedBorder,
        borderRadius: 4,
        paddingHorizontal: 5,
        paddingVertical: 2,
      },
      title: {
        color: theme.colors.foreground,
        fontSize: layout.compact ? 15 : 16,
        fontWeight: "700" as const,
        lineHeight: 21,
      },
      reasonLine: { flexDirection: "row" as const, alignItems: "center" as const, gap: 7 },
      reasonDot: { width: 7, height: 7, borderRadius: 4 },
      reason: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const },
      metadata: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      actions: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "center" as const,
        justifyContent: layout.compact ? ("flex-start" as const) : ("flex-end" as const),
        gap: 8,
        paddingLeft: layout.compact ? 0 : 12,
        paddingTop: layout.compact ? 4 : 0,
      },
      action: {
        minHeight: 34,
        justifyContent: "center" as const,
        paddingHorizontal: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 7,
        backgroundColor: theme.colors.surface1,
      },
      actionPrimary: { borderColor: theme.colors.accent },
      actionAgent: {
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.accent,
      },
      actionStartOrange: {
        borderColor: "#ea7a33",
        backgroundColor: "#c2591a",
      },
      actionStartBrown: {
        borderColor: "#9a5f3b",
        backgroundColor: "#7c4a2d",
      },
      actionStartText: { color: "#ffffff" },
      actionAgentText: { color: theme.colors.accentForeground },
      actionDisabled: { opacity: 0.55 },
      actionText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "600" as const },
      actionPrimaryText: { color: theme.colors.accent },
      dprHeader: {
        marginTop: 24,
        marginHorizontal: gutter,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
      },
      dprHeaderTitle: {
        color: theme.colors.foreground,
        fontSize: 14,
        fontWeight: "700" as const,
      },
      dprHeaderToggle: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        fontWeight: "600" as const,
      },
      empty: {
        paddingHorizontal: gutter,
        paddingVertical: 52,
        alignItems: "center" as const,
        gap: 8,
      },
      emptyTitle: { color: theme.colors.foreground, fontSize: 18, fontWeight: "700" as const },
      emptyDetail: {
        color: theme.colors.foregroundMuted,
        fontSize: 13,
        lineHeight: 19,
        textAlign: "center" as const,
        maxWidth: 420,
      },
      error: { color: theme.colors.statusDanger, fontSize: 13, lineHeight: 18 },
      notice: { color: theme.colors.statusSuccess, fontSize: 13, lineHeight: 18 },
      spinner: { marginVertical: 52 },
    };
  }, [layout.compact, theme]);

  const openPr = useCallback(async (row: RadarRow) => {
    setOpenError(null);
    try {
      await openPullRequestUrl(row.url, openExternalUrl);
    } catch {
      setOpenError(`Could not open ${row.repository}#${row.number ?? "PR"}.`);
    }
  }, []);

  const openIssues = useCallback(async (row: RadarRow) => {
    setOpenError(null);
    try {
      for (const issueUrl of row.linkedIssues) {
        await openPullRequestUrl(issueUrl, openExternalUrl);
      }
    } catch {
      setOpenError(`Could not open linked issues for ${row.repository}#${row.number ?? "PR"}.`);
    }
  }, []);

  const copyPrLink = useCallback(async (row: RadarRow) => {
    setOpenError(null);
    setCopied(null);
    try {
      await copyText(row.url);
      setOpenError(null);
      setCopied({ id: row.id });
    } catch {
      setOpenError(`Could not copy the link for ${row.repository}#${row.number ?? "PR"}.`);
    }
  }, []);

  // Opens the PR's workspace on its detail panel, with the agent's chat beside it when given.
  const openInWorkspace = (row: RadarRow, workspaceId: string, agentId?: string) => {
    if (!navigation) return;
    const arranged =
      row.itemKind !== "issue" &&
      workspaceLayout !== undefined &&
      openPrWithAgent(workspaceLayout(workspaceId), row.id, agentId);
    if (agentId && !arranged) navigation.openAgent({ agentId, serverId: host.id });
    else navigation.openWorkspace({ workspaceId, serverId: host.id });
  };

  const renderRow = ({ item }: { item: RadarRow }) => {
    const color = bucketColor(item.bucket, theme.colors);
    const age = formatAge(item.activityAt, now);
    const isStale = Boolean(item.activityAt && now - Date.parse(item.activityAt) >= STALE_AFTER_MS);
    const branchSummary =
      item.headRefName && item.baseRefName ? ` · ${item.headRefName} → ${item.baseRefName}` : "";
    const primaryAgent = item.agents[0];
    const agentAction = agentActionFor(item);
    const askAgent =
      agentAction?.kind === "ask"
        ? item.agents.find(({ id }) => id === agentAction.agentId)
        : undefined;
    // A running agent can take the request into its current turn or after it.
    const askModes: AskMode[] = !askAgent
      ? []
      : askAgent.status === "idle"
        ? ["ask"]
        : ["steer", "queue"];
    const startPending =
      startNewAgentMutation.isPending && startNewAgentMutation.variables?.row.id === item.id;
    const ownershipLabel =
      item.itemKind === "issue"
        ? item.issueRole === "assignee"
          ? "ASSIGNED"
          : item.issueRole === "owner"
            ? "OWNER"
            : "AUTHOR"
        : item.reviewRequestedFromMe
          ? "REVIEW"
          : item.ownership === "mine"
            ? "YOURS"
            : item.ownership === "external"
              ? "EXTERNAL"
              : "SCOPE UNKNOWN";
    const actions = (
      <View style={styles.actions}>
        {item.linkedIssues.length > 0 ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`Open ${item.linkedIssues.length} linked issues for ${item.repository} ${item.number ?? ""}`}
            onPress={() => void openIssues(item)}
            style={({ pressed }) => [styles.action, pressed && styles.refreshPressed]}
          >
            <Text style={styles.actionText}>Open issues ({item.linkedIssues.length})</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Start New Agent for ${item.repository} ${item.number ?? ""}`}
          accessibilityState={{ busy: startPending, disabled: startNewAgentMutation.isPending }}
          disabled={startNewAgentMutation.isPending}
          onPress={() => void handleStartNewAgentPress(item)}
          style={({ pressed }) => [
            styles.action,
            item.hasLocalPlace ? styles.actionStartOrange : styles.actionStartBrown,
            (pressed || startPending) && styles.refreshPressed,
            startNewAgentMutation.isPending && styles.actionDisabled,
          ]}
        >
          <Text style={[styles.actionText, styles.actionStartText]}>
            {startPending ? "Starting…" : "Start New Agent"}
          </Text>
        </Pressable>
        {askModes.map((mode) => {
          const pending =
            agentMutation.isPending &&
            agentMutation.variables?.row.id === item.id &&
            agentMutation.variables.mode === mode;
          return (
            <Pressable
              key={mode}
              accessibilityRole="button"
              accessibilityLabel={`${ASK_LABELS[mode].a11y} ${item.repository} ${item.number ?? ""}`}
              accessibilityState={{ busy: pending, disabled: agentMutation.isPending }}
              disabled={agentMutation.isPending}
              onPress={() => agentMutation.mutate({ row: item, mode })}
              style={({ pressed }) => [
                styles.action,
                styles.actionAgent,
                (pressed || pending) && styles.refreshPressed,
                agentMutation.isPending && styles.actionDisabled,
              ]}
            >
              <Text style={[styles.actionText, styles.actionAgentText]}>
                {pending ? "Sending…" : ASK_LABELS[mode].label}
              </Text>
            </Pressable>
          );
        })}
        {navigation && primaryAgent ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open Existing Agent ${primaryAgent.title}`}
            onPress={() =>
              openInWorkspace(
                item,
                primaryAgent.workspaceId ?? item.workspaceIds[0],
                primaryAgent.id,
              )
            }
            style={({ pressed }) => [styles.action, pressed && styles.refreshPressed]}
          >
            <Text style={styles.actionText}>Open Existing Agent</Text>
          </Pressable>
        ) : null}
        {navigation && !primaryAgent && item.workspaceIds[0] ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open workspace for ${item.repository} ${item.number ?? ""}`}
            onPress={() => openInWorkspace(item, item.workspaceIds[0])}
            style={({ pressed }) => [styles.action, pressed && styles.refreshPressed]}
          >
            <Text style={styles.actionText}>Open workspace</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Copy link to pull request ${item.repository} ${item.number ?? ""}`}
          onPress={() => void copyPrLink(item)}
          style={({ pressed }) => [styles.action, pressed && styles.refreshPressed]}
        >
          <Text style={styles.actionText} accessibilityLiveRegion="polite">
            {copied?.id === item.id ? "Copied" : "Copy link"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${item.itemKind === "issue" ? "issue" : "pull request"} ${item.repository} ${item.number ?? ""}`}
          onPress={() => void openPr(item)}
          style={({ pressed }) => [
            styles.action,
            styles.actionPrimary,
            pressed && styles.refreshPressed,
          ]}
        >
          <Text style={[styles.actionText, styles.actionPrimaryText]}>
            {item.itemKind === "issue" ? "Open Issue" : "Open PR"}
          </Text>
        </Pressable>
      </View>
    );

    return (
      <View style={styles.row}>
        <View style={[styles.rail, { backgroundColor: color }]} />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text style={styles.identifier} numberOfLines={1}>
              <HighlightedText
                text={`${item.repository}${item.number ? ` #${item.number}` : ""}`}
                query={search}
                highlightStyle={styles.highlight}
              />
            </Text>
            <Text style={styles.badge}>{ownershipLabel}</Text>
            <Text style={styles.badge}>{item.cwdTag}</Text>
            {item.isDraft ? <Text style={styles.badge}>DRAFT</Text> : null}
            {item.authorKind === "bot" ? <Text style={styles.badge}>BOT</Text> : null}
            {item.isSecurity ? <Text style={styles.badge}>SECURITY</Text> : null}
            {isStale ? <Text style={styles.badge}>STALE</Text> : null}
          </View>
          <Text style={styles.title} numberOfLines={2} ellipsizeMode="tail">
            <HighlightedText text={item.title} query={search} highlightStyle={styles.highlight} />
          </Text>
          <View style={styles.reasonLine}>
            <View style={[styles.reasonDot, { backgroundColor: color }]} />
            <Text style={styles.reason}>
              <HighlightedText
                text={item.reason}
                query={search}
                highlightStyle={styles.highlight}
              />
            </Text>
          </View>
          <Text style={styles.metadata} numberOfLines={1} ellipsizeMode="middle">
            {item.itemKind === "issue" ? "Open issue" : checkSummary(item)}
            <HighlightedText
              text={branchSummary}
              query={search}
              highlightStyle={styles.highlight}
            />
          </Text>
          <Text style={styles.metadata} numberOfLines={1} ellipsizeMode="tail">
            {item.author ? `${item.author} · ` : ""}
            {agentState(item)}
            {age ? ` · activity ${age} ago` : ""}
            {item.comments > 0 ? ` · ${item.comments} comments` : ""}
          </Text>
          {item.changes.length > 0 ? (
            <Text style={styles.notice} numberOfLines={2}>
              Updated · {item.changes.join(" · ")}
            </Text>
          ) : null}
          {layout.compact ? actions : null}
        </View>
        {layout.compact ? null : actions}
      </View>
    );
  };

  const totalCopy =
    activeTab === "issues"
      ? `${issues.length} open ${issues.length === 1 ? "issue" : "issues"}`
      : `${rows.length} open ${rows.length === 1 ? "pull request" : "pull requests"}; ${rawRows.length} linked to ${data?.workspaceCount ?? 0} workspaces`;
  const emptyCopy =
    activeTab === "issues"
      ? search
        ? "No issues match this search."
        : "No open issues authored by or assigned to you were found."
      : focusedPr
        ? "This pull request is not in the current queue."
        : search
          ? "No pull requests match this search."
          : activeOnly
            ? "No pull requests have a running or initializing agent."
            : savedView
              ? `No pull requests match the ${SAVED_VIEW_TITLES[savedView].toLowerCase()} view.`
              : selected
                ? "No pull requests are in this queue."
                : "No open pull requests are visible to GitHub or linked to a Paseo workspace.";
  const summaryMetrics = [
    { label: "Action now", value: counts["needs-you"] },
    { label: "Ready", value: counts.ready },
    { label: "Handled", value: counts["being-handled"] },
    { label: "Waiting", value: counts.waiting },
    { label: "Updates", value: viewerData?.updates ?? 0 },
    { label: "Agent PRs", value: activeCount },
  ];

  const coverage = viewerCoverage(activeTab, viewerData);
  const header = (
    <View style={styles.header}>
      <View style={styles.signalLine}>
        <View style={styles.signalLabel}>
          <View style={styles.signalDot} />
          <Text style={styles.eyebrow}>PR RADAR · {viewerData?.viewer ?? "GITHUB"}</Text>
        </View>
        <View style={styles.headerActions}>
          {onOpenSettings ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open PR Radar settings"
              onPress={onOpenSettings}
              style={({ pressed }) => [styles.refresh, pressed && styles.refreshPressed]}
            >
              <Text style={styles.refreshText}>Settings</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh pull request status"
            accessibilityState={{ busy: refreshMutation.isPending }}
            disabled={refreshMutation.isPending}
            onPress={() => refreshMutation.mutate()}
            style={({ pressed }) => [
              styles.refresh,
              styles.refreshButton,
              { flexDirection: "row", alignItems: "center", gap: 6 },
              pressed && styles.refreshPressed,
            ]}
          >
            <Text style={styles.refreshText}>
              {refreshMutation.isPending ? "Scanning" : "Refresh"}
            </Text>
            <Shortcut action="refresh" />
          </Pressable>
        </View>
      </View>
      <Text style={styles.heroTitle}>Know what moves next.</Text>
      <Text style={styles.heroDetail}>{totalCopy}</Text>
      <View style={styles.tabBar}>
        <View accessibilityRole="tablist" style={styles.chipRow}>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === "prs" }}
            onPress={() => setActiveTab("prs")}
            style={[styles.chip, activeTab === "prs" && styles.chipActive]}
          >
            <Text style={[styles.chipText, activeTab === "prs" && styles.chipTextActive]}>
              Pull Requests {rows.length}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === "issues" }}
            onPress={() => setActiveTab("issues")}
            style={[styles.chip, activeTab === "issues" && styles.chipActive]}
          >
            <Text style={[styles.chipText, activeTab === "issues" && styles.chipTextActive]}>
              Issues {issues.length}
            </Text>
          </Pressable>
        </View>
        <TextInput
          accessibilityLabel={activeTab === "issues" ? "Filter issues" : "Filter pull requests"}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setSearch}
          placeholder="Filter"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={styles.search}
          value={search}
        />
      </View>
      {activeTab === "prs" && focusedPr ? (
        <Text style={styles.heroDetail}>Focused PR: {focusedPr}</Text>
      ) : null}
      {activeTab === "prs" && data?.truncated ? (
        <Text style={styles.warningText}>{DIRECTORY_PARTIAL}</Text>
      ) : null}
      {activeTab === "prs" && rawRows.length > VIEWER_URL_LIMIT ? (
        <Text style={styles.warningText}>{LOOKUP_CAPPED}</Text>
      ) : null}
      {activeTab === "prs" ? (
        <>
          <View accessibilityRole="summary" style={styles.summary}>
            {summaryMetrics.map(({ label, value }) => (
              <View key={label} style={styles.metric}>
                <Text style={styles.metricValue}>{value}</Text>
                <Text style={styles.metricLabel}>{label}</Text>
              </View>
            ))}
          </View>
          <ScrollView
            accessibilityRole="tablist"
            horizontal
            onFocus={revealFocusedChip}
            showsHorizontalScrollIndicator={false}
            style={styles.chipScroller}
            contentContainerStyle={styles.chipRow}
          >
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{
                selected: selected === null && !activeOnly && !savedView && !focusedPr,
              }}
              onPress={() => setFilter(null)}
              style={[
                styles.chip,
                selected === null && !activeOnly && !savedView && !focusedPr && styles.chipActive,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  selected === null &&
                    !activeOnly &&
                    !savedView &&
                    !focusedPr &&
                    styles.chipTextActive,
                ]}
              >
                All {rows.length}
              </Text>
            </Pressable>
            {BUCKETS.map((bucket) => (
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: selected === bucket }}
                key={bucket}
                onPress={() => setFilter(bucket)}
                style={[styles.chip, selected === bucket && styles.chipActive]}
              >
                <Text style={[styles.chipText, selected === bucket && styles.chipTextActive]}>
                  {BUCKET_TITLES[bucket]} {counts[bucket]}
                </Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: activeOnly }}
              onPress={() => setFilter("active")}
              style={[styles.chip, activeOnly && styles.chipActive]}
            >
              <Text style={[styles.chipText, activeOnly && styles.chipTextActive]}>
                Active agents {activeCount}
              </Text>
            </Pressable>
            {(Object.keys(SAVED_VIEW_TITLES) as SavedView[]).map((view) => (
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: savedView === view }}
                key={view}
                onPress={() => setFilter(view)}
                style={[styles.chip, savedView === view && styles.chipActive]}
              >
                <Text style={[styles.chipText, savedView === view && styles.chipTextActive]}>
                  {SAVED_VIEW_TITLES[view]} {savedViewCounts[view]}
                </Text>
              </Pressable>
            ))}
            {([7, 30, 90] as const).map((days) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: windowDays === days }}
                key={days}
                onPress={() => setWindowDays(days)}
                style={[styles.chip, windowDays === days && styles.chipActive]}
              >
                <Text style={[styles.chipText, windowDays === days && styles.chipTextActive]}>
                  {days}d
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      ) : null}
      <SortControls sortKey={sortKey} onSort={setSortKey} styles={styles} />
      {coverage ? (
        <View style={{ gap: 7 }}>
          <Text style={styles.heroDetail}>{coverage.text}</Text>
          {coverage.showUpdates && viewerData ? (
            <Text style={styles.heroDetail}>
              These are PR state changes detected in the {windowDays}-day view. Marking them seen
              only clears PR Radar badges; it does not change GitHub notifications or pull requests.
            </Text>
          ) : null}
          {coverage.showUpdates && viewerData ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Mark ${viewerData.updates} detected pull request updates as seen`}
              accessibilityState={{ busy: acknowledgeMutation.isPending }}
              disabled={acknowledgeMutation.isPending}
              onPress={() => acknowledgeMutation.mutate()}
              style={({ pressed }) => [styles.refresh, pressed && styles.refreshPressed]}
            >
              <Text style={styles.refreshText}>
                {acknowledgeMutation.isPending
                  ? "Marking…"
                  : `Mark ${viewerData.updates} updates seen`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {actionNotice ? <Text style={styles.notice}>{actionNotice}</Text> : null}
      {openError ? <Text style={styles.error}>{openError}</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error instanceof Error ? error.message : "Could not load the delivery queue."}
        </Text>
      ) : null}
      {viewerError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {`${typeof viewerError === "string" ? viewerError : "GitHub viewer identity is unavailable."} Action buckets are conservative.`}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      style={styles.screen}
      onLayout={(event) => setNarrow(event.nativeEvent.layout.width < NARROW_PANE_WIDTH)}
    >
      <FlatList
        contentContainerStyle={styles.content}
        data={activeTab === "issues" ? sortedIssues : pullRequests}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        ListEmptyComponent={
          isPending ? (
            <ActivityIndicator color={theme.colors.accent} style={styles.spinner} />
          ) : activeTab === "prs" && draftPullRequests.length > 0 ? null : (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>
                {(activeTab === "issues" ? issues.length : rows.length) === 0
                  ? "Clear runway"
                  : "Nothing here"}
              </Text>
              <Text style={styles.emptyDetail}>{emptyCopy}</Text>
            </View>
          )
        }
        ListFooterComponent={
          activeTab === "prs" && draftPullRequests.length > 0 ? (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !dprCollapsed }}
                onPress={() => setDprCollapsed((prev) => !prev)}
                style={styles.dprHeader}
              >
                <Text style={styles.dprHeaderTitle}>
                  Draft PRs (DPRs) · {draftPullRequests.length}
                </Text>
                <Text style={styles.dprHeaderToggle}>{dprCollapsed ? "Show" : "Hide"}</Text>
              </Pressable>
              {!dprCollapsed ? (
                <View>
                  {draftPullRequests.map((item) => (
                    <View key={item.id}>{renderRow({ item })}</View>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null
        }
        renderItem={renderRow}
      />
      <StartAgentModal
        row={modalRow}
        settings={settings}
        theme={theme}
        pending={startNewAgentMutation.isPending}
        error={openError}
        onClose={() => setModalRow(null)}
        onStart={(request) => startNewAgentMutation.mutate(request)}
      />
      {data?.warnings.length ? (
        <View style={styles.warning}>
          <Text style={styles.warningText} numberOfLines={2}>
            {data.warnings.length}{" "}
            {data.warnings.length === 1 ? "workspace has" : "workspaces have"} unavailable pull
            request status. Other results are current.
          </Text>
        </View>
      ) : null}
    </View>
  );
}
