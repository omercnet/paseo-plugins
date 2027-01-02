import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useAgent,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  ComposerPill,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type ComposerPillKey, composerPillSettings } from "../shared/composer-pill-settings";
import { controlOmpGoal, type OmpGoalState } from "../shared/goal";
import { listHubProcesses } from "../shared/hub";
import { controlOmpLoop, isOmpLoopMessage, OMP_LOOP_MAX_ITERATIONS } from "../shared/loop";
import type { OmpVersion } from "../shared/provider-diagnostics";
import {
  getOmpSessionCapabilities,
  getOmpSubagentControls,
  type OmpSessionCapabilities,
  saveOmpBrief,
  setOmpPlanMode,
} from "../shared/subagents";
import { OMP_ICON } from "./hub-icon";
import { HubPopover } from "./hub-popover";
import { summarizeHubProcesses } from "./hub-status";
import { McpPopover } from "./mcp-popover";
import { MemoryPopover } from "./memory-popover";
import { useOmpBinaryVersion, useOmpProvider } from "./omp-store-state";
import { PopoverFrame } from "./popover-frame";
import {
  ompSupportsGoal,
  ompSupportsLocalHandoff,
  ompSupportsLoop,
  ompSupportsSessionState,
} from "./provider-diagnostics-state";
import { quotaProviderIcon } from "./provider-icon";
import { QuotaPopover, useAgentQuotas } from "./quota-popover";
import { quotaSeverityForProvider, quotaSummaryForProvider } from "./quota-state";
import { subagentRequestError } from "./subagents-state";

const HUB_POLL_MS = 4_000;
const CONTROLS_POLL_MS = 5_000;

function usePillEnabled(key: ComposerPillKey): boolean {
  const settings = useSettings(composerPillSettings);
  return settings.status === "ready" && settings.values[key];
}

function McpPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("mcp");
  const provider = useAgent(agentId, (agent) => agent.provider);
  const omp = useOmpProvider(provider);
  if (!enabled || !omp) return null;
  return (
    <ComposerPill
      icon="Plug"
      label="MCP"
      title="Manage OMP MCP servers"
      onPress={() => openPopover(McpPopover)}
    />
  );
}

/**
 * True for an OMP agent on a version that supports the surface and that the subagent-control proxy
 * is attached to: the strip's per-agent status, since only an attached agent takes proxy commands.
 */
function useAttachedOmp(
  agentId: string,
  enabled: boolean,
  supports: (version: OmpVersion | null | undefined) => boolean,
): boolean {
  const agent = useAgent(agentId, ({ provider, cwd }) => ({ provider, cwd }));
  const omp = useOmpProvider(agent?.provider);
  const version = useOmpBinaryVersion(omp, agent?.cwd);
  const loadControls = useRpc(getOmpSubagentControls);
  const supported = enabled && omp !== undefined && supports(version);
  const controls = useQuery({
    queryKey: ["paseo-omp", "subagent-controls", agentId],
    queryFn: () => loadControls({ agentId }),
    enabled: supported,
    refetchInterval: CONTROLS_POLL_MS,
  });
  return supported && controls.data?.controls === "attached";
}

/** Saves OMP's local handoff brief through the subagent-control proxy; no model call, session unchanged. */
function BriefPill({ agentId }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("brief");
  const attached = useAttachedOmp(agentId, enabled, ompSupportsLocalHandoff);
  const save = useRpc(saveOmpBrief);
  const toast = useToast();
  if (!attached) return null;
  return (
    <ComposerPill
      icon="FileText"
      label="Brief"
      title="Save a continuation brief of this session. No model call; the session is unchanged."
      onPress={async () => {
        try {
          const { savedPath } = await save({ agentId });
          if (savedPath) toast.show(`Brief saved to ${savedPath}`, { variant: "success" });
          else toast.show("No brief saved: the session has no recorded task yet.");
        } catch (cause) {
          toast.error(subagentRequestError(cause));
        }
      }}
    />
  );
}

/**
 * The agent's OMP session capabilities, polled while the proxy is attached; undefined until read
 * and while detached, since the query keeps its last answer after it stops fetching.
 */
