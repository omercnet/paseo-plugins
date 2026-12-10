import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PluginBeforeRequests } from "@getpaseo/plugin/server";

export type WorkspaceCreateRequest = PluginBeforeRequests["workspace.create"];
type WorktreeSource = Extract<WorkspaceCreateRequest["source"], { kind: "worktree" }>;

export interface ProjectDescriptor {
  projectId: string;
  projectRootPath: string;
  projectKind: "git" | "non_git" | "directory";
}

export type GitRunner = (
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
) => Promise<string>;

export type RepositoryRefreshResult =
  | { kind: "updated"; freshBase: string }
  | { kind: "unchanged" }
  | { kind: "dirty" };

export interface RepositoryRefreshOptions {
  maxAgeMs?: number;
}

export interface RepositoryRefreshCoordinatorOptions {
  now?: () => number;
}

export type RepositoryRefresh = (
  cwd: string,
  remote: string,
  localBranch: string | null,
  upstream: string | null,
  signal: AbortSignal,
  options?: RepositoryRefreshOptions,
) => Promise<RepositoryRefreshResult>;

export interface RefreshDependencies {
  signal: AbortSignal;
  listProjects(): Promise<readonly ProjectDescriptor[]>;
  refreshRepository: RepositoryRefresh;
  runGit?: GitRunner;
  log?(message: string): void;
  warn?(message: string): void;
}

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 60_000;
export const MAX_CONCURRENT_GIT = 4;
const MAX_FETCH_CACHE_ENTRIES = 512;

interface QueuedGitCall {
  signal: AbortSignal;
  start(): void;
}

type CachedFetch = { ok: true; at: number } | { ok: false; error: unknown; at: number };

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new Error(signal.reason === undefined ? "Aborted" : String(signal.reason));
}

