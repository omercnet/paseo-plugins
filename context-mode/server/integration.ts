import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  type IntegrationAudit,
  LAUNCH_MARKER,
  type ProviderIntegration,
} from "../shared/contracts";
import {
  CONTEXT_MODE_PROVIDERS,
  type ContextModePlatform,
  ContextModeProviderSchema,
  contextModePlatformFor,
} from "../shared/providers";
import type { ContextModeSettings } from "../shared/settings";
import type { LaunchDescriptor } from "./binary";
import { serverArgs } from "./mcp-process";
import { resolveContextModeDataDir } from "./storage-discovery";

const AUDITED_PROVIDERS = [
  ...CONTEXT_MODE_PROVIDERS.map(({ provider }) => provider),
  "cursor",
  "pi",
  "omp",
  "omp-plugin",
];

type McpServer = {
  type: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
};

type CreateRequest = {
  config: { provider: string; internal?: boolean; mcpServers?: Readonly<Record<string, unknown>> };
  metadata?: Readonly<Record<string, unknown>>;
};

type OpenRequest = {
  provider: string;
  cwd: string;
  purpose: string;
  env: Readonly<Record<string, string>>;
  metadata: Readonly<Record<string, unknown>>;
  mcpServers: Readonly<Record<string, unknown>>;
};

export interface IntegrationDependencies {
  home?: string;
  pathExists?: (path: string) => Promise<boolean>;
  fileContains?: (path: string, text: string) => Promise<boolean>;
  env?: NodeJS.ProcessEnv;
  providers?: ProviderOverrides;
  claudeVersion?: (provider: string) => ClaudeVersionCheck;
  /** How long an open waits for an unknown Claude Code version before skipping the injection. */
  claudeVersionTimeoutMs?: number;
}

export type ProviderOverrides = Readonly<
  Record<string, { extends?: string; env?: Readonly<Record<string, string>> }>
>;

/** Structural slice of the hook/RPC `paseo` API; avoids a client-package import. */
export interface ProviderConfigSource {
  config: { get(): Promise<{ config: { providers?: unknown; plugins?: unknown } }> };
  providers?: { diagnostic(provider: string): Promise<{ diagnostic: string }> };
}

/** Paseo 0.20 hands MCP servers to Claude Code over stdin, which older Claude Code cannot read. */
export const CLAUDE_MCP_MIN_VERSION = "2.1.326";

export function claudeVersionOutdated(version: string): boolean {
  const found = version.split(".").map(Number);
  const minimum = CLAUDE_MCP_MIN_VERSION.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    if (found[index] !== minimum[index]) return found[index] < minimum[index];
  }
  return false;
}

export function outdatedClaudeWarning(version: string): string {
  return `Claude Code ${version} cannot load MCP servers from Paseo, so Context Mode is left off. Update Claude Code to ${CLAUDE_MCP_MIN_VERSION} or later.`;
}

export interface ClaudeVersionCheck {
  /** Undefined until `result` settles; null when Paseo reports no version. */
  version: string | null | undefined;
  result: Promise<string | null>;
}

export type ClaudeVersionLookup = (
  paseo: ProviderConfigSource | undefined,
  provider: string,
  fresh?: boolean,
) => ClaudeVersionCheck;

