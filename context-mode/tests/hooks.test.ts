import { expect, test, vi } from "vitest";
import contribute from "../index.server";
import { LAUNCH_MARKER } from "../shared/contracts";
import { ContextModeSettingsSchema } from "../shared/settings";

vi.mock("../server/binary", () => ({
  resolveContextModeBinary: async () => ({
    state: "found",
    path: "/bin/context-mode",
    source: "path",
    launch: { program: "/bin/context-mode", args: [] },
  }),
}));

type Hook = (input: { request: unknown }, context: { paseo: unknown }) => Promise<unknown>;

function capture() {
  const hooks = new Map<string, Hook>();
  const server = {
    registerSettings: () => ({
      read: async () => ({
        status: "ready",
        revision: "test",
        values: ContextModeSettingsSchema.parse({ preferNativeIntegrations: false }),
      }),
      subscribe: () => () => {},
    }),
    handle: () => {},
    addHook: (name: string, handler: Hook) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  };
  const stop = contribute(server as never);
  return { hooks, stop };
}

const paseo = {
  config: {
    get: async () => ({
      config: { providers: { "claude-work": { extends: "claude" } } },
    }),
  },
};

function openRequest(metadata: Record<string, unknown>) {
  return {
    agentId: "agent-1",
    provider: "claude-work",
    cwd: "/work",
    reason: "resume",
    purpose: "interactive",
    env: {},
    metadata,
    tools: [],
    mcpServers: {},
  };
}

test("registers the create and open hooks and removes them on stop", () => {
  const { hooks, stop } = capture();
  expect([...hooks.keys()]).toEqual(["agent.create.before", "agent.open.before"]);
  stop();
  expect(hooks.size).toBe(0);
});

test("agent.create.before marks the new agent for launch injection", async () => {
  const hook = capture().hooks.get("agent.create.before");
  const result = await hook?.(
    { request: { config: { provider: "claude", cwd: "/work" }, metadata: {} } },
    { paseo },
  );
  expect(result).toMatchObject({ metadata: { [LAUNCH_MARKER]: true } });
});

test("agent.open.before injects into marked agents through the hook context", async () => {
  const hook = capture().hooks.get("agent.open.before");
  const result = (await hook?.({ request: openRequest({ [LAUNCH_MARKER]: true }) }, { paseo })) as {
    mcpServers: Record<string, unknown>;
  };

  expect(result.mcpServers["context-mode"]).toEqual({
    type: "stdio",
    command: "/bin/context-mode",
    args: ["server", "--agent", "claude-code"],
    env: { CONTEXT_MODE_DATA_DIR: expect.any(String) },
  });
  expect(await hook?.({ request: openRequest({}) }, { paseo })).toBeUndefined();
});