function useSessionCapabilities(agentId: string, enabled: boolean) {
  const attached = useAttachedOmp(agentId, enabled, ompSupportsSessionState);
  const load = useRpc(getOmpSessionCapabilities);
  const query = useQuery({
    queryKey: ["paseo-omp", "session-capabilities", agentId],
    queryFn: () => load({ agentId }),
    enabled: attached,
    refetchInterval: CONTROLS_POLL_MS,
  });
  return { data: attached && !query.isError ? query.data : undefined, refetch: query.refetch };
}

function sessionCapabilityLabels(capabilities: OmpSessionCapabilities): string[] {
  const labels: string[] = [];
  if (capabilities.planMode) labels.push("Plan");
  if (capabilities.advisorsEnabled) {
    labels.push(capabilities.advisors > 0 ? `Advisors ${capabilities.advisors}` : "Advisors");
    if (capabilities.advisorReviewing) labels.push("reviewing");
  }
  if (capabilities.extendedContext) labels.push("Extended context");
  return labels;
}

/** Read-only status, with loop and goal controls only where OMP and this agent support them. */
function SessionPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("session");
  const capabilities = useSessionCapabilities(agentId, enabled).data;
  const loopAttached = useAttachedOmp(agentId, enabled, ompSupportsLoop);
  const goalAttached = useAttachedOmp(agentId, enabled, ompSupportsGoal);
  if (!enabled || !capabilities) return null;
  const labels = sessionCapabilityLabels(capabilities);
  const hasLoop = loopAttached && capabilities.loop !== undefined;
  const goal = goalAttached ? capabilities.goal : null;
  if (hasLoop) labels.push(`Loop: ${capabilities.loop?.state ?? "off"}`);
  if (goal) labels.push(`Goal: ${goal.goal.status}`);
  if (labels.length === 0) return null;
  const controls = hasLoop || goal;
  return (
    <ComposerPill
      icon="Layers"
      label={labels.join(", ")}
      title={
        controls
          ? "OMP session status, loop and goal controls"
          : "OMP session capabilities that are on. Change them in OMP."
      }
      onPress={() => {
        if (controls) openPopover(SessionPopover);
      }}
    />
  );
}

const GOAL_DONE = { pause: "Goal paused", resume: "Goal resumed", drop: "Goal dropped" } as const;

function formatGoalUsage(goal: OmpGoalState["goal"]): string {
  const used = goal.tokensUsed.toLocaleString();
  const tokens =
    goal.tokenBudget === undefined
      ? `${used} tokens`
      : `${used} of ${goal.tokenBudget.toLocaleString()} tokens`;
  return `${tokens}, ${Math.round(goal.timeUsedSeconds)}s`;
}

/**
 * The session's goal and the controls OMP's `/goal` accepts without free text: pause, resume and
 * drop. Starting or rewording a goal stays in the composer, where the user's text belongs.
 */
export function GoalControls({
  agentId,
  goal,
  theme,
  refetch,
}: {
  agentId: string;
  goal: OmpGoalState;
  theme: PluginComposerPillPopoverProps["theme"];
  refetch: () => Promise<unknown>;
}) {
  const control = useRpc(controlOmpGoal);
  const toast = useToast();
  const pending = useRef(false);
  const change = useMutation({
    mutationFn: control,
    onSuccess: (result, input) => {
      const { goal: after } = result;
      const confirmed =
        input.action === "drop"
          ? after === null
          : after?.goal.status === (input.action === "pause" ? "paused" : "active");
      if (confirmed) toast.show(GOAL_DONE[input.action], { variant: "success" });
      else toast.error("OMP left the goal unchanged");
    },
    onError: (cause) => toast.error(subagentRequestError(cause)),
    onSettled: async () => {
      await refetch();
    },
  });
  const run = async (action: "pause" | "resume" | "drop") => {
    if (pending.current) return;
    pending.current = true;
    try {
      await change.mutateAsync({ agentId, action });
    } catch {
      // The mutation's onError owns the user-visible error.
    } finally {
      pending.current = false;
    }
  };
  const muted = { color: theme.colors.foregroundMuted };
  const { status, objective } = goal.goal;
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.colors.foreground }}>Goal: {status}</Text>
      <Text selectable style={muted}>
        {objective}
      </Text>
      <Text style={muted}>{formatGoalUsage(goal.goal)}</Text>
      <SettingsCard>
        {status === "active" && (
          <SettingsAction
            label="Pause goal"
            actionLabel="Pause"
            disabled={change.isPending}
            onPress={() => {
              void run("pause");
            }}
          />
        )}
        {status === "paused" && (
          <SettingsAction
            label="Resume goal"
            actionLabel="Resume"
            disabled={change.isPending}
            onPress={() => {
              void run("resume");
            }}
          />
        )}
        <SettingsAction
          label="Drop goal"
          actionLabel="Drop"
          disabled={change.isPending}
          onPress={() => {
            void run("drop");
          }}
        />
      </SettingsCard>
    </View>
  );
}

