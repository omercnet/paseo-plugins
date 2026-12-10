import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import { BUCKETS, type RadarBucket, type RadarRow } from "./radar";

export function bucketColor(bucket: RadarBucket, colors: PluginHostProps["theme"]["colors"]) {
  if (bucket === "needs-you") return colors.statusDanger;
  if (bucket === "ready") return colors.statusSuccess;
  if (bucket === "being-handled") return colors.accent;
  return colors.statusWarning;
}

export const BUCKET_TONES: Record<RadarBucket, WorkspaceRowBadgeTone> = {
  "needs-you": "danger",
  ready: "success",
  "being-handled": "info",
  waiting: "muted",
};

/** The next (step 1) or previous (-1) id after `current`, wrapping; the first or last when unset. */
export function stepFocus(ids: readonly string[], current: string | null, step: 1 | -1) {
  if (!ids.length) return null;
  const index = current ? ids.indexOf(current) : -1;
  if (index < 0) return step > 0 ? ids[0] : ids[ids.length - 1];
  return ids[(index + step + ids.length) % ids.length];
}

export type RadarFilter = RadarBucket | "active" | "security" | "updated" | "stale" | "automation";
const FILTERS: readonly string[] = [
  ...BUCKETS,
  "active",
  "security",
  "updated",
  "stale",
  "automation",
];

export function parseRadarParams(params: Record<string, string>) {
  return {
    filter: FILTERS.includes(params.filter) ? (params.filter as RadarFilter) : null,
    pr: params.pr?.toLowerCase() || null,
  };
}

export const VIEWER_URL_LIMIT = 200;
export const DIRECTORY_PARTIAL = "Directory pagination limit reached; results are partial.";
export const LOOKUP_CAPPED = "Viewer lookup is limited to 200 linked pull requests.";

/** Reasons the queue may be incomplete. Any entry makes the sidebar count a lower bound ("N+"). */
export function radarWarnings(input: {
  directoryError: boolean;
  directoryTruncated: boolean;
  workspaceWarnings: number;
  viewerKnown: boolean;
  viewerTruncated: boolean;
  urlCount: number;
}) {
  const warnings: string[] = [];
  if (input.directoryError) warnings.push("Could not load the delivery queue.");
  if (input.directoryTruncated) warnings.push(DIRECTORY_PARTIAL);
  if (input.workspaceWarnings > 0)
    warnings.push("Some workspaces have unavailable pull request status.");
  if (!input.viewerKnown)
    warnings.push("GitHub viewer identity is unavailable. Action buckets are conservative.");
  if (input.urlCount > VIEWER_URL_LIMIT) warnings.push(LOOKUP_CAPPED);
  if (input.viewerTruncated) warnings.push("Results reached the 100-item inbox cap.");
  return warnings;
}

export function needsYouSummary(
  rows: readonly RadarRow[],
  loading: boolean,
  warnings: readonly string[],
) {
  const items = rows.filter((row) => row.bucket === "needs-you");
  return { items, label: loading ? "…" : `${items.length}${warnings.length ? "+" : ""}` };
}

export const INBOX_CAP_NOTE = "Results reached the 100-item inbox cap.";

/**
 * The completeness note under the controls. It shows on both tabs, so a failed issue search or a
 * capped result list is never read as "nothing here"; the update controls stay PR-only.
 */
export function viewerCoverage(
  tab: "prs" | "issues",
  viewerData: { coverageNote: string; truncated: boolean; updates: number } | null | undefined,
) {
  if (!viewerData) return null;
  const text = `${viewerData.coverageNote}${viewerData.truncated ? ` ${INBOX_CAP_NOTE}` : ""}`;
  return { text, showUpdates: tab === "prs" && viewerData.updates > 0 };
}

/** Screen readers get the picked option from its state, not only from the accent colour. */
export function pickerOptionAccessibility(selected: boolean) {
  return { accessibilityRole: "button" as const, accessibilityState: { selected } };
}
