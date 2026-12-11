import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { listOmpProviders, type OmpProvider, type OmpStore } from "../shared/omp-store";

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
 */
export function useOmpProviders(): readonly OmpProvider[] {
  const load = useRpc(listOmpProviders);
  const providers = useQuery({
    queryKey: OMP_PROVIDERS_QUERY_KEY,
    queryFn: () => load({}),
    staleTime: 30_000,
  });
  return providers.data?.providers ?? BUNDLED_ONLY;
}

/** The agent's provider when it runs OMP; undefined for any other provider. */
export function useOmpProvider(provider: string | null | undefined): OmpProvider | undefined {
  const providers = useOmpProviders();
  return providers.find((candidate) => candidate.id === provider);
}
