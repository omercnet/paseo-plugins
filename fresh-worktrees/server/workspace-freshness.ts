import type { RpcOutput } from "@getpaseo/plugin";
import type {
  refreshSourceBranch as refreshSourceBranchContract,
  workspaceFreshness,
} from "../shared/workspace-freshness";
import type { GitRunner, RepositoryRefresh } from "./fresh-worktrees";
import { executeGit } from "./fresh-worktrees";

export const POLL_CACHE_TTL_MS = 60_000;
const MAX_TRACKING_CACHE_ENTRIES = 512;

export interface SourceTracking {
  branch: string;
  remote: string;
  remoteRef: string;
}

interface CachedTracking {
  value: SourceTracking | null;
  at: number;
}

export interface SourceTrackingCacheOptions {
  ttlMs?: number;
  now?: () => number;
}

export interface SourceTrackingResolveOptions {
  bypassCache?: boolean;
}

export interface SourceTrackingCache {
  resolve(
    projectRootPath: string,
    signal: AbortSignal,
    load: () => Promise<SourceTracking | null>,
    options?: SourceTrackingResolveOptions,
  ): Promise<SourceTracking | null>;
  invalidate(projectRootPath: string): void;
  clear(): void;
}

export interface WorkspaceFreshnessDependencies {
  signal: AbortSignal;
  refreshRepository: RepositoryRefresh;
  runGit?: GitRunner;
  fetchMaxAgeMs?: number;
  trackingCache?: SourceTrackingCache;
  recheck?: boolean;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new Error(signal.reason === undefined ? "Aborted" : String(signal.reason));
}

export function createSourceTrackingCache(
  options?: SourceTrackingCacheOptions,
): SourceTrackingCache {
  const ttlMs = options?.ttlMs ?? POLL_CACHE_TTL_MS;
  const now = options?.now ?? Date.now;
  const entries = new Map<string, CachedTracking>();
  const inFlight = new WeakMap<AbortSignal, Map<string, Promise<SourceTracking | null>>>();
  let generation = 0;

  return {
    async resolve(projectRootPath, signal, load, resolveOptions) {
      if (signal.aborted) throw abortError(signal);
      const bypassCache = Boolean(resolveOptions?.bypassCache);
      if (bypassCache) {
        generation += 1;
        entries.delete(projectRootPath);
      } else {
        const cached = entries.get(projectRootPath);
        if (cached && now() - cached.at < ttlMs) return cached.value;
      }

      const signalLoads = inFlight.get(signal) ?? new Map();
      inFlight.set(signal, signalLoads);
      if (!bypassCache) {
        const existing = signalLoads.get(projectRootPath);
        if (existing) return existing;
      }

      const startGeneration = generation;
      const pending = load().then((value) => {
        if (!signal.aborted && generation === startGeneration) {
          entries.delete(projectRootPath);
          if (entries.size >= MAX_TRACKING_CACHE_ENTRIES) {
            const oldestKey = entries.keys().next().value;
            if (oldestKey !== undefined) entries.delete(oldestKey);
          }
          entries.set(projectRootPath, { value, at: now() });
        }
        return value;
      });
      signalLoads.set(projectRootPath, pending);

      try {
        return await pending;
      } finally {
        if (signalLoads.get(projectRootPath) === pending) {
          signalLoads.delete(projectRootPath);
        }
      }
    },
    invalidate(projectRootPath) {
      generation += 1;
      entries.delete(projectRootPath);
    },
    clear() {
      generation += 1;
      entries.clear();
    },
  };
}

async function optionalGit(
  runGit: GitRunner,
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<string | null> {
  try {
    return await runGit(cwd, args, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

async function resolveSourceTracking(
  runGit: GitRunner,
  projectRootPath: string,
  signal: AbortSignal,
): Promise<SourceTracking | null> {
  const branch = await optionalGit(
    runGit,
    projectRootPath,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    signal,
  );
  if (!branch) return null;

  const remote = await optionalGit(
    runGit,
    projectRootPath,
    ["config", "--get", `branch.${branch}.remote`],
    signal,
  );
  const mergeRef = await optionalGit(
    runGit,
    projectRootPath,
    ["config", "--get", `branch.${branch}.merge`],
    signal,
  );
  if (!remote || remote === "." || !mergeRef?.startsWith("refs/heads/")) {
    return null;
  }

  return {
    branch,
    remote,
    remoteRef: `${remote}/${mergeRef.slice("refs/heads/".length)}`,
  };
}

export async function inspectWorkspaceFreshness(
  projectRootPath: string,
  workspaceDirectory: string,
  dependencies: WorkspaceFreshnessDependencies,
): Promise<RpcOutput<typeof workspaceFreshness>> {
  const runGit = dependencies.runGit ?? executeGit;
  const { signal } = dependencies;
  const bypassCache = Boolean(dependencies.recheck);
  const tracking = dependencies.trackingCache
    ? await dependencies.trackingCache.resolve(
        projectRootPath,
        signal,
        () => resolveSourceTracking(runGit, projectRootPath, signal),
        bypassCache ? { bypassCache: true } : undefined,
      )
    : await resolveSourceTracking(runGit, projectRootPath, signal);
  if (!tracking) return { kind: "unavailable" };

  const maxAgeMs = bypassCache ? 0 : (dependencies.fetchMaxAgeMs ?? POLL_CACHE_TTL_MS);
  try {
    await dependencies.refreshRepository(projectRootPath, tracking.remote, null, null, signal, {
      maxAgeMs,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: "unavailable" };
  }

  const behindByText = await optionalGit(
    runGit,
    workspaceDirectory,
    ["rev-list", "--count", `HEAD..refs/remotes/${tracking.remoteRef}`],
    signal,
  );
  if (behindByText === null) return { kind: "unavailable" };

  const behindBy = Number.parseInt(behindByText, 10);
  if (!Number.isSafeInteger(behindBy) || behindBy <= 0) {
    return { kind: "current", remoteRef: tracking.remoteRef };
  }
  return { kind: "behind", remoteRef: tracking.remoteRef, behindBy };
}

export async function refreshSourceBranch(
  projectRootPath: string,
  dependencies: WorkspaceFreshnessDependencies,
): Promise<RpcOutput<typeof refreshSourceBranchContract>> {
  const runGit = dependencies.runGit ?? executeGit;
  const { signal } = dependencies;
  dependencies.trackingCache?.invalidate(projectRootPath);
  const tracking = await resolveSourceTracking(runGit, projectRootPath, signal);
  if (!tracking) return { kind: "unavailable" };

  const headBefore = await optionalGit(runGit, projectRootPath, ["rev-parse", "HEAD"], signal);
  try {
    const result = await dependencies.refreshRepository(
      projectRootPath,
      tracking.remote,
      tracking.branch,
      tracking.remoteRef,
      signal,
    );
    if (result.kind !== "updated") return { kind: result.kind };
    const headAfter = await optionalGit(runGit, projectRootPath, ["rev-parse", "HEAD"], signal);
    return { kind: headAfter === headBefore ? "unchanged" : "updated" };
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: "unavailable" };
  }
}