async function readClaudeVersion(
  paseo: ProviderConfigSource | undefined,
  provider: string,
): Promise<string | null> {
  try {
    const result = await paseo?.providers?.diagnostic(provider);
    return /^\s*Version:\s*(\d+\.\d+\.\d+)/m.exec(result?.diagnostic ?? "")?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Claude Code version per provider id, from the `Version:` row of Paseo's provider diagnostic so a
 * configured command is honored. Cached because each read runs the CLI.
 */
export function createClaudeVersionCheck(ttlMs = 5 * 60_000, now = Date.now): ClaudeVersionLookup {
  const checks = new Map<string, { at: number; check: ClaudeVersionCheck }>();
  return (paseo, provider, fresh = false) => {
    const cached = checks.get(provider);
    if (!fresh && cached && now() - cached.at < ttlMs) return cached.check;
    const check: ClaudeVersionCheck = {
      version: undefined,
      result: readClaudeVersion(paseo, provider),
    };
    void check.result.then((version) => {
      check.version = version;
    });
    checks.set(provider, { at: now(), check });
    return check;
  };
}

const CLAUDE_VERSION_WAIT_MS = 5_000;

/** The version once known, null when Paseo reports none, undefined when it did not arrive in time. */
async function claudeVersionWithin(
  check: ClaudeVersionCheck | undefined,
  timeoutMs: number,
): Promise<string | null | undefined> {
  if (!check) return null;
  if (check.version !== undefined) return check.version;
  const { promise: timeout, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, timeoutMs);
  try {
    return await Promise.race([check.result, timeout.then(() => undefined)]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads `agents.providers` from the daemon so a derived provider (`extends`) maps like its parent
 * and its own `env` (for example `CODEX_HOME`) locates its native config. Failures degrade to
 * "no overrides" (canonical provider behavior).
 */
export async function readProviderOverrides(
  paseo: ProviderConfigSource | undefined,
): Promise<ProviderOverrides> {
  try {
    const { config } = (await paseo?.config.get()) ?? {};
    const entries: Array<[string, { extends?: string; env?: Record<string, string> }]> = [];
    for (const [id, value] of Object.entries(config?.providers ?? {})) {
      if (typeof value !== "object" || value === null) continue;
      const { extends: parent, env } = value as { extends?: unknown; env?: unknown };
      entries.push([
        id,
        {
          ...(typeof parent === "string" ? { extends: parent } : {}),
          ...(typeof env === "object" && env !== null && !Array.isArray(env)
            ? {
                env: Object.fromEntries(
                  Object.entries(env).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string",
                  ),
                ),
              }
            : {}),
        },
      ]);
    }
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

/**
 * Mirrors Paseo's single-level `extends`: a derived provider maps like its parent, and its
 * effective env is the parent's override env overlaid with its own. `platform` is null when
 * Context Mode 2 cannot serve the provider over MCP.
 */
export function resolveProvider(
  id: string,
  providers: ProviderOverrides,
): { base: string; platform: ContextModePlatform | null; env: Record<string, string> } {
  const own = Object.hasOwn(providers, id) ? providers[id] : undefined;
  const parent = own?.extends ?? id;
  const inherited =
    parent !== id && Object.hasOwn(providers, parent) ? providers[parent] : undefined;
  const base = parent.startsWith("omp-plugin-") ? "omp-plugin" : parent;
  const supported = ContextModeProviderSchema.safeParse(base);
  const platform = supported.success ? contextModePlatformFor(supported.data) : null;
  return { base, platform, env: { ...inherited?.env, ...own?.env } };
}

type ProbeContext = {
  home: string;
  cwd?: string;
  env: Readonly<Record<string, string | undefined>>;
};

type NativeProbe =
  | { kind: "path"; path: string }
  | { kind: "file"; path: string; marker: string }
  | { kind: "omp-plugin"; path: string };

/**
 * Where `context-mode setup` (or the agent's own plugin install) registers Context Mode, with
 * config homes resolved as setup resolves them (an empty variable means unset).
 */
function nativeProbes(platform: ContextModePlatform, { home, cwd, env }: ProbeContext) {
  const probes: NativeProbe[] = [];
  const file = (path: string, marker = "context-mode") =>
    probes.push({ kind: "file", path, marker });
  switch (platform) {
    case "claude-code": {
      const claude = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
      file(join(claude, "plugins", "installed_plugins.json"), '"context-mode@context-mode"');
      file(join(claude, "settings.json"), '"context-mode@context-mode"');
      file(join(home, ".claude.json"), '"context-mode":');
      break;
    }
    case "codex": {
      const config = join(env.CODEX_HOME || join(home, ".codex"), "config.toml");
      file(config, "[mcp_servers.context-mode]");
      file(config, '[plugins."context-mode@context-mode"]');
      break;
    }
    case "copilot-cli": {
      const copilot = env.COPILOT_HOME || join(home, ".copilot");
      file(join(copilot, "mcp-config.json"), '"context-mode"');
      probes.push({ kind: "path", path: join(copilot, "hooks", "context-mode.json") });
      break;
    }
    case "opencode": {
      const opencode =
        env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
      const names = ["opencode.jsonc", "opencode.json"];
      for (const name of names) file(join(opencode, name));
      if (cwd) {
        for (const name of names) {
          file(join(cwd, name));
          file(join(cwd, ".opencode", name));
        }
      }
      break;
    }
  }
  return probes;
}

async function defaultPathExists(path: string): Promise<boolean> {
  try {
    const metadata = await stat(path);
    return metadata.isDirectory() || metadata.isFile();
  } catch {
    return false;
  }
}

/** Scan results per (path, marker); audit polls and agent creation repeat the same probes. */
const fileScans = new Map<string, { mtimeMs: number; size: number; found: boolean }>();

/** Streams the file, so a large `~/.claude.json` is still searched without loading it whole. */
async function defaultFileContains(path: string, text: string): Promise<boolean> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile()) return false;
    const { mtimeMs, size } = metadata;
    const key = `${path}\0${text}`;
    const cached = fileScans.get(key);
    if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.found;
    let found = false;
    let tail = "";
    for await (const chunk of createReadStream(path, { encoding: "utf8" })) {
      const window = tail + chunk;
      if (window.includes(text)) {
        found = true;
        break;
      }
      tail = window.slice(window.length - text.length + 1);
    }
    fileScans.set(key, { mtimeMs, size, found });
    return found;
  } catch {
    return false;
  }
}

/** OMP's plugin lock file; a larger one is not a lock file this probe understands. */
const OMP_LOCK_LIMIT = 1_024 * 1_024;

/** `omp plugin disable` keeps the entry and clears `enabled`; uninstall deletes it. */
const OmpLockSchema = z.object({
  plugins: z.object({ "context-mode": z.object({ enabled: z.literal(true) }) }),
});

/**
 * Whether OMP's lock file lists Context Mode as enabled. The file can hold other plugins'
 * settings, so only this boolean leaves the function, and any failure reads as not installed.
 */
export async function ompPluginEnabled(path: string): Promise<boolean> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > OMP_LOCK_LIMIT) return false;
    const handle = await open(path, "r");
    try {
      // One byte past the stat size tells a file that grew since from a complete read.
      const buffer = Buffer.alloc(metadata.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > metadata.size) return false;
      return OmpLockSchema.safeParse(JSON.parse(buffer.toString("utf8", 0, length))).success;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

async function anyProbeMatches(
  probes: readonly NativeProbe[],
  dependencies: IntegrationDependencies,
): Promise<boolean> {
  const pathExists = dependencies.pathExists ?? defaultPathExists;
  const fileContains = dependencies.fileContains ?? defaultFileContains;
  for (const probe of probes) {
    let matched: boolean;
    if (probe.kind === "path") matched = await pathExists(probe.path);
    else if (probe.kind === "file") matched = await fileContains(probe.path, probe.marker);
    else matched = await ompPluginEnabled(probe.path);
    if (matched) return true;
  }
  return false;
}

function nativeIntegrationDetected(
  platform: ContextModePlatform,
  context: ProbeContext,
  dependencies: IntegrationDependencies,
): Promise<boolean> {
  return anyProbeMatches(nativeProbes(platform, context), dependencies);
}

/** Providers Paseo cannot inject: their own Context Mode install is reported, nothing more. */
interface HostOnlyPolicy {
  probes(context: ProbeContext): NativeProbe[];
  installed: string;
  missing: string;
}

function piProbes({ home, cwd, env }: ProbeContext): NativeProbe[] {
  // `pi install npm:context-mode` lists the package in Pi's settings, user or project level.
  const agentDir = env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
  const probes: NativeProbe[] = [
    { kind: "file", path: join(agentDir, "settings.json"), marker: "context-mode" },
  ];
  if (cwd)
    probes.push({ kind: "file", path: join(cwd, ".pi", "settings.json"), marker: "context-mode" });
  return probes;
}

function ompProbes({ home, cwd, env }: ProbeContext): NativeProbe[] {
  const configDir = join(home, env.PI_CONFIG_DIR || ".omp");
  const agentDir = env.PI_CODING_AGENT_DIR || join(configDir, "agent");
  const probes: NativeProbe[] = [
    // `omp plugin install context-mode` records itself here; an MCP-config install is in mcp.json.
    { kind: "omp-plugin", path: join(configDir, "plugins", "omp-plugins.lock.json") },
    { kind: "file", path: join(agentDir, "mcp.json"), marker: '"context-mode"' },
  ];
  if (cwd)
    probes.push({ kind: "file", path: join(cwd, ".omp", "mcp.json"), marker: '"context-mode"' });
  return probes;
}

const OMP_POLICY: HostOnlyPolicy = {
  probes: ompProbes,
  installed:
    "OMP runs its own Context Mode, so Paseo injects nothing. From Context Mode 2.2, OMP records its sessions in the shared store, so they appear in Savings; 1.x sessions do not.",
  missing:
    "OMP runs Context Mode itself, as its own plugin or from its MCP config, so Paseo cannot inject it. Install Context Mode 2.2 or later in OMP with `omp plugin install context-mode`.",
};

const HOST_ONLY: Readonly<Record<string, HostOnlyPolicy>> = {
  pi: {
    probes: piProbes,
    installed:
      "Context Mode runs inside Pi as its own extension, so Paseo injects nothing. Pi records its sessions in the shared store, so they appear in Savings.",
    missing:
      "Context Mode 2 runs inside Pi only as an extension, so Paseo cannot inject it. Install it in Pi with `pi install npm:context-mode`.",
  },
  omp: OMP_POLICY,
  "omp-plugin": OMP_POLICY,
};

const UNSUPPORTED_DETAIL: Readonly<Record<string, string>> = {
  cursor: "Context Mode 2 dropped Cursor, so nothing is injected.",
};

async function hostOnlyIntegration(
  base: string,
  context: ProbeContext,
  dependencies: IntegrationDependencies,
): Promise<Pick<ProviderIntegration, "activation" | "detail"> | null> {
  if (Object.hasOwn(HOST_ONLY, base)) {
    const policy = HOST_ONLY[base];
    const installed = await anyProbeMatches(policy.probes(context), dependencies);
    return installed
      ? { activation: "native", detail: policy.installed }
      : { activation: "disabled", detail: policy.missing };
  }
  if (Object.hasOwn(UNSUPPORTED_DETAIL, base)) {
    return { activation: "disabled", detail: UNSUPPORTED_DETAIL[base] };
  }
  return null;
}

const ACTIVATION_DETAIL: Readonly<Record<ProviderIntegration["activation"], string>> = {
  native:
    "Context Mode is already registered natively for this provider, so duplicate MCP injection is disabled. Already-running agents may need a provider refresh or restart to load it.",
  mcp: "Paseo adds the Context Mode MCP server each time an agent opens, for agents created since this plugin version. It is never saved on the agent, so it follows provider switches and setting changes. Agents created earlier keep the MCP configuration they were created with.",
  disabled:
    "Automatic activation is off, so agents open without the Context Mode server. Servers saved on agents by earlier plugin versions stay.",
};

export async function createIntegrationAudit(
  settings: ContextModeSettings,
  dependencies: IntegrationDependencies = {},
): Promise<IntegrationAudit> {
  const home = dependencies.home ?? homedir();
  const hostEnvironment = dependencies.env ?? process.env;
  const configured = dependencies.providers ?? {};
  const derived = Object.keys(configured).filter((id) => !AUDITED_PROVIDERS.includes(id));
  const providers: ProviderIntegration[] = [];
  for (const provider of [...AUDITED_PROVIDERS, ...derived]) {
    const { base, platform, env } = resolveProvider(provider, configured);
    if (platform === null) {
      const row = await hostOnlyIntegration(
        base,
        { home, env: { ...hostEnvironment, ...env } },
        dependencies,
      );
      if (row) providers.push({ provider, platform, ...row });
      continue;
    }
    const nativeChecked = settings.autoInject && settings.preferNativeIntegrations;
    const native =
      nativeChecked &&
      (await nativeIntegrationDetected(
        platform,
        { home, env: { ...hostEnvironment, ...env } },
        dependencies,
      ));
    let activation: ProviderIntegration["activation"] = "disabled";
    if (settings.autoInject) activation = native ? "native" : "mcp";
    const row: ProviderIntegration = {
      provider,
      platform,
      activation,
      detail: ACTIVATION_DETAIL[activation],
    };
    if (activation === "mcp" && platform === "claude-code") {
      const version = await dependencies.claudeVersion?.(provider).result;
      if (version && claudeVersionOutdated(version)) row.warning = outdatedClaudeWarning(version);
    }
    providers.push(row);
  }
  return { providers };
}

/**
 * Marks a new agent for launch injection. Internal helpers are left alone, and so is an agent
 * created with its own `context-mode` server, which a launch server of that name would collide with.
 */
export function markForLaunchInjection<T extends CreateRequest>(request: T): T {
  if (request.config.internal || Object.hasOwn(request.config.mcpServers ?? {}, "context-mode")) {
    return request;
  }
  return { ...request, metadata: { ...request.metadata, [LAUNCH_MARKER]: true } };
}

/** A marked agent opened to run, not to read its history. */
export function launchInjectionCandidate(request: Pick<OpenRequest, "purpose" | "metadata">) {
  return request.purpose === "interactive" && request.metadata[LAUNCH_MARKER] === true;
}

/**
 * Adds the server to the agent's launch, never to its saved config, so it follows resumes,
 * restarts and provider switches, and goes away with the plugin.
 */
export async function injectContextModeOnOpen<T extends OpenRequest>(
  request: T,
  settings: ContextModeSettings,
  launch: LaunchDescriptor,
  dependencies: IntegrationDependencies = {},
): Promise<T> {
  // Newer Paseo releases say whether this open accepts MCP servers; 0.20.3 leaves it out.
  const { capabilities } = request as T & { capabilities?: { mcpServers?: boolean } };
  if (
    !settings.autoInject ||
    !launchInjectionCandidate(request) ||
    capabilities?.mcpServers === false
  ) {
    return request;
  }
  const { platform, env } = resolveProvider(request.provider, dependencies.providers ?? {});
  if (platform === null) return request;
  if (platform === "claude-code") {
    // A cold cache must not let an old Claude Code through (Paseo refuses its MCP servers and the
    // open fails), so wait for the version, briefly. A timeout skips the injection.
    const version = await claudeVersionWithin(
      dependencies.claudeVersion?.(request.provider),
      dependencies.claudeVersionTimeoutMs ?? CLAUDE_VERSION_WAIT_MS,
    );
    if (version === undefined || (version && claudeVersionOutdated(version))) return request;
  }
  if (
    settings.preferNativeIntegrations &&
    (await nativeIntegrationDetected(
      platform,
      {
        home: dependencies.home ?? homedir(),
        cwd: request.cwd,
        env: { ...(dependencies.env ?? process.env), ...env, ...request.env },
      },
      dependencies,
    ))
  ) {
    return request;
  }
  const server: McpServer = {
    type: "stdio",
    ...serverArgs(launch, platform),
    // Agents may start with a different environment than this daemon. Pin the host or provider
    // store, never a per-request one, so the dashboard, Resume and Forget reach what agents write.
    env: {
      ...launch.env,
      CONTEXT_MODE_DATA_DIR: resolveContextModeDataDir(
        { ...(dependencies.env ?? process.env), ...env },
        dependencies.home ?? homedir(),
      ),
    },
  };
  return { ...request, mcpServers: { ...request.mcpServers, "context-mode": server } };
}
