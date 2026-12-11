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

/** OMP's config root, `~/.omp` unless `PI_CONFIG_DIR` names another directory under home. */
function ompConfigRoot(environment: NodeJS.ProcessEnv): string {
  const home = environment.HOME ?? environment.USERPROFILE ?? homedir();
  return join(home, environment.PI_CONFIG_DIR || ".omp");
}

/**
 * The store OMP opens for a launch, as OMP 18 resolves it: the last `--profile` before a bare
 * `--`, else `OMP_PROFILE ?? PI_PROFILE`. An empty or `default` profile means none, and then
 * `PI_CODING_AGENT_DIR` or `~/.omp/agent`. Undefined when the launch fails (a bad profile) or the
 * directory is relative, which OMP resolves against each agent's cwd.
 */
function launchStore(env: NodeJS.ProcessEnv, args: readonly string[]): OmpStore | undefined {
  let flag: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") break;
    if (arg === "--profile") flag = args[++index] ?? "";
    else if (arg.startsWith("--profile=")) flag = arg.slice("--profile=".length);
    else continue;
    if (flag === "" || flag.startsWith("-")) return undefined;
  }
  const profile = flag ?? (env.OMP_PROFILE ?? env.PI_PROFILE)?.trim();
  if (profile && profile !== "default") return isOmpProfileName(profile) ? { profile } : undefined;
  const agentDir = env.PI_CODING_AGENT_DIR || join(ompConfigRoot(env), "agent");
  return isAbsolute(agentDir) ? { agentDir } : undefined;
}

/**
 * Paseo's `omp` and every configured provider extending it, each with the OMP store it launches.
 * Paseo starts OMP with the daemon env under `omp`'s env under the derived provider's, and the
 * derived provider's command, else `omp`'s. The plugin process is forked from the daemon without
 * an env of its own, so `environment` is the daemon env. A provider that lands in the store the
 * daemon env alone selects has no store: the plugin's own reads already resolve that one.
 */
export function ompProvidersFromConfig(
  providers: Readonly<Record<string, unknown>>,
  environment: NodeJS.ProcessEnv = process.env,
): OmpProvider[] {
  const base = providerEntry(providers.omp);
  const derived = Object.keys(providers).filter(
    (id) => id !== "omp" && providerEntry(providers[id]).extends === "omp",
  );
  const daemonStore = launchStore(environment, []);
  return ["omp", ...derived].map((id) => {
    const entry = id === "omp" ? base : providerEntry(providers[id]);
    const command = entry.command ?? base.command;
    const store = launchStore(
      { ...environment, ...base.env, ...entry.env },
      command?.[0] ? command.slice(1) : [],
    );
    return store && !isDeepStrictEqual(store, daemonStore) ? { id, store } : { id };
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

interface ProfileProvider {
  id: string;
  entry: {
    extends: "omp";
    label: string;
    env: { OMP_PROFILE: string; PI_CODING_AGENT_DIR: string };
  };
}

/**
 * The provider the plugin writes for a profile. Daemon config ids match `^[a-z][a-z0-9-]*$`, so a
 * `.` or `_` in the name becomes `-` (`team.prod` runs as `omp-team-prod`); the env keeps the name.
 */
function profileProvider(profile: string, environment: NodeJS.ProcessEnv): ProfileProvider {
  const id = `omp-${profile.toLowerCase().replace(/[^a-z0-9-]/gu, "-")}`;
  const env = {
    OMP_PROFILE: profile,
    PI_CODING_AGENT_DIR: join(profilesDirectory(environment), profile, "agent"),
  };
  return { id, entry: { extends: "omp", label: `OMP · ${profile}`, env } };
}

/**
 * One provider per profile. Profiles that map to the same id cannot both have it: a name that
 * already is the id (`team-prod`) keeps it, and the others are skipped.
 */
export function ompProfileProviders(
  profiles: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): { providers: ProfileProvider[]; skipped: string[] } {
  const byId = new Map<string, string[]>();
  for (const profile of profiles) {
    const { id } = profileProvider(profile, environment);
    byId.set(id, [...(byId.get(id) ?? []), profile]);
  }
  const providers: ProfileProvider[] = [];
  const skipped: string[] = [];
  for (const [id, group] of byId) {
    const kept = group.length === 1 ? group[0] : group.find((profile) => id === `omp-${profile}`);
    if (kept !== undefined) providers.push(profileProvider(kept, environment));
    skipped.push(...group.filter((profile) => profile !== kept));
  }
  return { providers, skipped };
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

/** An entry exactly as this plugin writes it for the profile it names, apart from being turned off. */
function isWrittenProfileProvider(
  id: string,
  raw: Readonly<Record<string, unknown>>,
  environment: NodeJS.ProcessEnv,
): boolean {
  const profile = providerEntry(raw).env?.OMP_PROFILE;
  if (profile === undefined) return false;
  const written = profileProvider(profile, environment);
  const { enabled: _enabled, ...entry } = raw;
  return written.id === id && isDeepStrictEqual(entry, written.entry);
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
 * write an `omp-<profile>` provider per profile (see {@link ompProfileProviders}), drop the ones
 * this plugin wrote for profiles that are gone, drop `omp-plugin*` entries, and point agent
 * profiles and metadata generation at the native ids. Undefined when the config already matches.
 */
export function ompProviderConfigPatch(
  config: DaemonConfig,
  profiles: readonly string[],
  { enableOmp, environment = process.env }: { enableOmp: boolean; environment?: NodeJS.ProcessEnv },
): DaemonConfigPatch | undefined {
  const providers: Record<string, Record<string, unknown>> = {};
  if (enableOmp && config.providers.omp?.enabled !== true) providers.omp = { enabled: true };
  const written = new Set<string>();
  for (const desired of ompProfileProviders(profiles, environment).providers) {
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

let reportedSkippedProfiles = "";

async function syncConfig(paseo: Paseo, environment: NodeJS.ProcessEnv): Promise<void> {
  // Latched after the first successful sync, so turning `omp` off later sticks.
  const marker = join(paseoHomeDir(environment), "plugin-data", "paseo-omp", ENABLED_MARKER);
  const enableOmp = !(await exists(marker));
  const [{ config }, profiles] = await Promise.all([
    paseo.config.get(),
    discoverOmpProfiles(environment),
  ]);
  const skipped = ompProfileProviders(profiles, environment).skipped.join(", ");
  // Every RPC that lists providers syncs, so a collision is logged once, not per call.
  if (skipped && skipped !== reportedSkippedProfiles) {
    console.warn(
      `paseo-omp: OMP profiles ${skipped} get no provider; another profile maps to the same provider id`,
    );
  }
  reportedSkippedProfiles = skipped;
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
