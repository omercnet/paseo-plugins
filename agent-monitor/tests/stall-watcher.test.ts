import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { watchStalls } from "../server/stall-watcher";
import { DEFAULT_SETTINGS } from "../shared/monitor-settings";

const MINUTE = 60_000;
type Hook = (payload: unknown, context?: unknown) => Promise<void>;

function setup(values: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const hooks = new Map<string, Hook>();
  const send = vi.fn(async () => ({ status: "sent" as const, notificationId: "n" }));
  const snapshot = { status: "running", updatedAt: "", pendingPermissions: [], title: "Fix bug" };
  const refresh = vi.fn(async () => ({ agent: { ...snapshot } }));
  const server = {
    addHook: (name: string, handler: Hook) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
    notifications: { send },
  } as unknown as PluginServerContext;
  const settings = {
    read: async () => ({
      status: "ready",
      revision: "1",
      values: { ...DEFAULT_SETTINGS, notifyStalled: true, stallMinutes: 10, ...values },
    }),
    subscribe: () => () => {},
  } as never;
  const stop = watchStalls(server, settings);
  const paseo = { agents: { ref: () => ({ refresh }) } };
  const agent = { id: "a1", title: "Fix bug", background: false };
  const startTurn = (at: number) => {
    snapshot.updatedAt = new Date(at).toISOString();
    return hooks.get("agent.turn.before")?.({ agent }, { paseo });
  };
  return { hooks, send, snapshot, refresh, stop, agent, startTurn };
}

describe("watchStalls", () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  test("notifies once, per agent, when a running turn stays quiet", async () => {
    const { send, startTurn } = setup();
    await startTurn(0);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(send).toHaveBeenCalledWith({
      title: "Fix bug",
      body: "No activity for 10 minutes while running",
      key: "stalled:a1",
      open: { type: "agent", agentId: "a1" },
    });
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("pushes the deadline out when the agent showed activity", async () => {
    const { send, snapshot, startTurn } = setup();
    await startTurn(0);
    snapshot.updatedAt = new Date(6 * MINUTE).toISOString();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("stays silent after the turn, with the setting off, or while a permission waits", async () => {
    const ended = setup();
    await ended.startTurn(0);
    await ended.hooks.get("agent.turn.after")?.({ agent: ended.agent });
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(ended.send).not.toHaveBeenCalled();

    const off = setup({ notifyStalled: false });
    await off.startTurn(0);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(off.refresh).not.toHaveBeenCalled();

    const waiting = setup();
    waiting.snapshot.pendingPermissions = [{}] as never;
    await waiting.startTurn(0);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(waiting.send).not.toHaveBeenCalled();
    expect(waiting.refresh).toHaveBeenCalledTimes(3);
  });

  test("drops a check that was still refreshing when the turn ended", async () => {
    const { hooks, send, refresh, agent, startTurn } = setup();
    let release: (value: unknown) => void = () => {};
    refresh.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as never,
    );
    await startTurn(0);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await hooks.get("agent.turn.after")?.({ agent });
    release({
      agent: { status: "running", updatedAt: new Date(0).toISOString(), pendingPermissions: [] },
    });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(send).not.toHaveBeenCalled();
  });
});
