import { useHosts } from "@getpaseo/plugin/client";
import { useQueries } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";
import { ANSWER_MS, joinFleet, useFleet } from "../client/fleet";
import { type HostStatus, highest, hostReadings, type Reading } from "../shared/fleet";
import type { Usage } from "../shared/usage";

vi.mock("@getpaseo/plugin/client", () => ({ useRpc: vi.fn(), useHosts: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn(), useQueries: vi.fn() }));
vi.mock("react", () => ({ useSyncExternalStore: vi.fn((_subscribe, read) => read()) }));

const usage = (hostId: string | undefined, cpu: number | null = 10): Usage => ({
  hostId,
  cpu,
  memory: 20,
  disk: 30,
  io: 0,
  history: [],
  totalMemory: 1,
  sessions: [],
  other: { cores: 0, rss: 0 },
});
const host = (serverId: string, online = true): HostStatus => ({
  serverId,
  label: serverId,
  online,
});
const read = (data?: Usage, rest: Partial<Reading> = {}): Reading => ({
  data,
  isFetched: true,
  isError: false,
  ...rest,
});
const states = (hosts: HostStatus[], readings: Reading[]) =>
  hostReadings(hosts, readings).map(({ serverId, state }) => `${serverId}:${state}`);

describe("hostReadings", () => {
  it("matches each reading to its host by id, and lists the hosts that answer first", () => {
    const entries = hostReadings(
      [host("a", false), host("b"), host("c")],
      [read(usage("c", 3)), read(usage("b", 2))],
    );
    expect(entries.map(({ serverId, usage }) => [serverId, usage?.cpu])).toEqual([
      ["b", 2],
      ["c", 3],
      ["a", undefined],
    ]);
  });

  it("never shows the last numbers of a host that disconnected or stopped answering", () => {
    expect(
      states(
        [host("a", false), host("b")],
        [read(usage("a")), read(usage("b"), { isError: true })],
      ),
    ).toEqual(["a:offline", "b:silent"]);
  });

  it("calls a host silent only once nothing is still loading", () => {
    expect(states([host("a")], [read(undefined, { isFetched: false })])).toEqual(["a:loading"]);
    expect(states([host("a")], [read(usage(undefined))])).toEqual(["a:silent"]);
    expect(states([host("a")], [read(undefined, { isError: true })])).toEqual(["a:silent"]);
  });
});

describe("highest", () => {
  it("names the host with the highest reading, skipping those that cannot give it", () => {
    const entries = hostReadings(
      [host("a"), host("b"), host("c")],
      [read(usage("a", null)), read(usage("b", 40)), read(usage("c", 0))],
    );
    expect(highest(entries, ({ cpu }) => cpu)).toEqual({ label: "b", value: 40 });
    expect(highest([], ({ cpu }) => cpu)).toBeNull();
  });
});

describe("joinFleet", () => {
  interface Query {
    queryKey: unknown[];
    queryFn: () => Promise<Usage>;
  }
  const polled = () =>
    (vi.mocked(useQueries).mock.lastCall as unknown as [{ queries: Query[] }])[0].queries;

  it("lets one screen read every instance, until the instance leaves", async () => {
    vi.mocked(useHosts).mockReturnValue([
      { serverId: "a", label: "A", status: "online" },
      { serverId: "b", label: "B", status: "offline" },
    ]);
    vi.mocked(useQueries).mockReturnValue([read(usage("a"))] as never);
    const leave = [joinFleet(async () => usage("a")), joinFleet(async () => usage("b"))];
    expect(useFleet().map(({ label, state }) => [label, state])).toEqual([
      ["A", "live"],
      ["B", "offline"],
    ]);
    const queries = polled();
    expect(await Promise.all(queries.map(({ queryFn }) => queryFn()))).toMatchObject([
      { hostId: "a" },
      { hostId: "b" },
    ]);
    expect(new Set(queries.map(({ queryKey }) => queryKey.join())).size).toBe(2);

    leave[0]?.();
    useFleet();
    expect(polled()).toHaveLength(1);
    leave[1]?.();
  });

  it("fails the read of a host that hangs, so its last numbers do not stay live", async () => {
    vi.useFakeTimers();
    const leave = joinFleet(() => new Promise(() => undefined));
    try {
      useFleet();
      const settled = vi.fn();
      const reading = polled()[0]?.queryFn().catch(settled);
      await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await reading;
      expect(settled).toHaveBeenCalledOnce();
    } finally {
      leave();
      vi.useRealTimers();
    }
  });

  it("leaves no timer behind once the host answers", async () => {
    vi.useFakeTimers();
    const leave = joinFleet(async () => usage("a"));
    try {
      useFleet();
      await polled()[0]?.queryFn();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      leave();
      vi.useRealTimers();
    }
  });

  it("tells an open screen when a host joins or leaves", () => {
    useFleet();
    const subscribe = vi.mocked(useSyncExternalStore).mock.lastCall?.[0];
    const changed = vi.fn();
    const unsubscribe = subscribe?.(changed);
    const leave = joinFleet(async () => usage("a"));
    expect(changed).toHaveBeenCalledTimes(1);
    leave();
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe?.();
    joinFleet(async () => usage("a"))();
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
