import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createClaudeVersionCheck,
  createIntegrationAudit,
  injectContextModeOnOpen,
  markForLaunchInjection,
  ompPluginEnabled,
  readProviderOverrides,
} from "../server/integration";
import { LAUNCH_MARKER } from "../shared/contracts";
import { ContextModeSettingsSchema } from "../shared/settings";

const launch = {
  program: "/usr/bin/node",
  args: ["/plugin/node_modules/context-mode/cli.mjs"],
};

const settings = ContextModeSettingsSchema.parse({});
const noNative = {
  home: "/home/test",
  env: {},
  pathExists: async () => false,
  fileContains: async () => false,
};

function server(platform: string, env: Record<string, string> = {}) {
  return {
    type: "stdio",
    command: "/usr/bin/node",
    args: ["/plugin/node_modules/context-mode/cli.mjs", "server", "--agent", platform],
    env: { CONTEXT_MODE_DATA_DIR: "/home/test/.context-mode", ...env },
  };
}

function open(
  provider: string,
  overrides: {
    cwd?: string;
    purpose?: string;
    env?: Record<string, string>;
    metadata?: Record<string, unknown>;
    capabilities?: { mcpServers: boolean };
  } = {},
) {
  return {
    provider,
    cwd: "/work",
    purpose: "interactive",
    env: {},
    metadata: { [LAUNCH_MARKER]: true },
    mcpServers: {},
    ...overrides,
  };
}