async function runGitCommand(
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<string> {
  // Killing a fetch mid-pack leaves tmp_pack_* files behind, so a fetch ignores the caller's
  // abort and stops only at its own, longer timeout. The caller still stops waiting on abort.
  const fetch = args[0] === "fetch";
  const run = execFileAsync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 64 * 1024,
    killSignal: "SIGTERM",
    signal: fetch
      ? AbortSignal.timeout(FETCH_TIMEOUT_MS)
      : AbortSignal.any([signal, AbortSignal.timeout(GIT_TIMEOUT_MS)]),
  });
  try {
    const { stdout } = await (fetch ? untilAborted(run, signal) : run);
    return stdout.trim();
  } catch (error) {
    if (signal.aborted) throw abortError(signal);
    const stderr =
      typeof error === "object" && error !== null && "stderr" in error
        ? String(error.stderr).trim()
        : "";
    const detail = stderr || (error instanceof Error ? error.message : String(error));
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${detail}`, { cause: error });
  }
}

function untilAborted<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const onAbort = () => reject(abortError(signal));
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  run.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  return promise;
}

export function createLimitedGitRunner(
  runGit: GitRunner,
  maxConcurrent = MAX_CONCURRENT_GIT,
): GitRunner {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError(`maxConcurrent must be a positive integer, received ${maxConcurrent}`);
  }

  let active = 0;
  const queue: QueuedGitCall[] = [];

  function release() {
    active -= 1;
    while (active < maxConcurrent) {
      const next = queue.shift();
      if (!next) return;
      if (next.signal.aborted) continue;
      active += 1;
      next.start();
    }
  }

  return async (cwd, args, signal) => {
    if (signal.aborted) throw abortError(signal);

    if (active >= maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = queue.indexOf(entry);
          if (index !== -1) queue.splice(index, 1);
          reject(abortError(signal));
        };
        const entry: QueuedGitCall = {
          signal,
          start() {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
        };
        signal.addEventListener("abort", onAbort, { once: true });
        queue.push(entry);
      });
    } else {
      active += 1;
    }

    try {
      if (signal.aborted) throw abortError(signal);
      return await runGit(cwd, args, signal);
    } finally {
      release();
    }
  };
}

export const executeGit: GitRunner = createLimitedGitRunner(runGitCommand, MAX_CONCURRENT_GIT);

export function createRepositoryRefreshCoordinator(
  runGit: GitRunner = executeGit,
  options?: RepositoryRefreshCoordinatorOptions,
): RepositoryRefresh {
  const now = options?.now ?? Date.now;
  const inFlight = new WeakMap<AbortSignal, Map<string, Promise<RepositoryRefreshResult>>>();
  const repositoryTails = new Map<string, Promise<void>>();
  const recentFetches = new Map<string, CachedFetch>();

  function readFreshFetch(fetchKey: string, maxAgeMs: number | undefined): CachedFetch | null {
    if (maxAgeMs === undefined || maxAgeMs <= 0) return null;
    const cached = recentFetches.get(fetchKey);
    if (!cached || now() - cached.at >= maxAgeMs) return null;
    return cached;
  }

  function recordFetch(fetchKey: string, entry: CachedFetch) {
    recentFetches.delete(fetchKey);
    if (recentFetches.size >= MAX_FETCH_CACHE_ENTRIES) {
      const oldestKey = recentFetches.keys().next().value;
      if (oldestKey !== undefined) recentFetches.delete(oldestKey);
    }
    recentFetches.set(fetchKey, entry);
  }

  return async (cwd, remote, localBranch, upstream, signal, refreshOptions) => {
    const fetchKey = `${cwd}\0${remote}`;
    // Only fetch-only callers that explicitly opt into a freshness budget reuse recent fetches.
    const maxAgeMs = localBranch ? undefined : refreshOptions?.maxAgeMs;
    if (maxAgeMs !== undefined && maxAgeMs > 0) {
      if (signal.aborted) throw abortError(signal);
      const cached = readFreshFetch(fetchKey, maxAgeMs);
      if (cached) {
        if (cached.ok) return { kind: "unchanged" };
        throw cached.error;
      }
    }

    const fetchMode = maxAgeMs !== undefined && maxAgeMs > 0 ? "cached" : "fresh";
    const targetKey = `${cwd}\0${remote}\0${localBranch ?? ""}\0${upstream ?? ""}\0${fetchMode}`;
    const signalRefreshes = inFlight.get(signal) ?? new Map();
    inFlight.set(signal, signalRefreshes);
    const existingRefresh = signalRefreshes.get(targetKey);
    if (existingRefresh) return existingRefresh;

    const previousRefresh = repositoryTails.get(cwd) ?? Promise.resolve();
    const refresh = previousRefresh
      .catch(() => {})
      .then(async (): Promise<RepositoryRefreshResult> => {
        if (maxAgeMs !== undefined && maxAgeMs > 0) {
          if (signal.aborted) throw abortError(signal);
          const cached = readFreshFetch(fetchKey, maxAgeMs);
          if (cached) {
            if (cached.ok) return { kind: "unchanged" };
            throw cached.error;
          }
        }

        try {
          await runGit(cwd, ["fetch", "--prune", "--quiet", remote], signal);
          recordFetch(fetchKey, { ok: true, at: now() });
        } catch (error) {
          if (!signal.aborted) recordFetch(fetchKey, { ok: false, error, at: now() });
          throw error;
        }
        if (!localBranch) return { kind: "unchanged" };

        const matchingRemoteBranch = `${remote}/${localBranch}`;
        const freshBase =
          upstream && (await remoteRefExists(runGit, cwd, upstream, signal))
            ? upstream
            : (await remoteRefExists(runGit, cwd, matchingRemoteBranch, signal))
              ? matchingRemoteBranch
              : null;
        if (!freshBase) return { kind: "unchanged" };

        const currentBranch = await optionalGit(
          runGit,
          cwd,
          ["symbolic-ref", "--quiet", "--short", "HEAD"],
          signal,
        );
        if (currentBranch !== localBranch) {
          throw new Error(
            `the source checkout is on ${currentBranch ?? "a detached HEAD"}, not ${localBranch}`,
          );
        }

        const status = await runGit(
          cwd,
          ["status", "--porcelain", "--untracked-files=normal"],
          signal,
        );
        if (status) return { kind: "dirty" };

        await runGit(cwd, ["merge", "--ff-only", "--quiet", freshBase], signal);
        return { kind: "updated", freshBase };
      });
    const tail = refresh.then(
      () => {},
      () => {},
    );
    signalRefreshes.set(targetKey, refresh);
    repositoryTails.set(cwd, tail);

    try {
      return await refresh;
    } finally {
      if (signalRefreshes.get(targetKey) === refresh) signalRefreshes.delete(targetKey);
      if (repositoryTails.get(cwd) === tail) repositoryTails.delete(cwd);
    }
  };
}

function remoteForRef(ref: string | null, remotes: readonly string[]): string | null {
  if (!ref) return null;
  const shortRef = ref.startsWith("refs/remotes/") ? ref.slice("refs/remotes/".length) : ref;
  return (
    [...remotes]
      .sort((left, right) => right.length - left.length)
      .find((remote) => shortRef.startsWith(`${remote}/`)) ?? null
  );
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

async function localBranchDetails(
  runGit: GitRunner,
  cwd: string,
  ref: string,
  signal: AbortSignal,
): Promise<{ branch: string; upstream: string | null } | null> {
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
  const exists = await optionalGit(
    runGit,
    cwd,
    ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
    signal,
  );
  if (exists === null) return null;

  const upstream = await optionalGit(
    runGit,
    cwd,
    ["for-each-ref", "--format=%(upstream:short)", `refs/heads/${branch}`],
    signal,
  );
  return { branch, upstream: upstream || null };
}

async function remoteRefExists(
  runGit: GitRunner,
  cwd: string,
  ref: string,
  signal: AbortSignal,
): Promise<boolean> {
  const fullRef = ref.startsWith("refs/remotes/") ? ref : `refs/remotes/${ref}`;
  return (
    (await optionalGit(runGit, cwd, ["show-ref", "--verify", "--quiet", fullRef], signal)) !== null
  );
}

async function resolveProjectRoot(
  source: WorktreeSource,
  listProjects: RefreshDependencies["listProjects"],
): Promise<string | null> {
  if (source.cwd) return source.cwd;
  if (!source.projectId) return null;

  const project = (await listProjects()).find(({ projectId }) => projectId === source.projectId);
  return project?.projectKind === "git" ? project.projectRootPath : null;
}

export async function refreshWorkspaceRequest(
  request: WorkspaceCreateRequest,
  dependencies: RefreshDependencies,
): Promise<WorkspaceCreateRequest> {
  const source = request.source;
  // Paseo >=0.20 cuts implicit and bare-name bases from a remote-tracking ref it fetches itself.
  // Only an explicit local base (`refs/heads/<branch>`) is used as-is, so only it needs updating.
  const requestedRef = source.kind === "worktree" ? source.refName?.trim() : undefined;
  if (
    source.kind !== "worktree" ||
    source.action === "checkout" ||
    source.checkoutSource !== undefined ||
    source.githubPrNumber !== undefined ||
    !requestedRef?.startsWith("refs/heads/")
  ) {
    return request;
  }

  const cwd = await resolveProjectRoot(source, dependencies.listProjects);
  if (!cwd) {
    dependencies.log?.("Skipped refresh because the source project path could not be resolved");
    return request;
  }

  const runGit = dependencies.runGit ?? executeGit;
  const remotes = (await runGit(cwd, ["remote"], dependencies.signal))
    .split(/\r?\n/)
    .map((remote) => remote.trim())
    .filter(Boolean);
  if (remotes.length === 0) return request;

  const localBranch = await localBranchDetails(runGit, cwd, requestedRef, dependencies.signal);
  if (!localBranch) return request;

  const remote =
    remoteForRef(localBranch.upstream, remotes) ??
    (remotes.includes("origin") ? "origin" : remotes[0]);
  let refreshResult: RepositoryRefreshResult;
  try {
    refreshResult = await dependencies.refreshRepository(
      cwd,
      remote,
      localBranch.branch,
      localBranch.upstream,
      dependencies.signal,
    );
  } catch (error) {
    if (dependencies.signal.aborted) throw error;
    dependencies.warn?.(
      `Skipped refreshing local branch ${localBranch.branch} in ${cwd}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return request;
  }

  if (refreshResult.kind === "dirty") {
    dependencies.warn?.(
      `Skipped refreshing local branch ${localBranch.branch} in ${cwd} because the source checkout is not clean`,
    );
  } else {
    dependencies.log?.(
      refreshResult.kind === "updated"
        ? `Fetched ${remote} for ${cwd}; fast-forwarded ${localBranch.branch} to ${refreshResult.freshBase}`
        : `Fetched ${remote} for ${cwd}; ${localBranch.branch} needed no update`,
    );
  }

  return request;
}
