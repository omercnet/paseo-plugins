import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { describe, expect, test, vi } from "vitest";
import { registerCrewNotifications } from "../server/notify";
import type { agentCrewSettingsSchema } from "../shared/settings";

function setup(notifyCrew: boolean) {
  const hooks = new Map<string, (payload: unknown) => Promise<void>>();
  const send = vi.fn(async () => ({ status: "sent" as const, notificationId: "n" }));
  const server = {
    addHook: (name: string, handler: (payload: unknown) => Promise<void>) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
    notifications: { send },
  } as unknown as PluginServerContext;
  const settings = {
    read: async () => ({
      status: "ready",
      revision: "1",
      values: { autoOpenExplorer: false, notifyCrew },
    }),
  } as unknown as PluginSettings<typeof agentCrewSettingsSchema>;
  const cleanup = registerCrewNotifications(server, settings);
  return { hooks, send, cleanup };
}

// Lets the unawaited hook work (settings read, send) run to completion without real timers.
async function flush() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

const child = { id: "c1", parentAgentId: "p1", background: false, title: "Fix tests" };

describe("crew notifications", () => {
  test("notifies for a subagent permission request and failed turn when enabled", async () => {
    const { hooks, send, cleanup } = setup(true);
    await hooks.get("agent.permission.before")?.({
      agent: child,
      request: { id: "r1", name: "Bash", title: "Run bun test" },
    });
    await flush();
    await hooks.get("agent.turn.after")?.({
      agent: child,
      turnId: "t1",
      outcome: { kind: "failed", error: { message: "Out of credits" } },
    });
    await hooks.get("agent.turn.after")?.({
      agent: child,
      turnId: "t2",
      outcome: { kind: "completed" },
    });
    expect(send.mock.calls).toEqual([
      [
        {
          title: "Fix tests needs you",
          body: "Run bun test",
          key: "permission:r1",
          open: { type: "agent", agentId: "c1" },
        },
      ],
      [
        {
          title: "Fix tests failed",
          body: "Out of credits",
          key: "failed:t1",
          open: { type: "agent", agentId: "c1" },
        },
      ],
    ]);
    cleanup();
    expect(hooks.size).toBe(0);
  });

  test("stays quiet when disabled, for root agents, and for background helpers", async () => {
    const request = { id: "r1", name: "Bash" };
    const off = setup(false);
    await off.hooks.get("agent.permission.before")?.({ agent: child, request });
    const on = setup(true);
    await on.hooks.get("agent.permission.before")?.({
      agent: { ...child, parentAgentId: null },
      request,
    });
    await on.hooks.get("agent.permission.before")?.({
      agent: { ...child, background: true },
      request,
    });
    await flush();
    expect(off.send).not.toHaveBeenCalled();
    expect(on.send).not.toHaveBeenCalled();
  });

  test("keys repeat failures without a turn id separately so Paseo does not dedupe them", async () => {
    vi.useFakeTimers();
    try {
      const { hooks, send } = setup(true);
      const failed = { kind: "failed", error: { message: "boom" } };
      await hooks.get("agent.turn.after")?.({ agent: child, turnId: null, outcome: failed });
      vi.advanceTimersByTime(5);
      await hooks.get("agent.turn.after")?.({ agent: child, turnId: null, outcome: failed });
      const keys = send.mock.calls.map((call: unknown[]) => (call[0] as { key: string }).key);
      expect(new Set(keys).size).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("never holds up or fails the permission prompt on a slow or failing send", async () => {
    const { hooks, send } = setup(true);
    send.mockImplementationOnce(() => new Promise(() => undefined));
    const slow = hooks.get("agent.permission.before")?.({
      agent: child,
      request: { id: "r1", name: "Bash" },
    });
    // Returning the notify promise would leave the hook pending here, which stalls the prompt.
    await expect(Promise.race([slow, flush().then(() => "pending")])).resolves.toBeUndefined();

    send.mockRejectedValueOnce(new Error("send failed"));
    await expect(
      hooks.get("agent.permission.before")?.({
        agent: child,
        request: { id: "r2", name: "Bash" },
      }),
    ).resolves.toBeUndefined();
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
