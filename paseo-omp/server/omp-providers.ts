import type { Dir } from "node:fs";
import { mkdir, opendir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isOmpProfileName, type OmpProvider, type OmpStore } from "../shared/omp-store";
import { paseoHomeDir } from "./paths";
import { OmpPublicError } from "./security";

type Paseo = PluginHandlerContext["paseo"];
type DaemonConfig = Awaited<ReturnType<Paseo["config"]["get"]>>["config"];
type DaemonConfigPatch = Parameters<Paseo["config"]["patch"]>[0];

/** The parts of a daemon `agents.providers` entry that decide whether and where it runs OMP. */
const ProviderEntrySchema = z.object({
  extends: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  command: z.array(z.string()).optional(),
});
type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

function providerEntry(raw: unknown): ProviderEntry {
  const entry = ProviderEntrySchema.safeParse(raw ?? {});
  return entry.success ? entry.data : {};
}

/** The store a launch selects. As in OMP, `--profile` beats the env, and a profile beats a directory. */
function launchStore({ env = {}, command = [] }: ProviderEntry): OmpStore | undefined {
  const flag = command.findIndex((arg) => arg === "--profile" || arg.startsWith("--profile="));
  const profile =
    flag < 0
      ? (env.OMP_PROFILE ?? env.PI_PROFILE)
      : command[flag] === "--profile"
        ? command[flag + 1]
        : command[flag].slice("--profile=".length);
  if (profile !== undefined) return isOmpProfileName(profile) ? { profile } : undefined;
  const agentDir = env.PI_CODING_AGENT_DIR;
  return agentDir && isAbsolute(agentDir) ? { agentDir } : undefined;
}

/**
 * Paseo's `omp` and every configured provider extending it, each with the OMP store it launches.
 * A derived provider runs with `omp`'s env under its own, and its own command if it has one.
 */
export function ompProvidersFromConfig(
  providers: Readonly<Record<string, unknown>>,
): OmpProvider[] {
  const base = providerEntry(providers.omp);
  const derived = Object.keys(providers).filter(
    (id) => id !== "omp" && providerEntry(providers[id]).extends === "omp",
  );
  return ["omp", ...derived].map((id) => {
    const entry = id === "omp" ? base : providerEntry(providers[id]);
    const store = launchStore({
      env: { ...base.env, ...entry.env },
      command: entry.command ?? base.command,
    });
    return store ? { id, store } : { id };
  });
}

export async function resolveListOmpProviders(paseo: Paseo): Promise<{ providers: OmpProvider[] }> {
  const { config } = await paseo.config.get();
  return { providers: ompProvidersFromConfig(config.providers) };
}

export async function isOmpProviderId(paseo: Paseo, provider: string): Promise<boolean> {
  if (provider === "omp") return true;
  return (await resolveListOmpProviders(paseo)).providers.some((entry) => entry.id === provider);
}

const MAX_PROFILES = 128;
const MAX_DIRECTORY_ENTRIES = 4_096;
/** Daemon config accepts only these ids; a profile name with `.` or `_` cannot form one. */
const CONFIG_PROVIDER_ID = /^[a-z][a-z0-9-]*$/u;
const LEGACY_PROVIDER = "omp-plugin";
const LEGACY_MODEL_ID = "omp:model:";
const NATIVE_OPTION_PARAMS = ["sessionDir", "rpcTimeoutMs", "smolModel", "slowModel", "planModel"];
const ENABLED_MARKER = "native-omp-enabled.json";

function profilesDirectory(environment: NodeJS.ProcessEnv): string {
  return join(
    environment.HOME ?? environment.USERPROFILE ?? homedir(),
    environment.PI_CONFIG_DIR || ".omp",
    "profiles",
  );
}

/** Enumerate names only; never open profile configuration, databases, or credential files. */
export async function discoverOmpProfiles(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  let directory: Dir;
  try {
    directory = await opendir(profilesDirectory(environment));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new OmpPublicError("OMP profile directory could not be read");
  }
  const profiles: string[] = [];
  let count = 0;
  for await (const entry of directory) {
    if (++count > MAX_DIRECTORY_ENTRIES) {
      throw new OmpPublicError("OMP profile directory is too large");
    }
    if (entry.isDirectory() && isOmpProfileName(entry.name)) profiles.push(entry.name);
  }
  return profiles.sort().slice(0, MAX_PROFILES);
}

/** The provider the plugin writes for a profile, or undefined when its id is not a valid config id. */
function profileProvider(profile: string, environment: NodeJS.ProcessEnv) {
  const id = `omp-${profile}`;
  if (!CONFIG_PROVIDER_ID.test(id)) return undefined;
  const env = {
    OMP_PROFILE: profile,
    PI_CODING_AGENT_DIR: join(profilesDirectory(environment), profile, "agent"),
  };
  return { id, entry: { extends: "omp", label: `OMP · ${profile}`, env } };
}

/** `omp-plugin` becomes `omp` and `omp-plugin-<p>` becomes `omp-<p>`; other ids are unchanged. */
function nativeProviderId(provider: string): string {
  if (provider === LEGACY_PROVIDER) return "omp";
  return provider.startsWith(`${LEGACY_PROVIDER}-`)
    ? `omp-${provider.slice(LEGACY_PROVIDER.length + 1)}`
    : provider;
}

function isLegacyProvider(provider: string): boolean {
  return nativeProviderId(provider) !== provider;
}

