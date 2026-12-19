import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { listOmpProviders, type OmpProvider, type OmpStore } from "../shared/omp-store";
import { getOmpProviderHealth, type OmpProviderHealth } from "../shared/provider-diagnostics";

export function ompStoreKey(store?: OmpStore): string {
  return store?.profile
    ? `profile:${store.profile}`
    : store?.agentDir
      ? `directory:${store.agentDir}`
      : "default";
}

export const OMP_PROVIDERS_QUERY_KEY = ["paseo-omp", "providers"] as const;
const BUNDLED_ONLY: readonly OmpProvider[] = [{ id: "omp" }];

/**
 * Paseo's `omp` and every provider extending it, with the store each runs in. Until the daemon
 * answers, only `omp` is known, so derived providers show their OMP surfaces a moment later.
 * `status` is the lookup's own: before `success`, a derived provider is indistinguishable from a
 * non-OMP one, so anything that picks a store from the provider must wait for it.
 */
function useOmpProvidersLookup(): {
  providers: readonly OmpProvider[];
  status: "pending" | "success" | "error";
} {
  const load = useRpc(listOmpProviders);
  const lookup = useQuery({
    queryKey: OMP_PROVIDERS_QUERY_KEY,
    queryFn: () => load({}),
    staleTime: 30_000,
  });
  return { providers: lookup.data?.providers ?? BUNDLED_ONLY, status: lookup.status };
}

export function useOmpProviders(): readonly OmpProvider[] {
  return useOmpProvidersLookup().providers;
}

/** The agent's provider when it runs OMP; undefined for any other provider. */
export function useOmpProvider(provider: string | null | undefined): OmpProvider | undefined {
  return useOmpProviders().find((candidate) => candidate.id === provider);
}

/** The agent's `omp --version`, undefined until known. Shares the config surface's cached probe. */
export function useOmpBinaryVersion(
  omp: OmpProvider | undefined,
  cwd: string | undefined,
): OmpProviderHealth["binary"]["version"] | undefined {
  const loadHealth = useRpc(getOmpProviderHealth);
  const health = useQuery({
    queryKey: ["paseo-omp", "provider-health", ompStoreKey(omp?.store), cwd ?? "global"],
    queryFn: () =>
      loadHealth({
        ...(omp?.store ? { store: omp.store } : {}),
        ...(cwd ? { cwd } : {}),
      }),
    enabled: omp !== undefined,
  });
  return health.data?.binary.version;
}

/** Like `useOmpProvider`, with whether the daemon's provider list has loaded. */
export function useOmpProviderLookup(provider: string | null | undefined): {
  omp: OmpProvider | undefined;
  status: "pending" | "success" | "error";
} {
  const { providers, status } = useOmpProvidersLookup();
  return { omp: providers.find((candidate) => candidate.id === provider), status };
}