export function SessionPopover({ agentId, theme, layout }: PluginComposerPillPopoverProps) {
  const enabled = usePillEnabled("session");
  const attached = useAttachedOmp(agentId, enabled, ompSupportsLoop);
  const goalAttached = useAttachedOmp(agentId, enabled, ompSupportsGoal);
  const capabilities = useSessionCapabilities(agentId, attached);
  const control = useRpc(controlOmpLoop);
  const toast = useToast();
  const [iterations, setIterations] = useState("10");
  const pending = useRef(false);
  const change = useMutation({
    mutationFn: control,
    onSuccess: (result, input) => {
      const confirmed = input.action === "stop" ? result.loop === null : result.loop !== null;
      if (confirmed)
        toast.show(input.action === "stop" ? "Loop stopped" : "Loop armed for the next prompt", {
          variant: "success",
        });
      else toast.error("OMP left loop mode unchanged");
    },
    onError: (cause) => toast.error(subagentRequestError(cause)),
    onSettled: async () => {
      await capabilities.refetch();
    },
  });
  const loop = attached ? capabilities.data?.loop : undefined;
  const goal = goalAttached ? capabilities.data?.goal : undefined;
  const run = async (action: "start" | "stop") => {
    if (pending.current || loop === undefined) return;
    if (
      action === "start" &&
      (loop !== null || !isOmpLoopMessage(`/loop ${iterations}`, OMP_LOOP_MAX_ITERATIONS))
    )
      return;
    pending.current = true;
    try {
      await change.mutateAsync(
        action === "stop"
          ? { agentId, action }
          : { agentId, action, iterations: Number(iterations) },
      );
    } catch {
      // The mutation's onError owns the user-visible error.
    } finally {
      pending.current = false;
    }
  };
  const muted = { color: theme.colors.foregroundMuted };
  const limit = loop?.limit;
  let budget = "No limit";
  if (limit?.kind === "iterations")
    budget = `${limit.remaining} of ${limit.initial} iterations remaining`;
  if (limit?.kind === "duration")
    budget = `${limit.durationMs / 1000}s limit; deadline ${new Date(limit.deadlineMs).toLocaleString()}`;
  return (
    <PopoverFrame compact={layout.compact}>
      <View style={{ gap: 12 }}>
        <Text style={{ color: theme.colors.foreground }}>
          Loop: {loop?.state ?? (loop === null ? "off" : "unavailable")}
        </Text>
        {loop && <Text style={muted}>{budget}</Text>}
        {loop?.condition && (
          <Text selectable style={muted}>
            {loop.condition.until ? "Until" : "While"}: {loop.condition.command}
          </Text>
        )}
        {loop === null && (
          <SettingsCard>
            <SettingsInput
              label="Iteration limit"
              hint={`1-${OMP_LOOP_MAX_ITERATIONS}. Applies to the next prompt`}
              initialValue={iterations}
              onChangeText={setIterations}
            />
            <SettingsAction
              label="Arm bounded loop"
              actionLabel={change.isPending ? "Starting..." : "Start"}
              disabled={
                change.isPending ||
                !isOmpLoopMessage(`/loop ${iterations}`, OMP_LOOP_MAX_ITERATIONS)
              }
              onPress={() => {
                void run("start");
              }}
            />
          </SettingsCard>
        )}
        {loop && (
          <SettingsCard>
            <SettingsAction
              label="End loop mode"
              actionLabel={change.isPending ? "Stopping..." : "Stop"}
              disabled={change.isPending}
              onPress={() => {
                void run("stop");
              }}
            />
          </SettingsCard>
        )}
        <Text style={muted}>
          Limits can only be set while off. Stop prevents repeats; it does not abort the current
          turn. Reset mode is unsupported.
        </Text>
        {goal && (
          <GoalControls
            agentId={agentId}
            goal={goal}
            theme={theme}
            refetch={capabilities.refetch}
          />
        )}
      </View>
    </PopoverFrame>
  );
}

