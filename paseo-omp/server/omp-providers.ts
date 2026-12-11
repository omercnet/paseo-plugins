import type { Dir } from "node:fs";
import { mkdir, opendir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  isOmpProfileName,
  type OmpProvider,
  type OmpProviderConflict,
  type OmpStore,
} from "../shared/omp-store";
import { paseoHomeDir } from "./paths";
import { OmpPublicError } from "./security";

type Paseo = PluginHandlerContext["paseo"];
type DaemonConfig = Awaited<ReturnType<Paseo["config"]["get"]>>["config"];
type DaemonConfigPatch = Parameters<Paseo["config"]["patch"]>[0];

/** The parts of a daemon `agents.providers` entry that decide whether and where it runs OMP. */
const ProviderEntrySchema = z.object({
  extends: z.string().optional(),
  label: z.string().optional(),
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

/** What the last sync could not do; the list RPC that triggers the sync reports it. */
let conflicts: OmpProviderConflict[] = [];

export async function resolveListOmpProviders(
  paseo: Paseo,
): Promise<{ providers: OmpProvider[]; conflicts: OmpProviderConflict[] }> {
  const { config } = await paseo.config.get();
  return { providers: ompProvidersFromConfig(config.providers), conflicts };
}

export async function isOmpProviderId(paseo: Paseo, provider: string): Promise<boolean> {
  if (provider === "omp") return true;
  return (await resolveListOmpProviders(paseo)).providers.some((entry) => entry.id === provider);
}

const MAX_PROFILES = 128;
const MAX_DIRECTORY_ENTRIES = 4_096;
const MAX_CONFLICTS = 256;
const LEGACY_PROVIDER = "omp-plugin";
const LEGACY_MODEL_ID = "omp:model:";
const NATIVE_OPTION_PARAMS = ["sessionDir", "rpcTimeoutMs", "smolModel", "slowModel", "planModel"];
const STATE_FILE = "provider-state.json";

/** Enumerate names only; never open profile configuration, databases, or credential files. */
export async function discoverOmpProfiles(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  let directory: Dir;
  try {
    directory = await opendir(join(ompConfigRoot(environment), "profiles"));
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

function isLegacyProviderId(id: string): boolean {
  return id === LEGACY_PROVIDER || id.startsWith(`${LEGACY_PROVIDER}-`);
}

/**
 * The provider id for a profile, used for every id the plugin writes, migrates to or removes.
 * Daemon config ids match `^[a-z][a-z0-9-]*$`, so `.` and `_` become `-` (`team.prod` runs as
 * `omp-team-prod`). `omp-plugin` and `omp-plugin-*` are the removed provider's ids, which the
 * migration deletes, so a `plugin` or `plugin-*` profile gets `omp-profile-<name>` instead.
 */
export function ompProviderIdForProfile(profile: string): string {
  const name = profile.replace(/[^a-z0-9-]/gu, "-");
  const id = `omp-${name}`;
  return isLegacyProviderId(id) ? `omp-profile-${name}` : id;
}

interface ProfileProvider {
  profile: string;
  id: string;
  entry: {
    extends: "omp";
    label: string;
    env: { OMP_PROFILE: string; PI_CODING_AGENT_DIR: string };
  };
}

function profileProvider(profile: string, environment: NodeJS.ProcessEnv): ProfileProvider {
  const env = {
    OMP_PROFILE: profile,
    PI_CODING_AGENT_DIR: join(ompConfigRoot(environment), "profiles", profile, "agent"),
  };
  return {
    profile,
    id: ompProviderIdForProfile(profile),
    entry: { extends: "omp", label: `OMP · ${profile}`, env },
  };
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
    const id = ompProviderIdForProfile(profile);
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

function nativeSelection<T extends { provider: string; model?: string }>(
  selection: T,
  provider: string,
): T {
  const { model, ...rest } = selection;
  return {
    ...rest,
    provider,
    ...(model !== undefined && !model.startsWith(LEGACY_MODEL_ID) ? { model } : {}),
  } as T;
}

type AgentProfile = NonNullable<DaemonConfig["agentProfiles"]>[number];

/** Native `omp` accepts only the role-model and session params of the old launch options. */
function nativeAgentProfile(profile: AgentProfile, provider: string): AgentProfile {
  const { featureValues, options, ...rest } = nativeSelection(profile, provider);
  const params = { ...featureValues, ...options }.params;
  const native =
    params && typeof params === "object"
      ? Object.fromEntries(
          Object.entries(params).filter(([key]) => NATIVE_OPTION_PARAMS.includes(key)),
        )
      : {};
  return Object.keys(native).length > 0 ? { ...rest, options: native } : rest;
}

export interface OmpProviderConfigPlan {
  /** Undefined when the config already matches. */
  patch: DaemonConfigPatch | undefined;
  /** Ids the patch creates. Record them as the plugin's before applying it. */
  created: string[];
  /** The ids the plugin owns once the patch applies. */
  managed: string[];
  conflicts: OmpProviderConflict[];
}

/**
 * The one config patch that moves this host onto native `omp`: turn `omp` on (first run only),
 * add an `omp-<profile>` provider per profile (see {@link ompProfileProviders}) whose id is free,
 * keep the label and store env of the ones in `managed` (which this plugin created) and remove
 * those whose profile is gone, drop the `omp-plugin*` entries, and point agent profiles and
 * metadata generation at the native ids. An id that exists but is not in `managed` belongs to
 * the user: it is never changed and is reported as a conflict, as is a legacy reference to a
 * profile that has no provider here, which stays as it is.
 */
export function planOmpProviderConfig(
  config: DaemonConfig,
  profiles: readonly string[],
  {
    enableOmp,
    managed,
    environment = process.env,
  }: { enableOmp: boolean; managed: ReadonlySet<string>; environment?: NodeJS.ProcessEnv },
): OmpProviderConfigPlan {
  const { providers: desired, skipped } = ompProfileProviders(profiles, environment);
  const reported: OmpProviderConflict[] = skipped.map((profile) => ({
    id: ompProviderIdForProfile(profile),
    reason: `OMP profile ${profile} gets no provider: another profile maps to the same id`,
  }));
  const providers: Record<string, Record<string, unknown>> = {};
  if (enableOmp && config.providers.omp?.enabled !== true) providers.omp = { enabled: true };
  const created: string[] = [];
  const owned: string[] = [];
  const legacy = new Map([[LEGACY_PROVIDER, "omp"]]);
  for (const { profile, id, entry } of desired) {
    const current = config.providers[id];
    if (current !== undefined && !managed.has(id)) {
      reported.push({
        id,
        reason: `OMP profile ${profile} gets no provider: ${id} exists and paseo-omp did not create it`,
      });
      continue;
    }
    owned.push(id);
    legacy.set(`${LEGACY_PROVIDER}-${profile}`, id);
    if (current === undefined) {
      providers[id] = entry;
      created.push(id);
      continue;
    }
    const { extends: base, label, env } = providerEntry(current);
    if (
      base !== "omp" ||
      label !== entry.label ||
      env?.OMP_PROFILE !== entry.env.OMP_PROFILE ||
      env?.PI_CODING_AGENT_DIR !== entry.env.PI_CODING_AGENT_DIR
    ) {
      providers[id] = { ...entry, env: { ...env, ...entry.env } };
    }
  }
  // Ids some profile maps to, including ones no profile got because another maps to the same id.
  // A provider made for `a.b` must outlive a new `a_b` landing on its id, so it stays as it is,
  // still owned and no longer reconciled, rather than being removed as stale.
  const claimed = new Set(profiles.map(ompProviderIdForProfile));
  const gone = [...managed].filter((id) => !owned.includes(id) && id in config.providers);
  const stale = gone.filter((id) => !claimed.has(id));
  const retained = gone.filter((id) => claimed.has(id));
  const selections = config.metadataGeneration.providers;
  const agentProfiles = config.agentProfiles ?? [];
  const unmapped = new Set(
    [
      ...Object.keys(config.providers),
      ...selections.map((entry) => entry.provider),
      ...agentProfiles.map((profile) => profile.provider),
    ].filter((id) => isLegacyProviderId(id) && !legacy.has(id)),
  );
  for (const id of unmapped) {
    reported.push({
      id,
      reason: `Left unchanged: OMP profile ${id.slice(LEGACY_PROVIDER.length + 1)} has no provider on this host`,
    });
  }
  const removeProviders = [
    ...Object.keys(config.providers).filter((id) => legacy.has(id)),
    ...stale,
  ];
  // Paseo replaces these lists whole, so they are written only when one needs rewriting.
  const patch: DaemonConfigPatch = {
    ...(Object.keys(providers).length > 0 ? { providers } : {}),
    ...(removeProviders.length > 0 ? { removeProviders } : {}),
    ...(selections.some((entry) => legacy.has(entry.provider))
      ? {
          metadataGeneration: {
            providers: selections.map((entry) => {
              const native = legacy.get(entry.provider);
              return native ? nativeSelection(entry, native) : entry;
            }),
          },
        }
      : {}),
    ...(agentProfiles.some((profile) => legacy.has(profile.provider))
      ? {
          agentProfiles: agentProfiles.map((profile) => {
            const native = legacy.get(profile.provider);
            return native ? nativeAgentProfile(profile, native) : profile;
          }),
        }
      : {}),
  };
  return {
    patch: Object.keys(patch).length > 0 ? patch : undefined,
    created,
    managed: [...owned, ...retained].sort(),
    conflicts: reported,
  };
}

/** Plugin-owned facts about the Paseo config, kept beside the config because settings are read-only here. */
const ProviderStateSchema = z.object({
  version: z.literal(1),
  /** Latched after the first successful sync, so turning `omp` off later sticks. */
  nativeOmpEnabled: z.boolean(),
  /** Provider ids the plugin created; it changes or removes no other entry. */
  managed: z.array(z.string().regex(/^omp-[a-z0-9-]+$/u)),
});
type ProviderState = Omit<z.infer<typeof ProviderStateSchema>, "version">;

async function readProviderState(path: string): Promise<ProviderState> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { nativeOmpEnabled: false, managed: [] };
    }
    raw = undefined;
  }
  const state = ProviderStateSchema.safeParse(raw);
  if (!state.success) {
    throw new OmpPublicError(
      `OMP provider state plugin-data/paseo-omp/${STATE_FILE} is unreadable; delete it to start over`,
    );
  }
  return { nativeOmpEnabled: state.data.nativeOmpEnabled, managed: state.data.managed };
}

async function writeProviderState(path: string, state: ProviderState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, ...state })}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

