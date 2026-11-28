import { describe, expect, test } from "vitest";
import { OmpRpcRuntime } from "../server/provider/omp-rpc";
import { createOmpProvider } from "../server/provider/registration";
import {
  createHarness,
  type HostRegistryConstructor,
  ManualScheduler,
  MODEL,
  MODEL_PUBLIC_ID,
  NATIVE_SESSION_ID,
  ProviderRpcChild,
  pino,
  TEST_RUNTIME_ENV,
} from "./helpers/provider-harness";

const PLUGIN_PROVIDER_MODULE = new URL(
  "../node_modules/@getpaseo/server/dist/server/server/agent/plugin-provider.js",
  import.meta.url,
).href;

type CatalogClient = {
  fetchCatalog(
    options: { scope: "global" },
    context?: { signal?: AbortSignal },
  ): Promise<{ models: Array<{ id: string }> }>;
};

/** Spawns fake OMP RPC children; `hangModels` children never answer the model listing. */
function rpcRuntime(hangModels: boolean[]) {
  const children: Array<{ child: ProviderRpcChild; exited: Promise<void> }> = [];
  const runtime = new OmpRpcRuntime({
    spawnProcess() {
      const hang = hangModels.shift() ?? false;
      const child: ProviderRpcChild = new ProviderRpcChild((command) => {
        if (hang && command.type === "get_available_models") return;
        child.write({
          type: "response",
          id: command.id,
          success: true,
          data:
            command.type === "negotiate_protocol"
              ? { protocolVersion: 2 }
              : command.type === "get_available_models"
                ? { models: [MODEL] }
                : {
                    model: MODEL,
                    isStreaming: false,
                    isCompacting: false,
                    sessionId: NATIVE_SESSION_ID,
                  },
        });
      });
      const exit = Promise.withResolvers<void>();
      child.once("exit", () => exit.resolve());
      const exited = exit.promise;
      children.push({ child, exited });
      queueMicrotask(() =>
        child.write({
          type: "ready",
          protocolVersion: 1,
          supportedProtocolVersions: [1, 2],
          maxFrameBytes: 1_048_576,
          maxReassembledFrameBytes: 67_108_864,
        }),
      );
      return child.asChildProcess();
    },
    terminateProcessTree: () => Promise.resolve(true),
    environment: TEST_RUNTIME_ENV,
  });
  return { runtime, children };
}

describe("catalog request cancellation", () => {
  test("stops the OMP process when the Paseo host cancels a catalog, then a retry succeeds", async () => {
    const { runtime, children } = rpcRuntime([true, false]);
    const registration = createOmpProvider({
      runtime,
      timelineScheduler: new ManualScheduler(),
      environment: TEST_RUNTIME_ENV,
      availabilityProbe: async () => ({ status: "available" }),
    });
    // A dynamic import intentionally exercises the installed daemon's CJS/ESM plugin boundary.
    const adapter = (await import(PLUGIN_PROVIDER_MODULE)) as unknown as {
      PluginAgentClientRegistry: HostRegistryConstructor;
    };
    const registry = new adapter.PluginAgentClientRegistry(pino({ enabled: false }));
    registry.replace([registration]);
    const client = registry.clients()[registration.id] as unknown as CatalogClient;
    try {
      const deadline = new AbortController();
      const abandoned = client.fetchCatalog({ scope: "global" }, { signal: deadline.signal });
      await expect.poll(() => children.length).toBe(1);
      deadline.abort(new Error("catalog refresh timed out"));
      await expect(abandoned).rejects.toThrow("catalog refresh timed out");
      // The host stopped waiting; the plugin must tear down the OMP it started for that request.
      await children[0]?.exited;

      const retry = await client.fetchCatalog({ scope: "global" });
      expect(retry.models.map((model) => model.id)).toEqual([MODEL_PUBLIC_ID]);
      expect(children).toHaveLength(2);
      await children[1]?.exited;
    } finally {
      await registry.shutdown();
    }
  });

  test("offers request.cancel only to hosts that ask for it and ignores unknown requests", async () => {
    const legacy = await createHarness();
    expect(legacy.connection.capabilities).not.toContain("request.cancel");
    await legacy.connection.close();

    const { connection, events } = await createHarness(undefined, undefined, ["request.cancel"]);
    expect(connection.capabilities).toContain("request.cancel");
    await connection.send({ type: "request.cancel", requestId: "unknown-request" });
    // Closing drains in-flight operations, so any reply to the cancel would be recorded by now.
    await connection.close();
    expect(events).toEqual([]);
  });
});
