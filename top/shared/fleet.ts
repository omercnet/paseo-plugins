import type { Sample, Usage } from "./usage";

export interface HostStatus {
  serverId: string;
  label: string;
  /** Whether the app is connected to the host right now. */
  online: boolean;
}

/** What one plugin instance last read from its own host. */
export interface Reading {
  data?: Usage;
  /** Whether it has answered or failed at least once. */
  isFetched: boolean;
  isError: boolean;
}

export type HostState = "live" | "loading" | "silent" | "offline";

export interface HostReading extends HostStatus {
  state: HostState;
  /** Only while live: an old number for a host that stopped answering would read as current. */
  usage: Usage | null;
}

/**
 * One entry per host the app knows, those that answer first. A connected host nobody reported for is
 * `silent` (Top is missing or older there) once every reading has settled, never shown as idle.
 */
export function hostReadings(
  hosts: readonly HostStatus[],
  readings: readonly Reading[],
): HostReading[] {
  const byHost = new Map(
    readings.flatMap(({ data, isError }) =>
      data?.hostId ? [[data.hostId, isError ? null : data] as const] : [],
    ),
  );
  const pending = readings.some((reading) => !reading.isFetched);
  const entries = hosts.map((host): HostReading => {
    if (!host.online) return { ...host, state: "offline", usage: null };
    const usage = byHost.get(host.serverId) ?? null;
    if (usage) return { ...host, state: "live", usage };
    return {
      ...host,
      state: pending && !byHost.has(host.serverId) ? "loading" : "silent",
      usage: null,
    };
  });
  return [...entries.filter(({ usage }) => usage), ...entries.filter(({ usage }) => !usage)];
}

/** The live host with the highest reading, or `null` when none can give it. */
export function highest(
  entries: readonly HostReading[],
  pick: (sample: Sample) => number | null,
): { label: string; value: number } | null {
  return entries.reduce<{ label: string; value: number } | null>((top, { label, usage }) => {
    const value = usage && pick(usage);
    return value === null || (top && top.value >= value) ? top : { label, value };
  }, null);
}
