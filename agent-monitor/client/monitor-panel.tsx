import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { z } from "zod";
import { AgentMonitor } from "./agent-monitor";
import { useAttentionSummary } from "./monitor-data";
import type { WorkspaceLayoutFor } from "./open-agent";

export const MONITOR_PANEL_ID = "monitor";

/** `view` keys the tab, so a roster and a graph can sit side by side; `bucket` retargets it. */
export const monitorPanelParams = z.object({
  view: z.enum(["roster", "graph", "overview"]).optional(),
  bucket: z.string().optional(),
});

export type MonitorPanelParams = z.output<typeof monitorPanelParams>;

export function monitorPanelIdentity(params: Readonly<MonitorPanelParams>): string {
  return params.view ?? "roster";
}

export function MonitorPanel({
  tab,
  revision,
  params,
  workspaceId,
  ...props
}: PluginWorkspacePanelProps<MonitorPanelParams> & {
  onOpenSettings(): void;
  workspaceLayout: WorkspaceLayoutFor;
}) {
  const { label } = useAttentionSummary();
  const { setTitle } = tab;
  useEffect(() => setTitle(label ? `Agent monitor (${label})` : null), [label, setTitle]);
  // A new revision carries new params; remounting applies them like a fresh open.
  return (
    <AgentMonitor
      key={revision}
      {...props}
      workspaceId={workspaceId}
      bucketParam={params.bucket}
      viewParam={params.view}
    />
  );
}
