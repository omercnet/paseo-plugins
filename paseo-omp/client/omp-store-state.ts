import { type OmpStore, storeForProvider } from "../shared/omp-store";

export function ompStoreKey(store?: OmpStore): string {
  return store?.profile
    ? `profile:${store.profile}`
    : store?.agentDir
      ? `directory:${store.agentDir}`
      : "default";
}

export function isOmpPluginProvider(provider?: string): boolean {
  return provider === "omp-plugin" || storeForProvider(provider) !== undefined;
}

export function isOmpProvider(provider?: string): boolean {
  return provider === "omp" || isOmpPluginProvider(provider);
}