describe("provider-aware Context Mode activation", () => {
  test.each([
    ["claude", "claude-code"],
    ["codex", "codex"],
    ["copilot", "copilot-cli"],
    ["opencode", "opencode"],
  ])("injects the v2 MCP server for %s as --agent %s", async (provider, platform) => {
    const result = await injectContextModeOnOpen(open(provider), settings, launch, noNative);

    expect(result.mcpServers).toEqual({ "context-mode": server(platform) });
  });

  test.each(["cursor", "pi", "omp", "omp-plugin", "omp-plugin-team", "acp"])(
    "leaves %s unchanged",
    async (provider) => {
      const request = open(provider);

      expect(await injectContextModeOnOpen(request, settings, launch, noNative)).toBe(request);
    },
  );

  test("keeps the request env and adds the launch env to the server", async () => {
    const request = open("codex", { env: { KEEP: "yes" } });
    const result = await injectContextModeOnOpen(
      request,
      settings,
      { ...launch, env: { ELECTRON_RUN_AS_NODE: "1" } },
      noNative,
    );

    expect(result.env).toBe(request.env);
    expect(result.mcpServers).toEqual({
      "context-mode": server("codex", { ELECTRON_RUN_AS_NODE: "1" }),
    });
  });

  test("pins the data dir agents write to: the provider's, never a per-request one", async () => {
    const inject = async (
      env: Record<string, string>,
      providers: Record<string, { extends: string; env?: Record<string, string> }>,
    ) => {
      const result = await injectContextModeOnOpen(open("claude-work", { env }), settings, launch, {
        ...noNative,
        providers,
      });
      return (result.mcpServers as Record<string, { env: Record<string, string> }>)["context-mode"]
        ?.env;
    };

    expect(await inject({}, { "claude-work": { extends: "claude" } })).toEqual({
      CONTEXT_MODE_DATA_DIR: "/home/test/.context-mode",
    });
    expect(
      await inject(
        {},
        { "claude-work": { extends: "claude", env: { CONTEXT_MODE_DATA_DIR: "/srv/work" } } },
      ),
    ).toEqual({ CONTEXT_MODE_DATA_DIR: "/srv/work" });
    expect(
      await inject(
        { CONTEXT_MODE_DATA_DIR: "/srv/request" },
        { "claude-work": { extends: "claude", env: { CONTEXT_MODE_DATA_DIR: "/srv/work" } } },
      ),
    ).toEqual({ CONTEXT_MODE_DATA_DIR: "/srv/work" });
  });

  test("marks new agents, except internal ones and those created with their own server", () => {
    const plain = { config: { provider: "codex" }, metadata: { other: 1 } };
    const internal = { config: { provider: "claude", internal: true } };
    const own = {
      config: {
        provider: "codex",
        mcpServers: { "context-mode": { type: "http", url: "https://context.example.test/mcp" } },
      },
    };

    expect(markForLaunchInjection(plain).metadata).toEqual({ other: 1, [LAUNCH_MARKER]: true });
    expect(markForLaunchInjection(internal)).toBe(internal);
    expect(markForLaunchInjection(own)).toBe(own);
  });

  test("skips unmarked agents, history opens, opens without MCP, and activation off", async () => {
    for (const request of [
      open("claude", { metadata: {} }),
      open("claude", { purpose: "history" }),
      open("claude", { capabilities: { mcpServers: false } }),
    ]) {
      expect(await injectContextModeOnOpen(request, settings, launch, noNative)).toBe(request);
    }
    const request = open("claude");
    expect(
      await injectContextModeOnOpen(
        request,
        ContextModeSettingsSchema.parse({ autoInject: false }),
        launch,
        noNative,
      ),
    ).toBe(request);
  });

  test("skips Claude Code known to predate MCP over stdin", async () => {
    const versioned = (version: string | null | undefined) => ({
      ...noNative,
      claudeVersion: () => ({ version, result: Promise.resolve(version ?? null) }),
    });
    const request = open("claude");

    expect(await injectContextModeOnOpen(request, settings, launch, versioned("2.1.325"))).toBe(
      request,
    );
    for (const version of ["2.1.326", "2.2.0", null, undefined]) {
      const result = await injectContextModeOnOpen(request, settings, launch, versioned(version));
      expect(result.mcpServers).toHaveProperty("context-mode");
    }
  });

  test("waits for a cold Claude Code version before deciding", async () => {
    const cold = (result: Promise<string | null>, claudeVersionTimeoutMs = 1_000) => ({
      ...noNative,
      claudeVersionTimeoutMs,
      claudeVersion: () => ({ version: undefined, result }),
    });
    const request = open("claude");

    expect(
      await injectContextModeOnOpen(request, settings, launch, cold(Promise.resolve("2.1.300"))),
    ).toBe(request);
    const current = await injectContextModeOnOpen(
      request,
      settings,
      launch,
      cold(Promise.resolve("2.1.400")),
    );
    expect(current.mcpServers).toHaveProperty("context-mode");
    expect(
      await injectContextModeOnOpen(request, settings, launch, cold(new Promise(() => {}), 10)),
    ).toBe(request);
  });
});

describe("Claude Code version check", () => {
  test("reads Paseo's diagnostic once per provider until the cache expires", async () => {
    let time = 0;
    const diagnostic = vi.fn(async (provider: string) => ({
      diagnostic: `Claude Code\n  Binary: ${provider}\n  Version: 2.1.300 (Claude Code)\n  Auth: ok`,
    }));
    const paseo = { config: { get: async () => ({ config: {} }) }, providers: { diagnostic } };
    const check = createClaudeVersionCheck(1_000, () => time);

    const first = check(paseo, "claude");
    expect(first.version).toBeUndefined();
    expect(await first.result).toBe("2.1.300");
    expect(check(paseo, "claude").version).toBe("2.1.300");
    expect(diagnostic).toHaveBeenCalledOnce();

    time = 1_000;
    await check(paseo, "claude").result;
    await check(paseo, "claude", true).result;
    expect(diagnostic).toHaveBeenCalledTimes(3);
    expect(await check(undefined, "other").result).toBeNull();
  });
});