const warned = new Set<string>();

function reportConflicts(found: OmpProviderConflict[]): void {
  // Legacy references come from free-form config, so keep them inside the RPC's bounds.
  conflicts = found
    .slice(0, MAX_CONFLICTS)
    .map(({ id, reason }) => ({ id: id.slice(0, 128), reason: reason.slice(0, 512) }));
  // Every RPC that lists providers syncs, so each conflict is logged once per process.
  for (const { id, reason } of found) {
    const key = `${id}\n${reason}`;
    if (warned.has(key)) continue;
    warned.add(key);
    console.warn(`paseo-omp: ${id}: ${reason}`);
  }
}

/**
 * Paseo 0.20.3's config get and patch carry no revision and cannot compare-and-set, so the plan
 * is computed from one read and patched with only the state write in between. Providers merge per
 * entry, so a concurrent edit of another provider survives. `agentProfiles` and
 * `metadataGeneration.providers` are replaced whole and written only while the fresh read still
 * has a legacy reference to rewrite, so an edit to them in that window can be lost once, during
 * the migration.
 */
async function syncConfig(paseo: Paseo, environment: NodeJS.ProcessEnv): Promise<void> {
  const path = join(paseoHomeDir(environment), "plugin-data", "paseo-omp", STATE_FILE);
  const state = await readProviderState(path);
  const profiles = await discoverOmpProfiles(environment);
  const { config } = await paseo.config.get();
  const plan = planOmpProviderConfig(config, profiles, {
    enableOmp: !state.nativeOmpEnabled,
    managed: new Set(state.managed),
    environment,
  });
  reportConflicts(plan.conflicts);
  // Recorded first: a failed patch leaves an id the plugin owns but has not written yet.
  const recorded = [...new Set([...state.managed, ...plan.created])].sort();
  if (recorded.length > state.managed.length) {
    await writeProviderState(path, { ...state, managed: recorded });
  }
  if (plan.patch) await paseo.config.patch(plan.patch);
  const next = { nativeOmpEnabled: true, managed: plan.managed };
  if (!isDeepStrictEqual(next, { ...state, managed: [...state.managed].sort() })) {
    await writeProviderState(path, next);
  }
}

let syncing: Promise<void> | undefined;

/**
 * Applies {@link planOmpProviderConfig} to the daemon config. Plugins start after the daemon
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

/** How many provider conflicts the last sync reported, for the support report. */
export function ompProviderConflictCount(): number {
  return conflicts.length;
}
