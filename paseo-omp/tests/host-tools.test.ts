import type { ProviderSessionConfig } from "@getpaseo/plugin/server/provider";
import { describe, expect, test } from "vitest";
import type { OmpOperationalFailure } from "../server/operational-failure-diagnostics";
import {
  describeDegradedMcpServers,
  HOST_TOOL_NAME_PREFIX,
  type OmpHostToolScheduler,
  OmpHostToolsBridge,
  type OmpMcpConnection,
  type OmpMcpConnector,
  type OmpMcpTool,
  withOmpWorkspaceIdentity,
} from "../server/provider/host-tools";
import type { OmpRuntimeSession } from "../server/provider/omp-rpc";
import type {
  OmpHostToolDefinition,
  OmpHostToolResult,
  OmpHostToolUpdate,
} from "../server/provider/omp-rpc-protocol";
import { OmpCleanupFailure } from "../server/provider/security";

function sessionConfig(overrides: Partial<ProviderSessionConfig> = {}): ProviderSessionConfig {
  return {
    cwd: "/workspace",
    env: {},
    mcpServers: {},
    settings: {},
    persist: false,
    ...overrides,
  };
}

/** The Paseo-owned endpoint is the only required server. */
function requiredServerConfig(
  extra: ProviderSessionConfig["mcpServers"] = {},
): ProviderSessionConfig {
  return sessionConfig({
    env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
    mcpServers: {
      paseo: { type: "http", url: "http://127.0.0.1:4567/mcp/agents?callerAgentId=agent-1" },
      ...extra,
    },
  });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

class FakeRuntime
  implements Pick<OmpRuntimeSession, "setHostTools" | "sendHostToolResult" | "sendHostToolUpdate">
{
  catalogs: OmpHostToolDefinition[][] = [];
  results: OmpHostToolResult[] = [];
  updates: OmpHostToolUpdate[] = [];
  acceptedNames: string[] | null = null;
  throwUpdates = false;
  throwResults = false;
  maxHostToolFrameBytes: number | undefined;

  setHostTools(tools: readonly OmpHostToolDefinition[]): Promise<string[]> {
    this.catalogs.push(structuredClone([...tools]));
    return Promise.resolve(this.acceptedNames ?? tools.map(({ name }) => name));
  }

  sendHostToolResult(result: OmpHostToolResult): void {
    if (this.throwResults) throw new Error("OMP RPC has too many pending writes");
    this.results.push(structuredClone(result));
  }

  sendHostToolUpdate(update: OmpHostToolUpdate): void {
    if (this.throwUpdates) throw new Error("closed progress channel");
    this.updates.push(structuredClone(update));
  }
}

type CallImplementation = (
  name: string,
  input: Record<string, unknown>,
  options: {
    signal: AbortSignal;
    onProgress: (progress: unknown) => void;
    maxTotalTimeoutMs: number;
  },
) => Promise<unknown>;

class FakeConnection implements OmpMcpConnection {
  readonly calls: Array<{ name: string; input: Record<string, unknown>; signal: AbortSignal }> = [];
  readonly listSignals: AbortSignal[] = [];
  closes = 0;
  closeError: Error | null = null;

  constructor(
    private readonly tools: readonly OmpMcpTool[],
    private readonly result: unknown,
    private readonly callImplementation?: CallImplementation,
  ) {}

  listTools(options: { signal: AbortSignal }) {
    this.listSignals.push(options.signal);
    return Promise.resolve({ tools: this.tools });
  }

  async callTool(
    name: string,
    input: Record<string, unknown>,
    options: {
      signal: AbortSignal;
      onProgress: (progress: unknown) => void;
      maxTotalTimeoutMs: number;
    },
  ) {
    this.calls.push({ name, input, signal: options.signal });
    if (this.callImplementation) return await this.callImplementation(name, input, options);
    options.onProgress({ progress: 1, total: 2 });
    return this.result;
  }

  async close() {
    this.closes += 1;
    if (this.closeError) throw this.closeError;
  }
}

class ManualCallScheduler implements OmpHostToolScheduler {
  callback: (() => void) | null = null;
  delayMs: number | null = null;

  set(callback: () => void, delayMs: number): unknown {
    this.callback = callback;
    this.delayMs = delayMs;
    return callback;
  }

  clear(handle: unknown): void {
    if (this.callback === handle) this.callback = null;
  }

  fire(): void {
    const callback = this.callback;
    this.callback = null;
    callback?.();
  }
}

describe("OMP host tool bridge", () => {
  test("maps verified caller-scoped tools and propagates MCP errors through set_host_tools", async () => {
    const paseo = new FakeConnection(
      [
        {
          name: "create_agent",
          title: "Create agent",
          description: "Create an agent owned by the caller",
          inputSchema: { type: "object", properties: { title: { type: "string" } } },
        },
      ],
      {
        content: [{ type: "text", text: "workspace denied" }],
        structuredContent: { denied: true },
        isError: true,
      },
    );
    const sibling = new FakeConnection(
      [{ name: "status", description: "Status", inputSchema: { type: "object" } }],
      { content: [] },
    );
    const repo = new FakeConnection(
      [{ name: "repo-search", description: "Search", inputSchema: { type: "object" } }],
      { content: [{ type: "text", text: "match" }] },
    );
    const observed: Array<{ name: string; cwd: string; config: unknown; signal: AbortSignal }> = [];
    const connector: OmpMcpConnector = async (name, config, cwd, signal) => {
      observed.push({ name, config, cwd, signal });
      if (name === "paseo") return paseo;
      if (name === "daemon-sibling") return sibling;
      return repo;
    };
    const config = sessionConfig({
      env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
      mcpServers: {
        repo: { type: "stdio", command: "repo-mcp", alwaysLoad: false },
        "daemon-sibling": {
          type: "sse",
          url: "HTTP://127.0.0.1:4567/events?callerAgentId=agent-1",
        },
        paseo: {
          type: "http",
          url: "http://127.0.0.1:4567/mcp/agents/?callerAgentId=agent-1",
        },
      },
    });

    const bridge = await OmpHostToolsBridge.open(config, { connectMcp: connector });
    const runtime = new FakeRuntime();
    runtime.throwUpdates = true;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    expect(observed.map(({ name }) => name)).toEqual(["paseo", "daemon-sibling", "repo"]);
    expect(observed.every(({ cwd, signal }) => cwd === "/workspace" && !signal.aborted)).toBe(true);
    expect(runtime.catalogs[0]).toEqual([
      expect.objectContaining({
        name: "create_agent",
        label: "Create agent",
        loadMode: "essential",
      }),
      expect.objectContaining({
        name: "mcpx__daemon_sibling_status",
        label: "Daemon sibling: Status",
        loadMode: "essential",
      }),
      expect.objectContaining({
        name: "mcpx__repo_search",
        label: "Repo: Search",
        loadMode: "discoverable",
      }),
    ]);
    expect(bridge.labels).toEqual(
      new Map([
        ["create_agent", "Create agent"],
        ["mcpx__daemon_sibling_status", "Daemon sibling: Status"],
        ["mcpx__repo_search", "Repo: Search"],
      ]),
    );

    bridge.handle({
      type: "host_tool_call",
      id: "call-1",
      toolCallId: "tool-call-1",
      toolName: "create_agent",
      arguments: { title: "Review" },
    });
    await flushMicrotasks();

    expect(paseo.calls).toHaveLength(1);
    expect(runtime.results).toEqual([
      {
        type: "host_tool_result",
        id: "call-1",
        result: {
          content: [{ type: "text", text: "workspace denied" }],
          details: { denied: true },
          isError: true,
        },
        isError: true,
      },
    ]);
    await bridge.close();
  });
  test("opens authorization URLs through the caller-scoped Paseo browser tool", async () => {
    const paseo = new FakeConnection(
      [
        {
          name: "browser_new_tab",
          title: "Create browser tab",
          inputSchema: { type: "object" },
        },
      ],
      { content: [], structuredContent: { browserId: "browser-1" } },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({
        env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
        mcpServers: {
          paseo: {
            type: "http",
            url: "http://127.0.0.1:4567/mcp/agents?callerAgentId=agent-1",
          },
        },
      }),
      { connectMcp: async () => paseo },
    );
    await bridge.bind(new FakeRuntime() as unknown as OmpRuntimeSession);

    await bridge.openPaseoBrowser("https://auth.example.test/authorize?state=opaque");

    expect(paseo.calls).toEqual([
      expect.objectContaining({
        name: "browser_new_tab",
        input: {
          i: "Opening MCP authorization",
          url: "https://auth.example.test/authorize?state=opaque",
        },
      }),
    ]);
    await expect(bridge.openPaseoBrowser("javascript:alert(1)")).rejects.toThrow(
      "not safe to open",
    );
    await bridge.close();
  });

  test("reports an unavailable Paseo browser host without leaking MCP errors", async () => {
    const paseo = new FakeConnection(
      [{ name: "browser_new_tab", inputSchema: { type: "object" } }],
      { content: [] },
      async () => {
        throw new Error("browser_no_host: internal transport detail");
      },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({
        env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
        mcpServers: {
          paseo: {
            type: "http",
            url: "http://127.0.0.1:4567/mcp/agents?callerAgentId=agent-1",
          },
        },
      }),
      { connectMcp: async () => paseo },
    );
    await bridge.bind(new FakeRuntime() as unknown as OmpRuntimeSession);

    await expect(bridge.openPaseoBrowser("https://auth.example.test/authorize")).rejects.toThrow(
      "No Paseo desktop browser host is connected",
    );
    await bridge.close();
  });

  test("renders bounded structured content when MCP content is empty", async () => {
    const details = { summary: "model-visible", payload: "x".repeat(1_100_000) };
    const connection = new FakeConnection([{ name: "inspect", inputSchema: { type: "object" } }], {
      content: [],
      structuredContent: details,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 4 * 1024 * 1024;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    bridge.handle({
      type: "host_tool_call",
      id: "structured-result",
      toolCallId: "tool-structured-result",
      toolName: "mcpx__repo_inspect",
      arguments: {},
    });
    await flushMicrotasks();

    const result = runtime.results[0]?.result;
    expect(result?.details).toEqual(details);
    expect(result?.content).toHaveLength(1);
    expect(
      (result?.content[0]?.text ?? "").startsWith('{"summary":"model-visible","payload":"'),
    ).toBe(true);
    expect((result?.content[0]?.text ?? "").endsWith("<truncated>")).toBe(true);
    expect(Buffer.byteLength(result?.content[0]?.text ?? "")).toBeLessThanOrEqual(1024 * 1024);
    await bridge.close();
  });
  test("omits oversized structured content without losing valid text, image, or error state", async () => {
    const image = "iVBORw0KGgo=";
    const connection = new FakeConnection([{ name: "inspect", inputSchema: { type: "object" } }], {
      content: [
        { type: "text", text: "kept text" },
        { type: "image", data: image, mimeType: "image/png" },
      ],
      structuredContent: { payload: "x".repeat(12 * 1024 * 1024 + 1) },
      isError: true,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 12 * 1024 * 1024;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    bridge.handle({
      type: "host_tool_call",
      id: "oversized-details",
      toolCallId: "tool-oversized-details",
      toolName: "mcpx__repo_inspect",
      arguments: {},
    });
    await flushMicrotasks();

    expect(runtime.results).toEqual([
      {
        type: "host_tool_result",
        id: "oversized-details",
        result: {
          content: [
            { type: "text", text: "kept text" },
            { type: "image", data: image, mimeType: "image/png" },
            { type: "text", text: expect.stringContaining("structured content omitted") },
          ],
          isError: true,
        },
        isError: true,
      },
    ]);
    await bridge.close();
  });

  test("drops optional structured content before degrading a successful negotiated frame", async () => {
    const connection = new FakeConnection([{ name: "inspect", inputSchema: { type: "object" } }], {
      content: [{ type: "text", text: "kept text" }],
      structuredContent: { payload: "x".repeat(4_096) },
      isError: false,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 512;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    bridge.handle({
      type: "host_tool_call",
      id: "frame-details",
      toolCallId: "tool-frame-details",
      toolName: "mcpx__repo_inspect",
      arguments: {},
    });
    await flushMicrotasks();

    const result = runtime.results[0];
    expect(result?.isError).toBe(false);
    expect(result?.result.isError).toBe(false);
    expect(result?.result.details).toBeUndefined();
    expect(result?.result.content).toEqual([
      { type: "text", text: "kept text" },
      { type: "text", text: expect.stringContaining("structured content omitted") },
    ]);
    expect(Buffer.byteLength(`${JSON.stringify(result)}\n`)).toBeLessThanOrEqual(512);
    await bridge.close();
  });

  test("preserves success at the minimum frame with a maximum escaped identifier", async () => {
    const id = "\0".repeat(256);
    const connection = new FakeConnection([{ name: "inspect", inputSchema: { type: "object" } }], {
      content: [{ type: "text", text: "x".repeat(4_096) }],
      structuredContent: { payload: "x".repeat(4_096) },
      isError: false,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 1_716;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    bridge.handle({
      type: "host_tool_call",
      id,
      toolCallId: "tool-minimum-frame",
      toolName: "mcpx__repo_inspect",
      arguments: {},
    });
    await flushMicrotasks();

    const result = runtime.results[0];
    expect(result?.id).toBe(id);
    expect(result?.isError).toBe(false);
    expect(result?.result.isError).toBe(false);
    expect(result?.result.details).toBeUndefined();
    expect(result?.result.content.at(-1)?.text).toBe("[MCP content truncated; details omitted]");
    expect(Buffer.byteLength(`${JSON.stringify(result)}\n`)).toBeLessThanOrEqual(1_716);
    await bridge.close();
  });

  test("truncates oversized multibyte text only at code-point boundaries", async () => {
    const connection = new FakeConnection([{ name: "inspect", inputSchema: { type: "object" } }], {
      content: [{ type: "text", text: "🙂".repeat(262_145) }],
      isError: false,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 12 * 1024 * 1024;
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    bridge.handle({
      type: "host_tool_call",
      id: "multibyte-text",
      toolCallId: "tool-multibyte-text",
      toolName: "mcpx__repo_inspect",
      arguments: {},
    });
    await flushMicrotasks();

    const result = runtime.results[0];
    const text = result?.result.content[0]?.text ?? "";
    expect(result?.isError).toBe(false);
    expect(result?.result.isError).toBe(false);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024 * 1024);
    expect(text.endsWith("<truncated>")).toBe(true);
    expect(text.slice(0, -"<truncated>".length).endsWith("🙂")).toBe(true);
    expect(text).not.toContain("�");
    expect(result?.result.content.at(-1)?.text).toContain("content truncated");
    await bridge.close();
  });

  test("retains a marked prefix when MCP content count or bytes exceed limits", async () => {
    const cases = [
      Array.from({ length: 513 }, (_, index) => ({ type: "text", text: `block-${index}` })),
      Array.from({ length: 13 }, (_, index) => ({
        type: "text",
        text: `${index}:`.padEnd(1024 * 1024, "x"),
      })),
    ];
    for (const [index, content] of cases.entries()) {
      const connection = new FakeConnection(
        [{ name: "inspect", inputSchema: { type: "object" } }],
        { content, isError: true },
      );
      const bridge = await OmpHostToolsBridge.open(
        sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
        { connectMcp: async () => connection },
      );
      const runtime = new FakeRuntime();
      runtime.maxHostToolFrameBytes = 12 * 1024 * 1024;
      await bridge.bind(runtime as unknown as OmpRuntimeSession);
      bridge.handle({
        type: "host_tool_call",
        id: `oversized-content-${index}`,
        toolCallId: `tool-oversized-content-${index}`,
        toolName: "mcpx__repo_inspect",
        arguments: {},
      });
      await flushMicrotasks();

      const result = runtime.results[0];
      expect(result?.isError).toBe(true);
      expect(result?.result.isError).toBe(true);
      expect(result?.result.content[0]).toEqual(content[0]);
      expect(result?.result.content.at(-1)?.text).toContain("content truncated");
      expect(result?.result.content.length).toBeLessThanOrEqual(512);
      expect(Buffer.byteLength(JSON.stringify(result?.result))).toBeLessThanOrEqual(
        12 * 1024 * 1024,
      );
      await bridge.close();
    }
  });

  test("classifies every same-origin daemon endpoint and rejects identity mismatches", async () => {
    let connections = 0;
    const connector: OmpMcpConnector = async () => {
      connections += 1;
      return new FakeConnection([], { content: [] });
    };
    await expect(
      OmpHostToolsBridge.open(
        sessionConfig({
          env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
          mcpServers: {
            renamed: {
              type: "http",
              url: "http://LOCALHOST:80/mcp/agents?callerAgentId=agent-1",
            },
            sibling: {
              type: "sse",
              url: "http://localhost/events?callerAgentId=agent-2",
            },
          },
        }),
        { connectMcp: connector },
      ),
    ).rejects.toThrow("caller identity does not match");
    expect(connections).toBe(0);
  });

  test("exposes canonical Paseo tools directly and hashes external namespace collisions", async () => {
    const observed: string[] = [];
    const connector: OmpMcpConnector = async (name) => {
      observed.push(name);
      return new FakeConnection(
        [{ name: "create_agent", description: "Create agent", inputSchema: { type: "object" } }],
        { content: [] },
      );
    };
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({
        env: { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" },
        mcpServers: {
          PASEO: { type: "stdio", command: "external-paseo" },
          "paseo!": { type: "stdio", command: "external-paseo-2" },
          paseo: {
            type: "http",
            url: "http://127.0.0.1:4567/mcp/agents?callerAgentId=agent-1",
          },
        },
      }),
      { connectMcp: connector },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);
    const names = runtime.catalogs[0]?.map(({ name }) => name) ?? [];

    expect(observed[0]).toBe("paseo");
    expect(names.filter((name) => name === "create_agent")).toEqual(["create_agent"]);
    expect(new Set(names).size).toBe(3);
    expect(names.slice(1).every((name) => name.startsWith("mcpx__external_paseo_"))).toBe(true);
    await bridge.close();
  });

  test("bounds MCP titles and generated fallback labels to the OMP schema", async () => {
    const connection = new FakeConnection(
      [
        { name: "titled", title: "😀".repeat(200), inputSchema: { type: "object" } },
        { name: "fallback", inputSchema: { type: "object" } },
      ],
      { content: [] },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({
        mcpServers: { ["server".repeat(80)]: { type: "stdio", command: "server" } },
      }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    for (const definition of runtime.catalogs[0] ?? []) {
      expect(Buffer.byteLength(definition.label ?? "", "utf8")).toBeLessThanOrEqual(256);
      expect(definition.label?.length).toBeGreaterThan(0);
    }
    await bridge.close();
  });

  test("fails closed when exact MCP preapproval cannot be represented", async () => {
    let connections = 0;
    const connector: OmpMcpConnector = async () => {
      connections += 1;
      return new FakeConnection([], { content: [] });
    };
    for (const toolPolicy of [
      { preapproved: [] },
      { preapproved: [{ kind: "mcp" as const, server: "repo", tool: "read" }] },
    ]) {
      await expect(
        OmpHostToolsBridge.open(
          sessionConfig({
            mcpServers: { repo: { type: "stdio", command: "repo-mcp" } },
            toolPolicy,
          }),
          { connectMcp: connector },
        ),
      ).rejects.toThrow("cannot preserve exact MCP policy");
    }
    expect(connections).toBe(0);
  });

  test("fails closed on missing caller agent identity, but not on a missing workspace", async () => {
    const connector: OmpMcpConnector = async () => new FakeConnection([], { content: [] });
    const mcpServers = {
      paseo: {
        type: "http" as const,
        url: "http://127.0.0.1:4567/mcp/agents?callerAgentId=agent-1",
      },
    };
    await expect(
      OmpHostToolsBridge.open(sessionConfig({ env: {}, mcpServers }), { connectMcp: connector }),
    ).rejects.toThrow("caller agent identity");
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ env: { PASEO_AGENT_ID: "agent-1" }, mcpServers }),
      { connectMcp: connector },
    );
    await bridge.close();
  });

  test("aborts bounded initialization and cleans admitted and late connections", async () => {
    const first = new FakeConnection([], { content: [] });
    const late = new FakeConnection([], { content: [] });
    const lateConnection = Promise.withResolvers<OmpMcpConnection>();
    const signals: AbortSignal[] = [];
    const connector: OmpMcpConnector = async (name, _config, _cwd, signal) => {
      signals.push(signal);
      if (name === "first") return first;
      return await lateConnection.promise;
    };
    const opening = OmpHostToolsBridge.open(
      sessionConfig({
        mcpServers: {
          first: { type: "stdio", command: "first" },
          second: { type: "stdio", command: "second" },
        },
      }),
      { connectMcp: connector, initializationTimeoutMs: 5 },
    );

    await expect(opening).rejects.toThrow("initialization cleanup pending");
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(first.closes).toBe(1);
    lateConnection.resolve(late);
    await flushMicrotasks();
    expect(late.closes).toBe(1);
  });

  test("caps admitted calls and bytes, releases canceled slots, and ignores stale settlement", async () => {
    const failures: OmpOperationalFailure[] = [];
    const connection = new FakeConnection(
      [{ name: "read", inputSchema: { type: "object" } }],
      { content: [] },
      async (_name, _input, options) => {
        const deferred = Promise.withResolvers<unknown>();
        options.signal.addEventListener("abort", () => deferred.reject(new Error("cancelled")), {
          once: true,
        });
        return await deferred.promise;
      },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      {
        connectMcp: async () => connection,
        reportOperationalFailure: (failure) => failures.push(failure),
      },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    for (let index = 0; index < 64; index += 1) {
      bridge.handle({
        type: "host_tool_call",
        id: `call-${index}`,
        toolCallId: `tool-${index}`,
        toolName: "mcpx__repo_read",
        arguments: { key: `first-${index}` },
      });
    }
    bridge.handle({
      type: "host_tool_call",
      id: "saturated",
      toolCallId: "tool-saturated",
      toolName: "mcpx__repo_read",
      arguments: { key: "saturated" },
    });
    expect(connection.calls).toHaveLength(64);
    expect(runtime.results.at(-1)).toEqual(
      expect.objectContaining({ id: "saturated", isError: true }),
    );

    bridge.handle({ type: "host_tool_cancel", id: "cancel-1", targetId: "call-0" });
    bridge.handle({
      type: "host_tool_call",
      id: "call-0",
      toolCallId: "tool-reused",
      toolName: "mcpx__repo_read",
      arguments: { key: "replacement" },
    });
    await flushMicrotasks();
    const replacement = connection.calls.at(-1);
    expect(replacement?.input).toEqual({ key: "replacement" });
    expect(replacement?.signal.aborted).toBe(false);
    bridge.handle({ type: "host_tool_cancel", id: "cancel-2", targetId: "call-0" });
    expect(replacement?.signal.aborted).toBe(true);
    expect(runtime.results.some(({ id }) => id === "call-0")).toBe(false);

    bridge.handle({
      type: "host_tool_call",
      id: "oversized",
      toolCallId: "tool-oversized",
      toolName: "mcpx__repo_read",
      arguments: { payload: "x".repeat(8 * 1024 * 1024) },
    });
    expect(runtime.results.at(-1)).toEqual(
      expect.objectContaining({ id: "oversized", isError: true }),
    );
    expect(failures).toEqual([
      { category: "tool-projector", stage: "host-tool-capacity" },
      { category: "tool-projector", stage: "host-tool-capacity" },
    ]);
    await bridge.close();
  });

  test("expires MCP calls on an absolute deadline despite progress", async () => {
    const failures: OmpOperationalFailure[] = [];
    let configuredLifetime = 0;
    const progressCallbacks: Array<(value: unknown) => void> = [];
    const connection = new FakeConnection(
      [{ name: "long", inputSchema: { type: "object" } }],
      { content: [] },
      async (_name, _input, options) => {
        configuredLifetime = options.maxTotalTimeoutMs;
        progressCallbacks.push(options.onProgress);
        return await new Promise<unknown>((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      },
    );
    const scheduler = new ManualCallScheduler();
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      {
        connectMcp: async () => connection,
        callTimeoutMs: 10,
        callScheduler: scheduler,
        reportOperationalFailure: (failure) => failures.push(failure),
      },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);
    bridge.handle({
      type: "host_tool_call",
      id: "absolute-timeout",
      toolCallId: "tool-absolute-timeout",
      toolName: "mcpx__repo_long",
      arguments: {},
    });
    progressCallbacks[0]?.({ progress: 1 });
    progressCallbacks[0]?.({ progress: 2 });
    expect(scheduler.delayMs).toBe(10);
    scheduler.fire();
    await flushMicrotasks();

    expect(configuredLifetime).toBe(10);
    expect(connection.calls[0]?.signal.aborted).toBe(true);
    expect(runtime.updates).toHaveLength(2);
    expect(runtime.results).toEqual([
      expect.objectContaining({
        id: "absolute-timeout",
        isError: true,
        result: expect.objectContaining({
          content: [expect.objectContaining({ text: expect.stringContaining("timed out") })],
        }),
      }),
    ]);
    expect(failures).toEqual([{ category: "tool-projector", stage: "host-tool-timeout" }]);
    bridge.handle({
      type: "host_tool_call",
      id: "after-timeout",
      toolCallId: "tool-after-timeout",
      toolName: "mcpx__repo_long",
      arguments: {},
    });
    expect(connection.calls).toHaveLength(2);
    await bridge.close();
  });

  test("rejects excessive server counts before classification or connection", async () => {
    let connections = 0;
    const mcpServers = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [
        `server-${index}`,
        { type: "stdio" as const, command: "server" },
      ]),
    );
    await expect(
      OmpHostToolsBridge.open(sessionConfig({ mcpServers }), {
        connectMcp: async () => {
          connections += 1;
          return new FakeConnection([], { content: [] });
        },
      }),
    ).rejects.toThrow("server count exceeds");
    expect(connections).toBe(0);
  });

  test("degrades malformed MCP content without invalidating runtime", async () => {
    const failures: OmpOperationalFailure[] = [];
    for (const malformed of [
      { content: [{ type: "text", text: 42 }] },
      { content: "not-an-array" },
      { content: [{ type: "image", data: "not-base64", mimeType: "image/png" }] },
    ]) {
      const connection = new FakeConnection(
        [{ name: "read", inputSchema: { type: "object" } }],
        malformed,
      );
      const bridge = await OmpHostToolsBridge.open(
        sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
        {
          connectMcp: async () => connection,
          reportOperationalFailure: (failure) => failures.push(failure),
        },
      );
      const runtime = new FakeRuntime();
      runtime.maxHostToolFrameBytes = 12 * 1024 * 1024;
      let fatalErrors = 0;
      bridge.onFatal(() => {
        fatalErrors += 1;
      });
      await bridge.bind(runtime as unknown as OmpRuntimeSession);
      bridge.handle({
        type: "host_tool_call",
        id: "malformed",
        toolCallId: "tool-malformed",
        toolName: "mcpx__repo_read",
        arguments: {},
      });
      await flushMicrotasks();

      expect(runtime.results).toEqual([
        expect.objectContaining({
          id: "malformed",
          isError: true,
          result: expect.objectContaining({
            content: [expect.objectContaining({ text: "MCP host tool execution failed" })],
          }),
        }),
      ]);
      expect(fatalErrors).toBe(0);
      await bridge.close();
    }
    expect(failures).toEqual(
      Array.from({ length: 3 }, () => ({
        category: "tool-projector" as const,
        stage: "host-tool-normalization" as const,
      })),
    );
  });

  test("reports rejected MCP calls once after returning a nonfatal error result", async () => {
    const failures: OmpOperationalFailure[] = [];
    const connection = new FakeConnection(
      [{ name: "read", inputSchema: { type: "object" } }],
      { content: [] },
      async () => {
        throw new Error("upstream failed");
      },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      {
        connectMcp: async () => connection,
        reportOperationalFailure: (failure) => failures.push(failure),
      },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);
    bridge.handle({
      type: "host_tool_call",
      id: "rejected-call",
      toolCallId: "tool-rejected-call",
      toolName: "mcpx__repo_read",
      arguments: {},
    });
    await flushMicrotasks();

    expect(runtime.results).toEqual([
      expect.objectContaining({ id: "rejected-call", isError: true }),
    ]);
    expect(failures).toEqual([{ category: "tool-projector", stage: "host-tool-call" }]);
    await bridge.close();
  });

  test("follows bounded tool pages and rejects repeated cursors", async () => {
    const cursors: Array<string | undefined> = [];
    const connection: OmpMcpConnection = {
      async listTools({ cursor }) {
        cursors.push(cursor);
        if (!cursor) {
          return {
            tools: [{ name: "one", inputSchema: { type: "object" } }],
            nextCursor: "page-2",
          };
        }
        return { tools: [{ name: "two", inputSchema: { type: "object" } }] };
      },
      async callTool() {
        return { content: [] };
      },
      async close() {},
    };
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);
    expect(cursors).toEqual([undefined, "page-2"]);
    expect(runtime.catalogs[0]?.map(({ name }) => name)).toEqual([
      "mcpx__repo_one",
      "mcpx__repo_two",
    ]);
    await bridge.close();

    const repeated = new FakeConnection([], { content: [] });
    repeated.listTools = async () => ({ tools: [], nextCursor: "same" });
    await expect(
      OmpHostToolsBridge.open(requiredServerConfig(), { connectMcp: async () => repeated }),
    ).rejects.toThrow("repeated a tool-list cursor");
    expect(repeated.closes).toBe(1);
  });

  test("rejects per-server tool overflow and aggregate catalogs before OMP transport", async () => {
    const overflow = new FakeConnection([], { content: [] });
    let page = 0;
    overflow.listTools = async () => {
      page += 1;
      return {
        tools: Array.from({ length: page === 1 ? 256 : 1 }, (_, index) => ({
          name: `tool-${page}-${index}`,
          inputSchema: { type: "object" },
        })),
        ...(page === 1 ? { nextCursor: "overflow" } : {}),
      };
    };
    await expect(
      OmpHostToolsBridge.open(requiredServerConfig(), { connectMcp: async () => overflow }),
    ).rejects.toThrow("tool count exceeds");
    expect(overflow.closes).toBe(1);

    const largeCatalog = new FakeConnection(
      Array.from({ length: 14 }, (_, index) => ({
        name: `tool-${index}`,
        description: "x".repeat(60 * 1024),
        inputSchema: { type: "object" },
      })),
      { content: [] },
    );
    await expect(
      OmpHostToolsBridge.open(requiredServerConfig(), { connectMcp: async () => largeCatalog }),
    ).rejects.toThrow("catalog exceeds the RPC frame limit");
    expect(largeCatalog.closes).toBe(1);
  });

  test("skips an optional server that fails to connect, list, or validate and keeps the rest", async () => {
    const failures: OmpOperationalFailure[] = [];
    const healthy = new FakeConnection([{ name: "read", inputSchema: { type: "object" } }], {
      content: [],
    });
    const required = new FakeConnection(
      [{ name: "create_agent", inputSchema: { type: "object" } }],
      { content: [] },
    );
    const listFails = new FakeConnection([], { content: [] });
    listFails.listTools = async () => {
      throw new Error("supervisor token abc123 is missing");
    };
    const invalid = new FakeConnection(
      [
        { name: "fine", inputSchema: { type: "object" } },
        { name: "zbad", inputSchema: [] as unknown as Record<string, unknown> },
      ],
      { content: [] },
    );
    const connections: Record<string, OmpMcpConnection> = {
      paseo: required,
      healthy,
      "list-fails": listFails,
      invalid,
    };
    const bridge = await OmpHostToolsBridge.open(
      requiredServerConfig({
        "connect-fails": { type: "stdio", command: "a" },
        healthy: { type: "stdio", command: "b" },
        "list-fails": { type: "stdio", command: "c" },
        invalid: { type: "stdio", command: "d" },
      }),
      {
        connectMcp: async (name) => {
          const connection = connections[name];
          if (!connection) throw new Error("connect refused: secret-value");
          return connection;
        },
        reportOperationalFailure: (failure) => failures.push(failure),
      },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    expect(runtime.catalogs[0]?.map(({ name }) => name)).toEqual([
      "create_agent",
      "mcpx__healthy_read",
    ]);
    expect(bridge.degraded).toEqual([
      { name: "connect-fails", reason: "unavailable" },
      { name: "invalid", reason: "invalid-tools" },
      { name: "list-fails", reason: "unavailable" },
    ]);
    expect(failures).toEqual(
      Array.from({ length: 3 }, () => ({ category: "session-open", stage: "optional-mcp" })),
    );
    expect(JSON.stringify(bridge.degraded)).not.toMatch(/secret|token|abc123/u);
    // The invalid server's accepted-looking tool must not leak into the catalog.
    expect(runtime.catalogs[0]?.some(({ name }) => name.includes("fine"))).toBe(false);
    expect(listFails.closes).toBe(1);
    expect(invalid.closes).toBe(1);
    await bridge.close();
    expect(healthy.closes).toBe(1);
    expect(invalid.closes).toBe(1);
  });

  test("keeps tool names stable when an earlier optional server is skipped", async () => {
    const tools = [{ name: "read", inputSchema: { type: "object" } }];
    const open = async (broken: boolean) => {
      const bridge = await OmpHostToolsBridge.open(
        sessionConfig({
          mcpServers: {
            alpha: { type: "stdio", command: "alpha" },
            beta: { type: "stdio", command: "beta" },
          },
        }),
        {
          connectMcp: async (name) => {
            if (broken && name === "alpha") throw new Error("down");
            return new FakeConnection(tools, { content: [] });
          },
        },
      );
      const runtime = new FakeRuntime();
      await bridge.bind(runtime as unknown as OmpRuntimeSession);
      await bridge.close();
      return runtime.catalogs[0]?.map(({ name }) => name) ?? [];
    };

    expect(await open(true)).toEqual(["mcpx__beta_read"]);
    expect(await open(false)).toEqual(["mcpx__alpha_read", "mcpx__beta_read"]);
  });

  test("fails the open when the required Paseo server cannot connect", async () => {
    const optional = new FakeConnection([], { content: [] });
    await expect(
      OmpHostToolsBridge.open(requiredServerConfig({ optional: { type: "stdio", command: "o" } }), {
        connectMcp: async (name) => {
          if (name === "paseo") throw new Error("daemon unreachable");
          return optional;
        },
      }),
    ).rejects.toThrow("could not initialize configured MCP host tools");
  });

  test("honors cancellation while closing a skipped optional server", async () => {
    const closing = Promise.withResolvers<void>();
    const closeStarted = Promise.withResolvers<void>();
    const stuck = new FakeConnection([], { content: [] });
    stuck.listTools = async () => {
      throw new Error("list failed");
    };
    stuck.close = async () => {
      stuck.closes += 1;
      closeStarted.resolve();
      await closing.promise;
    };
    const caller = new AbortController();
    const opening = OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { stuck: { type: "stdio", command: "stuck" } } }),
      { connectMcp: async () => stuck, signal: caller.signal },
    );
    const outcome = opening.then(
      () => "opened",
      (error: unknown) => (error instanceof OmpCleanupFailure ? "cleanup-pending" : "failed"),
    );
    await closeStarted.promise;
    caller.abort(new Error("canceled"));

    expect(await outcome).toBe("cleanup-pending");
    expect(stuck.closes).toBe(1);
    closing.resolve();
  });

  test("degrades a hung optional server at its own cap and keeps the rest", async () => {
    const healthy = new FakeConnection([{ name: "read", inputSchema: { type: "object" } }], {
      content: [],
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({
        mcpServers: {
          hung: { type: "stdio", command: "hung" },
          ok: { type: "stdio", command: "ok" },
        },
      }),
      {
        connectMcp: (name, _config, _cwd, signal) => {
          if (name !== "hung") return Promise.resolve(healthy);
          const connecting = Promise.withResolvers<OmpMcpConnection>();
          signal.addEventListener("abort", () => connecting.reject(new Error("aborted")), {
            once: true,
          });
          return connecting.promise;
        },
        optionalServerTimeoutMs: 5,
      },
    );
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    expect(bridge.degraded).toEqual([{ name: "hung", reason: "timed-out" }]);
    expect(runtime.catalogs[0]?.map(({ name }) => name)).toEqual(["mcpx__ok_read"]);
    await bridge.close();
  });

  test("keeps nested transport cleanup ownership when an optional server times out", async () => {
    const transportCleanup = Promise.reject<void>(new Error("transport still running"));
    transportCleanup.catch(() => undefined);
    await expect(
      OmpHostToolsBridge.open(
        sessionConfig({ mcpServers: { slow: { type: "stdio", command: "slow" } } }),
        {
          optionalServerTimeoutMs: 5,
          connectMcp: (_name, _config, _cwd, signal) => {
            const connecting = Promise.withResolvers<OmpMcpConnection>();
            signal.addEventListener(
              "abort",
              () =>
                connecting.reject(
                  new OmpCleanupFailure("transport cleanup pending", transportCleanup),
                ),
              { once: true },
            );
            return connecting.promise;
          },
        },
      ),
    ).rejects.toBeInstanceOf(OmpCleanupFailure);
  });

  test("keeps cleanup ownership when a skipped optional server cannot close", async () => {
    const stuck = new FakeConnection([], { content: [] });
    stuck.closeError = new Error("close failed");
    stuck.listTools = async () => {
      throw new Error("list failed");
    };
    await expect(
      OmpHostToolsBridge.open(
        sessionConfig({ mcpServers: { stuck: { type: "stdio", command: "stuck" } } }),
        { connectMcp: async () => stuck },
      ),
    ).rejects.toBeInstanceOf(OmpCleanupFailure);
    expect(stuck.closes).toBe(1);
  });

  test("retries a previously skipped server on the next open", async () => {
    let attempts = 0;
    const connector: OmpMcpConnector = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("not ready");
      return new FakeConnection([{ name: "read", inputSchema: { type: "object" } }], {
        content: [],
      });
    };
    const config = sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } });
    const first = await OmpHostToolsBridge.open(config, { connectMcp: connector });
    const second = await OmpHostToolsBridge.open(config, { connectMcp: connector });

    expect(first.degraded).toEqual([{ name: "repo", reason: "unavailable" }]);
    expect(second.degraded).toEqual([]);
    await first.close();
    await second.close();
  });

  test("describes skipped servers with bounded names and a fixed reason vocabulary", () => {
    const text = describeDegradedMcpServers([
      { name: "bad\nname\u0000".repeat(30), reason: "timed-out" },
      ...Array.from({ length: 6 }, (_, index) => ({
        name: `server-${index}`,
        reason: "unavailable" as const,
      })),
    ]);

    expect(text).toContain("7 MCP servers were skipped");
    expect(text).toContain("(timed out)");
    expect(text).toContain("and 2 more");
    expect(text.includes("\n") || text.includes("\u0000")).toBe(false);
    expect(text).not.toContain("server-5");
    expect(describeDegradedMcpServers([{ name: "solo", reason: "invalid-tools" }])).toBe(
      "1 MCP server was skipped: solo (invalid tool list). Their tools are missing from this session. Reopen the agent after fixing them.",
    );
  });

  test("preserves Windows and WSL workspace paths at the host connector boundary", async () => {
    const observed: string[] = [];
    const connector: OmpMcpConnector = async (_name, _config, cwd) => {
      observed.push(cwd);
      return new FakeConnection([], { content: [] });
    };
    for (const cwd of ["C:\\Users\\agent\\repo", "/mnt/c/Users/agent/repo"]) {
      const bridge = await OmpHostToolsBridge.open(
        sessionConfig({ cwd, mcpServers: { local: { type: "stdio", command: "server" } } }),
        { connectMcp: connector },
      );
      await bridge.close();
    }
    expect(observed).toEqual(["C:\\Users\\agent\\repo", "/mnt/c/Users/agent/repo"]);
  });

  test("retains a marked content prefix when valid MCP output exceeds the negotiated frame", async () => {
    const connection = new FakeConnection([{ name: "read", inputSchema: { type: "object" } }], {
      content: [{ type: "text", text: `prefix-${"x".repeat(4_096)}` }],
      isError: false,
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.maxHostToolFrameBytes = 512;
    let fatalErrors = 0;
    bridge.onFatal(() => {
      fatalErrors += 1;
    });
    await bridge.bind(runtime as unknown as OmpRuntimeSession);
    for (const id of ["oversized-one", "oversized-two"]) {
      bridge.handle({
        type: "host_tool_call",
        id,
        toolCallId: `tool-${id}`,
        toolName: "mcpx__repo_read",
        arguments: {},
      });
      await flushMicrotasks();
    }

    expect(connection.calls).toHaveLength(2);
    expect(runtime.results).toHaveLength(2);
    for (const result of runtime.results) {
      expect(result.isError).toBe(false);
      expect(result.result.isError).toBe(false);
      expect(result.result.content[0]?.text).toMatch(/^prefix-/u);
      expect(result.result.content.at(-1)?.text).toContain("content truncated");
      expect(Buffer.byteLength(`${JSON.stringify(result)}\n`)).toBeLessThanOrEqual(512);
    }
    expect(fatalErrors).toBe(0);
    await bridge.close();
  });

  test("invalidates and drains when terminal result delivery saturates the RPC writer", async () => {
    const failures: OmpOperationalFailure[] = [];
    const connection = new FakeConnection([{ name: "read", inputSchema: { type: "object" } }], {
      content: [{ type: "text", text: "done" }],
    });
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo" } } }),
      {
        connectMcp: async () => connection,
        reportOperationalFailure: (failure) => failures.push(failure),
      },
    );
    const saturated = new FakeRuntime();
    saturated.throwResults = true;
    const failed = Promise.withResolvers<Error>();
    bridge.onFatal(failed.resolve);
    await bridge.bind(saturated as unknown as OmpRuntimeSession);
    bridge.handle({
      type: "host_tool_call",
      id: "saturated-result",
      toolCallId: "tool-saturated-result",
      toolName: "mcpx__repo_read",
      arguments: {},
    });
    await expect(failed.promise).resolves.toEqual(
      expect.objectContaining({ message: "OMP RPC has too many pending writes" }),
    );
    expect(failures).toEqual([{ category: "tool-projector", stage: "host-tool-delivery" }]);

    const recovered = new FakeRuntime();
    bridge.onFatal(() => {});
    await bridge.bind(recovered as unknown as OmpRuntimeSession);
    bridge.handle({
      type: "host_tool_call",
      id: "after-drain",
      toolCallId: "tool-after-drain",
      toolName: "mcpx__repo_read",
      arguments: {},
    });
    await flushMicrotasks();
    expect(recovered.results).toEqual([
      expect.objectContaining({ type: "host_tool_result", id: "after-drain" }),
    ]);
    await bridge.close();
  });

  test("observes cleanup rejection without consuming the ownership barrier", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const cleanup = Promise.withResolvers<void>();
      const failure = new OmpCleanupFailure("cleanup pending", cleanup.promise);
      cleanup.reject(new Error("cleanup failed"));
      await flushMicrotasks();
      expect(unhandled).toEqual([]);
      await expect(failure.cleanup).rejects.toThrow("cleanup failed");
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  test("keeps failed close ownership and rejects a mismatched OMP catalog", async () => {
    const connection = new FakeConnection(
      [{ name: "read", description: "Read", inputSchema: { type: "object" } }],
      { content: [] },
    );
    const bridge = await OmpHostToolsBridge.open(
      sessionConfig({ mcpServers: { repo: { type: "stdio", command: "repo-mcp" } } }),
      { connectMcp: async () => connection },
    );
    const runtime = new FakeRuntime();
    runtime.acceptedNames = [];
    await expect(bridge.bind(runtime as unknown as OmpRuntimeSession)).rejects.toThrow(
      "rejected the configured host tool catalog",
    );
    connection.closeError = new Error("close failed");
    await expect(bridge.close()).rejects.toThrow("cleanup failed");
    await expect(bridge.close()).rejects.toThrow("cleanup failed");
    expect(connection.closes).toBe(1);
  });

  test("stamps workspace ownership without trusting caller environment", () => {
    expect(
      withOmpWorkspaceIdentity({
        agentId: "agent-1",
        workspaceId: "workspace-1",
        provider: "omp-plugin",
        cwd: "/workspace",
        reason: "create" as const,
        purpose: "interactive" as const,
        env: { PASEO_WORKSPACE_ID: "spoofed" },
      }).env,
    ).toEqual({ PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "workspace-1" });
    expect(
      withOmpWorkspaceIdentity({
        agentId: "agent-legacy",
        workspaceId: null,
        env: { PASEO_AGENT_ID: "spoofed", PASEO_WORKSPACE_ID: "spoofed" },
      }).env,
    ).toEqual({ PASEO_AGENT_ID: "agent-legacy" });
  });

  test("keeps registered host tools out of the namespace OMP reclaims", async () => {
    // Two names that are valid at the source (within the 256-byte limit) but
    // overflow once namespaced, and that stay identical past the truncation
    // cut. Uniqueness then holds only because the truncated form carries a
    // per-tool digest.
    const sharedLongPrefix = `search_${"x".repeat(240)}`;
    const repo = new FakeConnection(
      [
        { name: "search", description: "Search", inputSchema: { type: "object" } },
        { name: `${sharedLongPrefix}a`, description: "Long A", inputSchema: { type: "object" } },
        { name: `${sharedLongPrefix}b`, description: "Long B", inputSchema: { type: "object" } },
      ],
      { content: [] },
    );
    const connector: OmpMcpConnector = async (name) =>
      name === "repo" ? repo : new FakeConnection([], { content: [] });
    const config = requiredServerConfig({
      repo: { type: "stdio", command: "repo-mcp" },
    });

    const bridge = await OmpHostToolsBridge.open(config, { connectMcp: connector });
    const runtime = new FakeRuntime();
    await bridge.bind(runtime as unknown as OmpRuntimeSession);

    // OMP's `isMCPToolName` claims the whole `mcp__` namespace, and every
    // `refreshMCPTools` deletes it before rebuilding from manager- and
    // extension-owned tools. A host tool named that way is accepted by
    // `set_host_tools` and then silently dropped, so it must never be used.
    // The literal prefix is OMP's contract, so it is spelled out rather than
    // imported from the constant this plugin controls.
    const registered = (runtime.catalogs[0] ?? []).map(({ name }) => name);
    expect(registered).toHaveLength(3);
    expect(registered.some((name) => name.startsWith("mcp__"))).toBe(false);
    expect(registered).toContain(`${HOST_TOOL_NAME_PREFIX}repo_search`);
    // Truncated names keep the prefix, stay unique, and stay within bounds.
    expect(new Set(registered).size).toBe(registered.length);
    for (const name of registered) {
      expect(name.startsWith(HOST_TOOL_NAME_PREFIX)).toBe(true);
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(256);
    }
  });
});