describe("native registration detection", () => {
  async function detected(
    provider: string,
    match: (path: string, marker: string) => boolean,
    options: { cwd?: string; env?: Record<string, string>; exists?: string } = {},
  ) {
    const request = open(provider, { cwd: options.cwd ?? "" });
    const result = await injectContextModeOnOpen(request, settings, launch, {
      home: "/home/test",
      env: options.env ?? {},
      pathExists: async (path) => path === options.exists,
      fileContains: async (path, marker) => match(path, marker),
    });
    return result === request;
  }

  test("finds the Claude Code marketplace plugin and user MCP entries", async () => {
    expect(
      await detected(
        "claude",
        (path, marker) =>
          path === join("/home/test", ".claude", "plugins", "installed_plugins.json") &&
          marker === '"context-mode@context-mode"',
      ),
    ).toBe(true);
    expect(
      await detected(
        "claude",
        (path, marker) =>
          path === join("/home/test", ".claude.json") && marker === '"context-mode":',
      ),
    ).toBe(true);
    expect(
      await detected(
        "claude",
        (path) => path === join("/srv/claude", "plugins", "installed_plugins.json"),
        { env: { CLAUDE_CONFIG_DIR: "/srv/claude" } },
      ),
    ).toBe(true);
  });

  test("finds the Claude user MCP entry at the end of a ~/.claude.json over 1 MiB", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-context-mode-home-"));
    const create = () => {
      const request = open("claude");
      return injectContextModeOnOpen(request, settings, launch, { home, env: {} }).then(
        (result) => result === request,
      );
    };
    try {
      const history = JSON.stringify("x".repeat(2 * 1024 * 1024));
      await writeFile(join(home, ".claude.json"), `{"history":${history}}`);
      expect(await create()).toBe(false);

      // A later native install is seen even though the earlier scan was a miss.
      await writeFile(
        join(home, ".claude.json"),
        `{"history":${history},"mcpServers":{"context-mode":{}}}`,
      );
      expect(await create()).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("finds the Codex config.toml MCP entry or plugin under CODEX_HOME", async () => {
    const config = join("/srv/codex", "config.toml");
    for (const section of ["[mcp_servers.context-mode]", '[plugins."context-mode@context-mode"]']) {
      expect(
        await detected("codex", (path, marker) => path === config && marker === section, {
          env: { CODEX_HOME: "/srv/codex" },
        }),
      ).toBe(true);
    }
  });

  test("finds the Copilot MCP entry or setup hook file", async () => {
    expect(
      await detected(
        "copilot",
        (path) => path === join("/home/test", ".copilot", "mcp-config.json"),
      ),
    ).toBe(true);
    expect(
      await detected("copilot", () => false, {
        exists: join("/home/test", ".copilot", "hooks", "context-mode.json"),
      }),
    ).toBe(true);
  });

  test("finds the OpenCode plugin in global and project config", async () => {
    expect(
      await detected("opencode", (path) => path === join("/srv/oc", "opencode.json"), {
        env: { OPENCODE_CONFIG_DIR: "/srv/oc", XDG_CONFIG_HOME: "/srv/xdg" },
      }),
    ).toBe(true);
    expect(
      await detected(
        "opencode",
        (path) => path === join("/srv/xdg", "opencode", "opencode.jsonc"),
        {
          env: { XDG_CONFIG_HOME: "/srv/xdg" },
        },
      ),
    ).toBe(true);
    expect(
      await detected("opencode", (path) => path === join("/work", ".opencode", "opencode.json"), {
        cwd: "/work",
      }),
    ).toBe(true);
  });

  test("is skipped when native integrations are not preferred", async () => {
    const result = await injectContextModeOnOpen(
      open("claude"),
      ContextModeSettingsSchema.parse({ preferNativeIntegrations: false }),
      launch,
      { ...noNative, fileContains: async () => true },
    );

    expect(result.mcpServers).toEqual({ "context-mode": server("claude-code") });
  });
});

describe("integration audit", () => {
  test("reports supported mappings and unsupported providers", async () => {
    const audit = await createIntegrationAudit(settings, {
      ...noNative,
      fileContains: async (path) => path === join("/home/test", ".codex", "config.toml"),
    });

    expect(
      audit.providers.map(({ provider, platform, activation }) => [provider, platform, activation]),
    ).toEqual([
      ["claude", "claude-code", "mcp"],
      ["codex", "codex", "native"],
      ["copilot", "copilot-cli", "mcp"],
      ["opencode", "opencode", "mcp"],
      ["cursor", null, "disabled"],
      ["pi", null, "disabled"],
      ["omp", null, "disabled"],
      ["omp-plugin", null, "disabled"],
    ]);
  });

  test("reports every provider disabled when automatic activation is off", async () => {
    const audit = await createIntegrationAudit(
      ContextModeSettingsSchema.parse({ autoInject: false }),
      noNative,
    );
    expect(audit.providers.every(({ activation }) => activation === "disabled")).toBe(true);
  });

  test("warns when the Claude Code that MCP rows rely on is too old", async () => {
    const claudeRow = async (version: string) => {
      const audit = await createIntegrationAudit(settings, {
        ...noNative,
        claudeVersion: () => ({ version, result: Promise.resolve(version) }),
      });
      return audit.providers[0];
    };

    expect((await claudeRow("2.1.200")).warning).toContain("Claude Code 2.1.200");
    expect((await claudeRow("2.1.326")).warning).toBeUndefined();
  });

  test("reports Pi's own extension and OMP's own server as native, never injected", async () => {
    const piSettings = join("/srv/pi-agent", "settings.json");
    const ompMcp = join("/home/test", ".omp", "agent", "mcp.json");
    const audit = await createIntegrationAudit(settings, {
      ...noNative,
      env: { PI_CODING_AGENT_DIR: "/srv/pi-agent" },
      fileContains: async (path, marker) =>
        (path === piSettings && marker === "context-mode") ||
        (path === ompMcp && marker === '"context-mode"'),
    });
    const row = (id: string) => audit.providers.find(({ provider }) => provider === id);
    expect(row("pi")).toMatchObject({ platform: null, activation: "native" });
    expect(row("cursor")).toMatchObject({ platform: null, activation: "disabled" });

    // OMP honours the same agent-dir variable; without it OMP's default dir is probed.
    const omp = await createIntegrationAudit(settings, {
      ...noNative,
      fileContains: async (path) => path === ompMcp,
    });
    expect(omp.providers.find(({ provider }) => provider === "omp")).toMatchObject({
      activation: "native",
    });
    expect(omp.providers.find(({ provider }) => provider === "omp-plugin")).toMatchObject({
      activation: "native",
    });
    expect(omp.providers.find(({ provider }) => provider === "pi")).toMatchObject({
      activation: "disabled",
    });
  });

  test("reports OMP's own enabled Context Mode plugin as native, read from its real lock file", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-context-mode-home-"));
    try {
      const plugins = join(home, ".omp-work", "plugins");
      await mkdir(plugins, { recursive: true });
      const lock = (enabled: boolean) =>
        writeFile(
          join(plugins, "omp-plugins.lock.json"),
          JSON.stringify({ plugins: { "context-mode": { version: "2.2.0", enabled } } }),
        );
      const omp = async () => {
        const audit = await createIntegrationAudit(settings, {
          home,
          env: { PI_CONFIG_DIR: ".omp-work" },
        });
        return ["omp", "omp-plugin"].map((id) =>
          audit.providers.find(({ provider }) => provider === id),
        );
      };

      await lock(true);
      for (const row of await omp()) {
        expect(row).toMatchObject({ platform: null, activation: "native" });
        expect(row?.detail).toContain("appear in Savings");
      }
      // `omp plugin disable` keeps the entry with enabled false.
      await lock(false);
      for (const row of await omp()) {
        expect(row).toMatchObject({ platform: null, activation: "disabled" });
        expect(row?.detail).toContain("`omp plugin install context-mode`");
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("reads only an enabled context-mode entry from a bounded, well-formed OMP lock file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-context-mode-omp-lock-"));
    const lockOf = (plugins: unknown) => JSON.stringify({ plugins, settings: {} });
    const cases: [string, string, boolean][] = [
      ["enabled", lockOf({ "context-mode": { enabled: true } }), true],
      ["disabled", lockOf({ "context-mode": { enabled: false } }), false],
      ["missing", lockOf({ other: { enabled: true } }), false],
      ["suffixed", lockOf({ "context-mode-x": { enabled: true } }), false],
      ["scoped", lockOf({ "@s/context-mode": { enabled: true } }), false],
      ["malformed", '{"plugins":{"context-mode":{"enabled":true}', false],
      [
        "oversized",
        `${lockOf({ "context-mode": { enabled: true } })}${" ".repeat(1_024 * 1_024)}`,
        false,
      ],
    ];
    try {
      for (const [name, content, expected] of cases) {
        const path = join(dir, `${name}.json`);
        await writeFile(path, content);
        expect(await ompPluginEnabled(path), name).toBe(expected);
      }
      expect(await ompPluginEnabled(join(dir, "absent.json"))).toBe(false);
      expect(await ompPluginEnabled(dir)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("never injects into Pi or OMP agents, even with their own install present", async () => {
    for (const provider of ["pi", "omp", "omp-plugin"]) {
      const request = open(provider);
      expect(
        await injectContextModeOnOpen(request, settings, launch, {
          ...noNative,
          fileContains: async () => true,
        }),
      ).toBe(request);
    }
  });
});

describe("providers derived through extends", () => {
  const providers = {
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/srv/claude-work" } },
    "codex-full-access": { extends: "codex" },
    "pi-work": { extends: "pi" },
    mystery: { extends: "acp" },
  };

  test("inject with the parent's agent id", async () => {
    const result = await injectContextModeOnOpen(open("codex-full-access"), settings, launch, {
      ...noNative,
      providers,
    });

    expect(result.mcpServers).toEqual({ "context-mode": server("codex") });
  });

  test("probe native registrations under the derived provider's config dir", async () => {
    const request = open("claude-work");
    const result = await injectContextModeOnOpen(request, settings, launch, {
      ...noNative,
      providers,
      fileContains: async (path) =>
        path === join("/srv/claude-work", "plugins", "installed_plugins.json"),
    });

    expect(result).toBe(request);
  });

  test("leave providers extending an unsupported base unchanged", async () => {
    for (const provider of ["mystery", "pi-work"]) {
      const request = open(provider);
      expect(
        await injectContextModeOnOpen(request, settings, launch, { ...noNative, providers }),
      ).toBe(request);
    }
  });

  test("are audited after the canonical rows; unknown bases are skipped", async () => {
    const audit = await createIntegrationAudit(settings, {
      ...noNative,
      providers,
      fileContains: async (path) =>
        path === join("/srv/claude-work", "plugins", "installed_plugins.json"),
    });

    expect(audit.providers.slice(-3)).toMatchObject([
      { provider: "claude-work", platform: "claude-code", activation: "native" },
      { provider: "codex-full-access", platform: "codex", activation: "mcp" },
      { provider: "pi-work", platform: null, activation: "disabled" },
    ]);
    expect(audit.providers.find(({ provider }) => provider === "claude")).toMatchObject({
      activation: "mcp",
    });
  });
});

describe("readProviderOverrides", () => {
  test("keeps only string extends and string env values", async () => {
    const paseo = {
      config: {
        get: async () => ({
          config: {
            providers: {
              a: { extends: "claude", env: { X: "1", Y: 2 } },
              b: { extends: 5, env: "bad" },
              c: null,
            },
          },
        }),
      },
    };

    expect(await readProviderOverrides(paseo)).toEqual({
      a: { extends: "claude", env: { X: "1" } },
      b: {},
    });
  });

  test("falls back to no overrides when the daemon config cannot be read", async () => {
    const paseo = {
      config: {
        get: async () => {
          throw new Error("offline");
        },
      },
    };

    expect(await readProviderOverrides(paseo)).toEqual({});
    expect(await readProviderOverrides(undefined)).toEqual({});
  });
});
