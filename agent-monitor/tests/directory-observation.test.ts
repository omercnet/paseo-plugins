import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, test, vi } from "vitest";
import {
  createDebouncedInvalidator,
  observeDirectoryInvalidation,
  retainShared,
} from "../client/directory-observation";
import type { PaseoApi } from "../client/monitor";

type UpdateMessage = { type: string; payload?: unknown };
type DirectoryObserver = {
  snapshot(): void;
  update(message: UpdateMessage): void;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createDirectorySubscription(type: string) {
  let observer: DirectoryObserver | undefined;
  const release = vi.fn(async () => {});
  const subscription = {
    subscribe(next: DirectoryObserver) {
      observer = next;
      next.snapshot();
      return () => {
        observer = undefined;
      };
    },
    release,
  };
  return {
    subscription,
    emitUpdate(payload: unknown = { kind: "upsert", agent: { id: "visible" } }) {
      observer?.update({ type, payload });
    },
  };
}

function createPaseoHarness() {
  const agents = createDirectorySubscription("agent_update");
  const workspaces = createDirectorySubscription("workspace_update");
  let projectListener: (() => void) | undefined;
  const unsubscribeProjects = vi.fn(() => {
    projectListener = undefined;
  });
  const paseo = {
    agents: { list: vi.fn(async () => ({ subscription: agents.subscription })) },
    workspaces: { list: vi.fn(async () => ({ subscription: workspaces.subscription })) },
    projects: {
      subscribe(listener: () => void) {
        projectListener = listener;
        return unsubscribeProjects;
      },
    },
  } as unknown as PaseoApi;
  return {
    agents,
    workspaces,
    paseo,
    emitProjectUpdate() {
      projectListener?.();
    },
    unsubscribeProjects,
  };
}

async function settleObservations() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("directory invalidation observations", () => {
  test("invalidates for owned agent and workspace snapshots and updates", async () => {
    const harness = createPaseoHarness();
    const invalidate = vi.fn();

    const stop = observeDirectoryInvalidation(harness.paseo, invalidate);
    await settleObservations();

    expect(harness.paseo.agents.list).toHaveBeenCalledWith({
      subscribe: {},
      includeBackground: true,
      signal: expect.any(AbortSignal),
    });
    expect(harness.paseo.workspaces.list).toHaveBeenCalledWith({
      subscribe: {},
      includeBackground: true,
      signal: expect.any(AbortSignal),
    });
    expect(invalidate).toHaveBeenCalledTimes(2);

    harness.agents.emitUpdate();
    harness.workspaces.emitUpdate();

    expect(invalidate).toHaveBeenCalledTimes(4);

    stop();

    expect(harness.agents.subscription.release).toHaveBeenCalledOnce();
    expect(harness.workspaces.subscription.release).toHaveBeenCalledOnce();
    expect(harness.unsubscribeProjects).toHaveBeenCalledOnce();

    harness.agents.emitUpdate();
    harness.workspaces.emitUpdate();

    expect(invalidate).toHaveBeenCalledTimes(4);
  });

  test("ignores a helper's upserts and removal but not a visible agent's", async () => {
    const harness = createPaseoHarness();
    const invalidate = vi.fn();
    const stop = observeDirectoryInvalidation(harness.paseo, invalidate);
    await settleObservations();
    invalidate.mockClear();

    harness.agents.emitUpdate({ kind: "upsert", agent: { id: "helper", background: true } });
    harness.agents.emitUpdate({ kind: "remove", agentId: "helper" });
    expect(invalidate).not.toHaveBeenCalled();

    harness.agents.emitUpdate({ kind: "upsert", agent: { id: "lead", background: false } });
    harness.agents.emitUpdate({ kind: "remove", agentId: "lead" });
    harness.agents.emitUpdate({ kind: "remove", agentId: "helper" });
    expect(invalidate).toHaveBeenCalledTimes(3);

    stop();
  });

  test("keeps project updates on their existing subscription", async () => {
    const harness = createPaseoHarness();
    const invalidate = vi.fn();

    const stop = observeDirectoryInvalidation(harness.paseo, invalidate);
    await settleObservations();
    harness.emitProjectUpdate();

    expect(invalidate).toHaveBeenCalledTimes(3);

    stop();
  });

  test("reports rejected releases from observations resolving after cleanup", async () => {
    const agents = createDirectorySubscription("agent_update");
    const workspaces = createDirectorySubscription("workspace_update");
    const listedAgents = deferred<{ subscription: typeof agents.subscription }>();
    const listedWorkspaces = deferred<{ subscription: typeof workspaces.subscription }>();
    const releaseFailure = new Error("release failed");
    const reportError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const paseo = {
      agents: { list: vi.fn(() => listedAgents.promise) },
      workspaces: { list: vi.fn(() => listedWorkspaces.promise) },
      projects: { subscribe: vi.fn(() => () => {}) },
    } as unknown as PaseoApi;

    const stop = observeDirectoryInvalidation(paseo, vi.fn());
    stop();
    agents.subscription.release.mockRejectedValueOnce(releaseFailure);
    workspaces.subscription.release.mockRejectedValueOnce(releaseFailure);
    listedAgents.resolve({ subscription: agents.subscription });
    listedWorkspaces.resolve({ subscription: workspaces.subscription });
    await settleObservations();

    expect(agents.subscription.release).toHaveBeenCalledOnce();
    expect(workspaces.subscription.release).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledWith(
      "Agent Monitor agent observation cleanup failed",
      releaseFailure,
    );
    expect(reportError).toHaveBeenCalledWith(
      "Agent Monitor workspace observation cleanup failed",
      releaseFailure,
    );
    reportError.mockRestore();
  });
});

describe("debounced directory invalidation", () => {
  test("cancels pending invalidation during effect cleanup", async () => {
    vi.useFakeTimers();
    try {
      const invalidate = vi.fn();
      const debounced = createDebouncedInvalidator(invalidate, 750);

      debounced.invalidate();
      debounced.invalidate();
      debounced.cancel();
      await vi.runAllTimersAsync();

      expect(invalidate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("shared retention", () => {
  test("starts once for concurrent holders and stops after the last release", () => {
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    const owner = {};
    const screen = retainShared(owner, "host-a", start);
    const sidebar = retainShared(owner, "host-a", start);
    expect(start).toHaveBeenCalledTimes(1);
    screen();
    expect(stop).not.toHaveBeenCalled();
    sidebar();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test("ignores a repeated release so it cannot stop another holder's work", () => {
    const stop = vi.fn();
    const owner = {};
    const first = retainShared(owner, "host-a", () => stop);
    const second = retainShared(owner, "host-a", () => stop);
    first();
    first();
    expect(stop).not.toHaveBeenCalled();
    second();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test("restarts after a full release and keeps owners and keys apart", () => {
    const start = vi.fn(() => () => {});
    const connection = {};
    retainShared(connection, "host-a", start)();
    retainShared(connection, "host-a", start);
    expect(start).toHaveBeenCalledTimes(2);
    retainShared({}, "host-a", start);
    retainShared(connection, "host-b", start);
    expect(start).toHaveBeenCalledTimes(4);
  });
});

describe("subscriptions cancelled before their first snapshot", () => {
  type Connection = {
    observe(
      request: (accept: (value: unknown) => void) => Promise<void>,
      signal?: AbortSignal,
    ): { ready: Promise<unknown>; release(): Promise<void> };
    restore(): void;
    disconnected(): void;
  };

  async function connectClient() {
    const clientPath = createRequire(import.meta.url).resolve("@getpaseo/client");
    const ownedUrl = new URL("connection/owned.js", pathToFileURL(clientPath));
    const { OwnedSubscriptions } = (await import(ownedUrl.href)) as {
      OwnedSubscriptions: new (host: {
        release(id: string): Promise<void>;
        failed(error: unknown): void;
      }) => Connection;
    };
    const connection = new OwnedSubscriptions({ release: async () => {}, failed: () => {} });
    let inFlight: Array<(error: Error) => void> = [];
    const list = async ({ signal }: { signal?: AbortSignal }) => {
      const subscription = connection.observe(
        () => new Promise<void>((_accept, reject) => inFlight.push(reject)),
        signal,
      );
      await subscription.ready;
      return { subscription };
    };
    return {
      paseo: {
        agents: { list },
        workspaces: { list },
        projects: { subscribe: () => () => {} },
      } as unknown as PaseoApi,
      connect() {
        connection.restore();
        return inFlight.length;
      },
      async drop() {
        connection.disconnected();
        const lost = inFlight;
        inFlight = [];
        for (const reject of lost) reject(new Error("Host transport failed"));
        await settleObservations();
      },
    };
  }

  test("are not replayed on later reconnects", async () => {
    const client = await connectClient();
    const requestsPerConnect: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      const stop = observeDirectoryInvalidation(client.paseo, vi.fn());
      requestsPerConnect.push(client.connect());
      await client.drop();
      stop();
      await settleObservations();
    }

    expect(requestsPerConnect).toEqual([2, 2, 2, 2, 2]);
  });
});
