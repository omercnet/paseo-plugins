import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export type GroupingMode = "compact" | "workspace" | "project" | "host" | "provider";
export type AgentSort = "triage" | "updated" | "title";
export type Density = "comfortable" | "compact";
export type DefaultBucket = "all" | "attention" | "running" | "idle" | "closed";
export type OpenAgentIn = "tab" | "beside";

export type MonitorSettings = {
  grouping: GroupingMode;
  floatPinned: boolean;
  agentSort: AgentSort;
  collapseMatchingWorkspace: boolean;
  showDiffStats: boolean;
  colorDiffStats: boolean;
  showPinDots: boolean;
  showModel: boolean;
  showAge: boolean;
  showSubagentCounts: boolean;
  showLastError: boolean;
  showPlacementInCompact: boolean;
  density: Density;
  defaultBucket: DefaultBucket;
  hideClosedUnlessFiltered: boolean;
  /** "beside" opens an agent in its workspace's side pane through the workspace layout. */
  openAgentIn: OpenAgentIn;
  /** Allow and Deny on a pending tool permission, straight from the roster row. */
  permissionActions: boolean;
  /** Minutes without activity before a running agent reads as quiet; 0 turns it off. */
  stallMinutes: number;
  /** Notify from the host when a running agent goes quiet for `stallMinutes`. */
  notifyStalled: boolean;
};

export const DEFAULT_SETTINGS: MonitorSettings = {
  grouping: "project",
  floatPinned: true,
  agentSort: "triage",
  collapseMatchingWorkspace: true,
  showDiffStats: true,
  colorDiffStats: true,
  showPinDots: true,
  showModel: true,
  showAge: true,
  showSubagentCounts: true,
  showLastError: true,
  showPlacementInCompact: true,
  density: "comfortable",
  defaultBucket: "all",
  hideClosedUnlessFiltered: false,
  openAgentIn: "tab",
  permissionActions: false,
  stallMinutes: 30,
  notifyStalled: false,
};

export const monitorSettingsSchema = z.object({
  grouping: z
    .enum(["compact", "workspace", "project", "host", "provider"])
    .default(DEFAULT_SETTINGS.grouping),
  floatPinned: z.boolean().default(DEFAULT_SETTINGS.floatPinned),
  agentSort: z.enum(["triage", "updated", "title"]).default(DEFAULT_SETTINGS.agentSort),
  collapseMatchingWorkspace: z.boolean().default(DEFAULT_SETTINGS.collapseMatchingWorkspace),
  showDiffStats: z.boolean().default(DEFAULT_SETTINGS.showDiffStats),
  colorDiffStats: z.boolean().default(DEFAULT_SETTINGS.colorDiffStats),
  showPinDots: z.boolean().default(DEFAULT_SETTINGS.showPinDots),
  showModel: z.boolean().default(DEFAULT_SETTINGS.showModel),
  showAge: z.boolean().default(DEFAULT_SETTINGS.showAge),
  showSubagentCounts: z.boolean().default(DEFAULT_SETTINGS.showSubagentCounts),
  showLastError: z.boolean().default(DEFAULT_SETTINGS.showLastError),
  showPlacementInCompact: z.boolean().default(DEFAULT_SETTINGS.showPlacementInCompact),
  density: z.enum(["comfortable", "compact"]).default(DEFAULT_SETTINGS.density),
  defaultBucket: z
    .enum(["all", "attention", "running", "idle", "closed"])
    .default(DEFAULT_SETTINGS.defaultBucket),
  hideClosedUnlessFiltered: z.boolean().default(DEFAULT_SETTINGS.hideClosedUnlessFiltered),
  openAgentIn: z.enum(["tab", "beside"]).default(DEFAULT_SETTINGS.openAgentIn),
  permissionActions: z.boolean().default(DEFAULT_SETTINGS.permissionActions),
  stallMinutes: z.number().int().min(0).max(1440).default(DEFAULT_SETTINGS.stallMinutes),
  notifyStalled: z.boolean().default(DEFAULT_SETTINGS.notifyStalled),
});

export const monitorSettings = defineSettings({
  id: "monitor",
  scope: "host",
  version: 1,
  schema: monitorSettingsSchema,
});

export const GROUPING_OPTIONS: readonly { id: GroupingMode; label: string; hint: string }[] = [
  { id: "compact", label: "Compact", hint: "Flat agent list, original triage feel" },
  { id: "workspace", label: "Workspace", hint: "Group by workspace" },
  { id: "project", label: "Project", hint: "Project → workspace hierarchy" },
  { id: "host", label: "Host", hint: "Group by the daemon each agent runs on" },
  { id: "provider", label: "Type", hint: "Group by agent provider" },
];

export const SORT_OPTIONS: readonly { id: AgentSort; label: string }[] = [
  { id: "triage", label: "Triage" },
  { id: "updated", label: "Recently updated" },
  { id: "title", label: "Title A–Z" },
];

export const DENSITY_OPTIONS: readonly { id: Density; label: string }[] = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
];

export const DEFAULT_BUCKET_OPTIONS: readonly { id: DefaultBucket; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Attention" },
  { id: "running", label: "Running" },
  { id: "idle", label: "Idle" },
  { id: "closed", label: "Closed" },
];

export const OPEN_AGENT_OPTIONS: readonly { id: OpenAgentIn; label: string }[] = [
  { id: "tab", label: "Its own tab" },
  { id: "beside", label: "Side pane" },
];

export const STALL_OPTIONS: readonly { id: number; label: string }[] = [
  { id: 0, label: "Off" },
  { id: 10, label: "10 minutes" },
  { id: 30, label: "30 minutes" },
  { id: 60, label: "1 hour" },
];

/**
 * When a running agent counts as quiet: its last activity (`updatedAt`, which the host bumps on
 * every stream event) plus `minutes`. Null when the check is off, the agent is not running, or it
 * is waiting on a permission, which Paseo already reports as attention.
 */
export function stalledAt(
  agent: { status: string; updatedAt: string; pendingPermissions: readonly unknown[] },
  minutes: number,
): number | null {
  if (minutes <= 0 || agent.status !== "running" || agent.pendingPermissions.length > 0) {
    return null;
  }
  const since = Date.parse(agent.updatedAt);
  return Number.isNaN(since) ? null : since + minutes * 60_000;
}

export function initialBucket(settings: MonitorSettings): Exclude<DefaultBucket, "all"> | null {
  return settings.defaultBucket === "all" ? null : settings.defaultBucket;
}
