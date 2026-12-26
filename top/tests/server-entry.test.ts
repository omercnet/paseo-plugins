import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, UsageSourceRegistration } from "@getpaseo/plugin/server";
import { describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { SCAN_EVERY_MS } from "../server/processes";
import { startSampler } from "../server/usage";
import { topSettings } from "../shared/settings";
import { getUsage, type Session } from "../shared/usage";

vi.mock("../server/usage", () => ({ startSampler: vi.fn() }));

const base = {
  cpu: 1,
  memory: 2,
  disk: 3,
  io: 4,
  history: [],
  totalMemory: 8,
  other: { cores: 0, rss: 0 },
};

const session: Session = {
  agentId: "a1",
  title: null,
  workspace: null,
  provider: null,
  cores: 1,
  rss: 1,
  command: "x",
  processes: 1,
  heavy: false,
  history: [],
};

function setup(sessions: Session[] | null, notify = true) {
  const stop = vi.fn();
  vi.mocked(startSampler).mockReturnValue({ usage: () => ({ ...base, sessions }), stop } as never);
  const handle = vi.fn();
  const send = vi.fn().mockResolvedValue({ status: "sent", notificationId: "n1" });
  const values = { ...topSettings.schema.parse({}), notify };
  const registerUsageSource = vi.fn();
  const cleanup = contribute({
    handle,
    registerUsageSource,
    notifications: { send },
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "r1", values }),
      subscribe: () => () => {},
    }),
  } as unknown as PluginServerContext);
  const list = vi.fn();
  const paseo = {
    agents: {
      list: list.mockResolvedValue({
        entries: [
          { agent: { id: "a1", title: "Fix login", workspaceId: "w1", provider: "codex" } },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
    },
    workspaces: {
      list: vi.fn().mockResolvedValue({
        entries: [{ id: "w1", title: null, name: "main" }],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
    },
  } as unknown as PaseoApi;
  const handler = handle.mock.calls[0]?.[1] as (input: object, ctx: { paseo: PaseoApi }) => unknown;
  return { stop, cleanup, call: () => handler({}, { paseo }), list, send, registerUsageSource };
}

describe("server entry", () => {
  it("returns output the RPC contract accepts, with listed sessions, names, and folded-in load", async () => {
    const foreign = { ...session, agentId: "other-daemon", cores: 0.1 + 0.2, rss: 40 };
    const { call } = setup([{ ...session, command: "", heavy: true }, foreign]);
    const output = await call();
    expect(() => getUsage.output.parse(output)).not.toThrow();
  });

  it("lists only sessions of this daemon's agents and counts the rest as other load", async () => {
    const { call } = setup([session, { ...session, agentId: "other-daemon", cores: 4, rss: 40 }]);
    expect(await call()).toMatchObject({
      sessions: [{ agentId: "a1" }],
      other: { cores: 4, rss: 40 },
    });
  });

  it("answers with the sampler's usage and the user's own names on each session", async () => {
    const { call } = setup([session]);
    expect(await call()).toMatchObject({
      cpu: 1,
      sessions: [{ agentId: "a1", title: "Fix login", workspace: "main", provider: "codex" }],
    });
  });

  it("passes an unsupported host through without asking the daemon for names", async () => {
    const { call, list } = setup(null);
    expect(await call()).toMatchObject({ sessions: null });
    expect(list).not.toHaveBeenCalled();
  });

  it("adds the host to Paseo's Usage page, reading the same sampler", async () => {
    const source = setup(null).registerUsageSource.mock.calls[0]?.[0] as UsageSourceRegistration;
    const [account] = await source.discover({ kind: "global" });
    expect(await source.fetch(account?.input)).toMatchObject({
      status: "available",
      windows: [
        { id: "cpu", usedPct: 1 },
        { id: "memory", usedPct: 2 },
        { id: "disk", usedPct: 3 },
      ],
    });
  });

  it("stops the sampler when the plugin is torn down", () => {
    const { cleanup, stop } = setup([]);
    expect(stop).not.toHaveBeenCalled();
    cleanup();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("cancels a daemon read that is still in flight when the plugin is torn down", async () => {
    const { cleanup, call, list } = setup([session]);
    list.mockImplementation(() => new Promise(() => {})); // the daemon never answers
    const answered = call();
    await Promise.resolve();
    const options = list.mock.calls[0]?.[0] as { signal: AbortSignal };
    expect(options.signal.aborted).toBe(false);
    cleanup();
    expect(options.signal.aborted).toBe(true);
    expect(await answered).toMatchObject({ sessions: [], other: { cores: 1, rss: 1 } });
  });

  it("notifies once when one of this daemon's sessions turns heavy, not while it stays heavy", async () => {
    vi.useFakeTimers();
    const foreign = { ...session, agentId: "other-daemon", heavy: true };
    const { call, cleanup, send } = setup([{ ...session, heavy: true }, foreign]);
    await call();
    await vi.advanceTimersByTimeAsync(SCAN_EVERY_MS * 3);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Fix login is heavy",
        open: { type: "agent", agentId: "a1" },
      }),
    );
    cleanup();
    vi.useRealTimers();
  });

  it("sends nothing when notifications are turned off", async () => {
    vi.useFakeTimers();
    const { call, cleanup, send } = setup([{ ...session, heavy: true }], false);
    await call();
    await vi.advanceTimersByTimeAsync(SCAN_EVERY_MS * 2);
    expect(send).not.toHaveBeenCalled();
    cleanup();
    vi.useRealTimers();
  });
});
