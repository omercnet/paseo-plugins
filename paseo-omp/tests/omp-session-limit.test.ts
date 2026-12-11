import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OMP_SESSION_RESERVATION_MS, registerOmpSessionLimit } from "../server/omp-session-limit";

type Hook = (payload: unknown, context: unknown) => Promise<unknown>;
interface Agent {
  id: string;
  provider: string;
}

const providers = { "omp-work": { extends: "omp", label: "OMP · work" } };

/** The session limit's hooks as Paseo calls them, over a host that lists `agents` as open. */
function harness(options: { maxSessions?: number; pageSize?: number } = {}) {
  const hooks = new Map<string, Hook>();
  const server = {
    addHook: (name: string, handler: Hook) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  } as unknown as Pick<PluginServerContext, "addHook">;
  const state = {
    agents: [] as Agent[],
    calls: [] as unknown[],
    configError: undefined as Error | undefined,
    listError: undefined as Error | undefined,
    /** Holds every list call until released, so concurrent opens overlap. */
    gate: undefined as Promise<void> | undefined,
  };
  const pageSize = options.pageSize ?? 200;
  const paseo = {
    config: {
      get: async () => {
        if (state.configError) throw state.configError;
        return { config: { providers } };
      },
    },
    agents: {
      list: async (request: { page: { cursor?: string } }) => {
        state.calls.push(request);
        await state.gate;
        if (state.listError) throw state.listError;
        const start = Number(request.page.cursor ?? 0);
        const end = start + pageSize;
        return {
          entries: state.agents.slice(start, end).map((agent) => ({ agent })),
          pageInfo: {
            hasMore: end < state.agents.length,
            nextCursor: end < state.agents.length ? String(end) : null,
          },
        };
      },
    },
  };
  const readMaxSessions = vi.fn(async () => options.maxSessions ?? 1);
  const remove = registerOmpSessionLimit(server, readMaxSessions);
  const fire = (name: string, payload: unknown) => {
    const hook = hooks.get(name);
    if (!hook) throw new Error(`The ${name} hook is not registered`);
    return hook(payload, { paseo, signal: new AbortController().signal });
  };
  return {
    state,
    readMaxSessions,
    remove,
    registered: () => [...hooks.keys()],
    open: (agentId: string, provider = "omp", purpose = "interactive") =>
      fire("agent.open.before", { request: { agentId, provider, purpose } }),
    close: (agentId: string, provider = "omp") =>
      fire("agent.close.after", { agent: { id: agentId, provider } }),
  };
}

const LIMIT = "OMP session limit reached";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OMP session limit", () => {
  test("counts other OMP agents with open sessions across pages", async () => {
    const host = harness({ maxSessions: 3, pageSize: 1 });
    host.state.agents = [
      { id: "a", provider: "omp" },
      { id: "b", provider: "omp-work" },
      { id: "c", provider: "claude" },
      { id: "new", provider: "omp-work" },
    ];

    await expect(host.open("new", "omp-work")).resolves.toBeUndefined();
    host.readMaxSessions.mockResolvedValue(2);
    await expect(host.open("new", "omp-work")).rejects.toThrow(
      "OMP session limit reached (2 open sessions)",
    );
    expect(host.state.calls[0]).toEqual({
      includeBackground: true,
      filter: { statuses: ["initializing", "idle", "running"] },
      page: { limit: 200 },
    });
    expect(host.registered()).toEqual(["agent.open.before", "agent.close.after"]);
    host.remove();
    expect(host.registered()).toEqual([]);
  });

  test("never counts for history opens or other providers", async () => {
    const host = harness();
    host.state.agents = [{ id: "a", provider: "omp" }];

    await expect(host.open("new", "omp", "history")).resolves.toBeUndefined();
    await expect(host.open("new", "claude")).resolves.toBeUndefined();
    expect(host.state.calls).toEqual([]);
    expect(host.readMaxSessions).not.toHaveBeenCalled();
  });

  test("admits exactly one of two concurrent opens at a limit of one", async () => {
    const host = harness();
    const { promise, resolve: release } = Promise.withResolvers<void>();
    host.state.gate = promise;

    const results = Promise.allSettled([host.open("a"), host.open("b", "omp-work")]);
    await vi.waitFor(() => expect(host.state.calls).toHaveLength(1));
    release();

    const [first, second] = await results;
    expect(first.status).toBe("fulfilled");
    expect(second).toEqual({
      status: "rejected",
      reason: expect.objectContaining({ message: expect.stringContaining(LIMIT) }),
    });
  });

  test("frees an admitted open's slot when its agent closes", async () => {
    const host = harness();

    await host.open("a");
    await expect(host.open("b")).rejects.toThrow(LIMIT);
    await host.close("a");
    await expect(host.open("b")).resolves.toBeUndefined();
  });

  test("frees an admitted open's slot once the reservation lapses", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const host = harness();

    await host.open("a");
    vi.advanceTimersByTime(OMP_SESSION_RESERVATION_MS - 1);
    await expect(host.open("b")).rejects.toThrow(LIMIT);
    vi.advanceTimersByTime(1);
    await expect(host.open("b")).resolves.toBeUndefined();
  });

  test("counts an admitted agent once Paseo lists it, and a listed agent's reopen holds no extra slot", async () => {
    const host = harness({ maxSessions: 2 });

    await host.open("a");
    host.state.agents = [{ id: "a", provider: "omp" }];
    // Listed and reserved, "a" is still one session.
    await expect(host.open("b")).resolves.toBeUndefined();
    await host.close("b");

    host.readMaxSessions.mockResolvedValue(1);
    // A refresh of a listed agent passes and reserves nothing.
    await expect(host.open("a")).resolves.toBeUndefined();
    host.state.agents = [];
    await expect(host.open("c")).resolves.toBeUndefined();
  });

  test("a refused open holds no slot", async () => {
    const host = harness();
    host.state.agents = [{ id: "a", provider: "omp" }];

    await expect(host.open("b")).rejects.toThrow(LIMIT);
    host.state.agents = [];
    await expect(host.open("c")).resolves.toBeUndefined();
  });

  test("opens anything when the config cannot be read, and logs OMP-relevant failures", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const host = harness();
    host.state.agents = [{ id: "a", provider: "omp" }];
    host.state.configError = new Error("config unavailable");

    await expect(host.open("b", "claude")).resolves.toBeUndefined();
    await expect(host.open("c", "omp")).resolves.toBeUndefined();
    expect(host.readMaxSessions).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenLastCalledWith(
      "paseo-omp: could not check the OMP session limit for agent c (omp); opening it anyway",
      host.state.configError,
    );
  });

  test("opens an OMP agent when the setting or the agent list cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const host = harness();
    host.state.agents = [{ id: "a", provider: "omp" }];
    const settingsError = new Error("settings unavailable");
    host.readMaxSessions.mockRejectedValueOnce(settingsError);

    await expect(host.open("b")).resolves.toBeUndefined();
    host.state.listError = new Error("list failed");
    await expect(host.open("c")).resolves.toBeUndefined();
    // A non-OMP open never reads the setting.
    await expect(host.open("d", "claude")).resolves.toBeUndefined();

    expect(host.readMaxSessions).toHaveBeenCalledTimes(2);
    expect(error.mock.calls).toEqual([
      [expect.stringContaining("agent b (omp)"), settingsError],
      [expect.stringContaining("agent c (omp)"), host.state.listError],
    ]);
  });
});
