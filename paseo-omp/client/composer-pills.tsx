import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  useAgent,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { ComposerPill, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { type ComposerPillKey, composerPillSettings } from "../shared/composer-pill-settings";
import { listHubProcesses } from "../shared/hub";
import { getOmpSubagentControls, saveOmpBrief } from "../shared/subagents";
import { OMP_ICON } from "./hub-icon";
import { HubPopover } from "./hub-popover";
import { summarizeHubProcesses } from "./hub-status";
import { McpPopover } from "./mcp-popover";
import { MemoryPopover } from "./memory-popover";
import { useOmpBinaryVersion, useOmpProvider } from "./omp-store-state";
import { ompSupportsLocalHandoff } from "./provider-diagnostics-state";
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

/** Saves OMP's local handoff brief through the subagent-control proxy; no model call, session unchanged. */
function BriefPill({ agentId }: PluginComposerPillItemProps) {
  const enabled = usePillEnabled("brief");
  const agent = useAgent(agentId, ({ provider, cwd }) => ({ provider, cwd }));
  const omp = useOmpProvider(agent?.provider);
  const version = useOmpBinaryVersion(omp, agent?.cwd);
  const save = useRpc(saveOmpBrief);
  const toast = useToast();
  const loadControls = useRpc(getOmpSubagentControls);
  // The strip's per-agent status: only an agent the proxy is attached to can save a brief.
  const controls = useQuery({
    queryKey: ["paseo-omp", "subagent-controls", agentId],
    queryFn: () => loadControls({ agentId }),
    enabled: enabled && omp && ompSupportsLocalHandoff(version),
    refetchInterval: CONTROLS_POLL_MS,
  });
  if (
    !enabled ||
    !omp ||
    controls.data?.controls !== "attached" ||
    !ompSupportsLocalHandoff(version)
  )
    return null;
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
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
