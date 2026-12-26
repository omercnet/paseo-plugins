import type { UsageSourceRegistration } from "@getpaseo/plugin/server";
import {
  toneFromUsedPct,
  type UsageWindow,
  windowFromUsedPct,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import type { Sample } from "../shared/usage";

const READINGS = [
  { id: "cpu", label: "CPU", shortLabel: "cpu" },
  { id: "memory", label: "Memory", shortLabel: "mem" },
  { id: "disk", label: "Disk", shortLabel: "disk" },
] as const;

/** One bar per reading the host can give; a reading it cannot give has no bar rather than a false zero. */
export function usageWindows(sample: Sample): UsageWindow[] {
  return READINGS.flatMap(({ id, ...names }) => {
    const percent = sample[id];
    if (percent === null) return [];
    const utilizationPct = Math.round(percent);
    return [
      windowFromUsedPct({ id, ...names, utilizationPct, tone: toneFromUsedPct(utilizationPct) }),
    ];
  });
}

/**
 * The host itself as an entry of Paseo's Usage page, next to the provider quotas. It belongs to no
 * provider, so sessions never discover it, and reading the sampler is free, so the cache is short.
 */
export function hostUsageSource(sample: () => Sample): UsageSourceRegistration {
  return {
    id: "host",
    label: "This host",
    input: z.object({}),
    cacheTtlMs: 10_000,
    discover: async (scope) => (scope.kind === "global" ? [{ key: "host", input: {} }] : []),
    fetch: async () => ({ status: "available", windows: usageWindows(sample()) }),
  };
}