/** An entry exactly as this plugin writes it, apart from being turned off. */
function isWrittenProfileProvider(
  id: string,
  raw: Readonly<Record<string, unknown>>,
  environment: NodeJS.ProcessEnv,
): boolean {
  if (!id.startsWith("omp-")) return false;
  const written = profileProvider(id.slice("omp-".length), environment);
  const { enabled: _enabled, ...entry } = raw;
  return written !== undefined && isDeepStrictEqual(entry, written.entry);
}

function nativeSelection<T extends { provider: string; model?: string }>(selection: T): T {
  const { model, ...rest } = selection;
  return {
    ...rest,
    provider: nativeProviderId(selection.provider),
    ...(model !== undefined && !model.startsWith(LEGACY_MODEL_ID) ? { model } : {}),
  } as T;
}

type AgentProfile = NonNullable<DaemonConfig["agentProfiles"]>[number];

/** Native `omp` accepts only the role-model and session params of the old launch options. */
function nativeAgentProfile(profile: AgentProfile): AgentProfile {
  const { featureValues, options, ...rest } = nativeSelection(profile);
  const params = { ...featureValues, ...options }.params;
  const native =
    params && typeof params === "object"
      ? Object.fromEntries(
          Object.entries(params).filter(([key]) => NATIVE_OPTION_PARAMS.includes(key)),
        )
      : {};
  return Object.keys(native).length > 0 ? { ...rest, options: native } : rest;
}

/**
 * The one config patch that moves this host onto native `omp`: turn `omp` on (first run only),
 * write an `omp-<profile>` provider per profile, drop the ones this plugin wrote for profiles that
 * are gone, drop `omp-plugin*` entries, and point agent profiles and metadata generation at the
 * native ids. Undefined when the config already matches.
 */
export function ompProviderConfigPatch(
  config: DaemonConfig,
  profiles: readonly string[],
  { enableOmp, environment = process.env }: { enableOmp: boolean; environment?: NodeJS.ProcessEnv },
): DaemonConfigPatch | undefined {
  const providers: Record<string, Record<string, unknown>> = {};
  if (enableOmp && config.providers.omp?.enabled !== true) providers.omp = { enabled: true };
  const written = new Set<string>();
  for (const profile of profiles) {
    const desired = profileProvider(profile, environment);
    if (!desired) continue;
    written.add(desired.id);
    const current = config.providers[desired.id];
    if (current === undefined) {
      providers[desired.id] = desired.entry;
      continue;
    }
    const { extends: base, env } = providerEntry(current);
    if (base !== "omp") continue;
    if (
      env?.OMP_PROFILE !== desired.entry.env.OMP_PROFILE ||
      env?.PI_CODING_AGENT_DIR !== desired.entry.env.PI_CODING_AGENT_DIR
    ) {
      providers[desired.id] = { ...desired.entry, env: { ...env, ...desired.entry.env } };
    }
  }
  const removeProviders = Object.entries(config.providers)
    .filter(
      ([id, raw]) =>
        isLegacyProvider(id) ||
        (!written.has(id) && isWrittenProfileProvider(id, raw, environment)),
    )
    .map(([id]) => id);
  const selections = config.metadataGeneration.providers;
  const agentProfiles = config.agentProfiles ?? [];
  const patch: DaemonConfigPatch = {
    ...(Object.keys(providers).length > 0 ? { providers } : {}),
    ...(removeProviders.length > 0 ? { removeProviders } : {}),
    ...(selections.some((entry) => isLegacyProvider(entry.provider))
      ? {
          metadataGeneration: {
            providers: selections.map((entry) =>
              isLegacyProvider(entry.provider) ? nativeSelection(entry) : entry,
            ),
          },
        }
      : {}),
    ...(agentProfiles.some((profile) => isLegacyProvider(profile.provider))
      ? {
          agentProfiles: agentProfiles.map((profile) =>
            isLegacyProvider(profile.provider) ? nativeAgentProfile(profile) : profile,
          ),
        }
      : {}),
  };
  return Object.keys(patch).length > 0 ? patch : undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function syncConfig(paseo: Paseo, environment: NodeJS.ProcessEnv): Promise<void> {
  // Latched after the first successful sync, so turning `omp` off later sticks.
  const marker = join(paseoHomeDir(environment), "plugin-data", "paseo-omp", ENABLED_MARKER);
  const enableOmp = !(await exists(marker));
  const [{ config }, profiles] = await Promise.all([
    paseo.config.get(),
    discoverOmpProfiles(environment),
  ]);
  const patch = ompProviderConfigPatch(config, profiles, { enableOmp, environment });
  if (patch) await paseo.config.patch(patch);
  if (!enableOmp) return;
  await mkdir(dirname(marker), { recursive: true, mode: 0o700 });
  await writeFile(marker, `${JSON.stringify({ version: 1 })}\n`, { mode: 0o600 });
}

let syncing: Promise<void> | undefined;

/**
 * Applies {@link ompProviderConfigPatch} to the daemon config. Plugins start after the daemon
 * builds its provider registry, so this runs lazily from the RPCs that list OMP providers and
 * stores. Concurrent calls share one run.
 */
export function syncOmpProviderConfig(
  paseo: Paseo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  syncing ??= syncConfig(paseo, environment).finally(() => {
    syncing = undefined;
  });
  return syncing;
}