/** Switches OMP's plan mode with `/plan on|off`. Paseo still shows and answers the plan approval. */
function PlanPill({ agentId }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("plan");
  const capabilities = useSessionCapabilities(agentId, enabled);
  const setPlanMode = useRpc(setOmpPlanMode);
  const toast = useToast();
  const pending = useRef(false);
  if (!enabled || !capabilities.data) return null;
  const planMode = capabilities.data.planMode;
  return (
    <ComposerPill
      icon="ListChecks"
      label={planMode ? "Plan: on" : "Plan: off"}
      title={planMode ? "Turn OMP plan mode off" : "Turn OMP plan mode on"}
      onPress={async () => {
        // A press while the last one is in flight would send the same prompt twice.
        if (pending.current) return;
        pending.current = true;
        try {
          const result = await setPlanMode({ agentId, enabled: !planMode });
          if (result.planMode === planMode)
            toast.show(
              "OMP left plan mode unchanged. It may be disabled in OMP settings or blocked by another mode.",
            );
        } catch (cause) {
          toast.error(subagentRequestError(cause));
        }
        try {
          await capabilities.refetch();
        } finally {
          pending.current = false;
        }
      }}
    />
  );
}

function HubPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("hub");
  const cwd = useAgent(agentId, (agent) => agent.cwd) ?? "";
  const load = useRpc(listHubProcesses);
  // Shares the popover's query, so an open popover and the pill poll once.
  const processes = useQuery({
    queryKey: ["paseo-omp", "processes", cwd],
    queryFn: () => load({ cwd }),
    enabled: enabled && cwd.length > 0,
    refetchInterval: HUB_POLL_MS,
  });
  const summary = summarizeHubProcesses(processes.data?.processes ?? []);
  if (!enabled || !summary.visible) return null;
  return (
    <ComposerPill
      icon={OMP_ICON}
      label={summary.label}
      title="Hub processes"
      onPress={() => openPopover(HubPopover)}
    />
  );
}

function MemoryPill({ openPopover }: PluginComposerPillItemProps) {
  if (!usePillEnabled("memory")) return null;
  return (
    <ComposerPill
      icon="Brain"
      label="Memory"
      title="Local memory"
      onPress={() => openPopover(MemoryPopover)}
    />
  );
}

function QuotaPill({ agentId, theme, openPopover }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("quota");
  const { omp, currentProvider, quotas } = useAgentQuotas(agentId, enabled);
  const rows = quotas.data?.quotas ?? [];
  const severity = quotaSeverityForProvider(rows, currentProvider, true);
  const icon = useMemo(
    () => quotaProviderIcon(currentProvider, severity, theme.colors),
    [currentProvider, severity, theme.colors],
  );
  // The quota cache is shared across agents, so a non-OMP agent could read another agent's rows.
  if (!enabled || !omp || !quotas.data) return null;
  const summary = quotaSummaryForProvider(rows, currentProvider, true);
  if (!summary.visible) return null;
  return (
    <ComposerPill
      icon={icon}
      label={summary.label}
      title="OMP account quotas, last recorded locally. Paseo's Usage view shows live quota."
      onPress={() => openPopover(QuotaPopover)}
    />
  );
}

/** Composer pills, each shown when its preference is on and it has something to show. */
export function registerComposerPills(
  client: Pick<PluginClientContext, "addComposerPillItem">,
): () => void {
  const removers = [
    client.addComposerPillItem({ id: "mcp", title: "OMP MCP servers", Component: McpPill }),
    client.addComposerPillItem({ id: "hub", title: "Hub processes", Component: HubPill }),
    client.addComposerPillItem({ id: "memory", title: "Local memory", Component: MemoryPill }),
    client.addComposerPillItem({ id: "quota", title: "OMP quotas", Component: QuotaPill }),
    client.addComposerPillItem({ id: "brief", title: "OMP brief", Component: BriefPill }),
    client.addComposerPillItem({ id: "session", title: "OMP session", Component: SessionPill }),
    client.addComposerPillItem({ id: "plan", title: "OMP plan mode", Component: PlanPill }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
