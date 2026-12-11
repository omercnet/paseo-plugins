import { isAbsolute } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isOmpProfileName, type OmpProvider, type OmpStore } from "../shared/omp-store";

type Paseo = PluginHandlerContext["paseo"];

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
