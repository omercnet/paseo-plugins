import { execFile } from "node:child_process";
import { access, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";
import type { PrRadarSettings } from "../shared/settings";
import type { LocalDirEntry, listLocalDirs, prepareWorkspaceCwd } from "../shared/viewer-scope";

const execFileAsync = promisify(execFile);
export const COMMAND_TIMEOUT_MS = 30_000;
const CLONE_TIMEOUT_MS = 120_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

/** The server-side settings the handlers trust; RPC input never supplies these paths. */
export type WorkspaceOpsSettings = Pick<
  PrRadarSettings,
  "sourceCodeDir" | "routingScriptPath" | "githubHost"
>;
export type ReadWorkspaceSettings = () => Promise<WorkspaceOpsSettings>;

// Environment handed to child processes. Everything else in the daemon's environment (API keys,
// cloud credentials, tokens for other tools) stays behind. A routing script gets only what a
// script needs to find its interpreter and locale. gh additionally needs its own credentials and
// config location (GH_TOKEN, GITHUB_TOKEN, GH_HOST, GH_CONFIG_DIR, XDG_CONFIG_HOME), the agent
// socket for ssh remotes, and proxy settings.
const BASE_ENV_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TZ",
  "LANG",
  "LANGUAGE",
]);
const GH_ENV_KEYS: ReadonlySet<string> = new Set([
  // Windows: gh keeps its config and login in %APPDATA%\GitHub CLI when GH_CONFIG_DIR is unset.
  "APPDATA",
  "LOCALAPPDATA",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_HOST",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "SSH_AUTH_SOCK",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "GIT_SSL_CAINFO",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
]);

// git gets only transport and configuration-location variables. GitHub tokens stay gh-only:
// repository config, credential helpers or transport helpers must not inherit them from the daemon.
// The gh credential helper (credential.https://github.com.helper) needs gh's config-location vars to
// find its auth, so those non-token vars are passed too.
const GIT_ENV_KEYS: ReadonlySet<string> = new Set([
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "SSH_AUTH_SOCK",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "GIT_SSL_CAINFO",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
]);

export function allowListedEnv(extraKeys: ReadonlySet<string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (BASE_ENV_KEYS.has(key) || key.startsWith("LC_") || extraKeys.has(key)) env[key] = value;
  }
  return env;
}

export function expandUserPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

export async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function isGitRepo(dir: string): Promise<boolean> {
  return exists(join(dir, ".git"));
}

// Hooks and transport helpers can come from repository config, and a checked-out PR is untrusted:
// every git call switches off hooks/fsmonitor and neutralizes command-running config that can spawn
// helper processes during fetch, checkout, diff/status or credential lookup.
const GIT_SAFETY_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sshCommand=ssh -oBatchMode=yes",
  "-c",
  "core.askPass=/bin/false",
  "-c",
  "credential.helper=",
  "-c",
  "credential.https://github.com.helper=!gh auth git-credential",
  "-c",
  "credential.username=",
  "-c",
  "credential.https://github.com.username=",
  "-c",
  "core.gitProxy=",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.pager=cat",
  "-c",
  "diff.external=",
  "-c",
  "filter.lfs.clean=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.required=false",
  "-c",
  "http.sslVerify=true",
  "-c",
  "core.alternaterefscommand=",
  "-c",
  "submodule.recurse=false",
  "-c",
  "fetch.recurseSubmodules=false",
  "-c",
  "fetch.bundleURI=",
  "-c",
  "hook.post-checkout.enabled=false",
  "-c",
  "hook.reference-transaction.enabled=false",
];

function withSanitizedPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const path = env.PATH;
  if (path === undefined) return env;
  const sanitized = path
    .split(":")
    .filter((entry) => entry && isAbsolute(entry))
    .join(":");
  return { ...env, PATH: sanitized };
}

function gitEnv(): NodeJS.ProcessEnv {
  return withSanitizedPath({
    ...allowListedEnv(GIT_ENV_KEYS),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file:ssh:https:http",
    GIT_ASKPASS: "/bin/false",
    SSH_ASKPASS: "/bin/false",
    GIT_SSH_COMMAND: "ssh -oBatchMode=yes",
    GIT_TERMINAL_PROMPT: "0",
  });
}

interface FilterOverride {
  key: string;
  value: string;
}

async function configuredFilterSafetyArgs(cwd: string): Promise<FilterOverride[]> {
  let raw: Buffer = Buffer.alloc(0);
  try {
    const result = await execFileAsync(
      "git",
      [
        ...GIT_SAFETY_ARGS,
        "-C",
        cwd,
        "config",
        "--null",
        "--name-only",
        "--get-regexp",
        "^(filter|hook)\\.",
      ],
      { timeout: 3_000, maxBuffer: MAX_BUFFER_BYTES, env: gitEnv(), encoding: "buffer" },
    );
    raw = result.stdout as Buffer;
  } catch (err) {
    // `git config --get-regexp` exits 1 when nothing matches; only that counts as "no filters".
    // A timeout, buffer overflow or other failure must fail closed, not let repo filters run.
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== 1) {
      throw new Error(
        `Could not enumerate repository filter configuration in ${cwd}: ${errorMessage(err)}`,
      );
    }
    raw = Buffer.alloc(0);
  }
  const stdout = raw.toString("utf8");
  // Re-encoding must reproduce the raw bytes; a mismatch means invalid UTF-8 in a filter name,
  // which a lossy decode would mangle into a different key and leave the real command active.
  if (!Buffer.from(stdout, "utf8").equals(raw)) {
    throw new Error(
      `Could not enumerate repository filter configuration in ${cwd}: filter names contain invalid UTF-8.`,
    );
  }
  const overrides: FilterOverride[] = [];
  for (const key of stdout.split("\0")) {
    let value: string | null = null;
    if (/^filter\.[\s\S]*\.(clean|smudge|process|required)$/.test(key)) {
      value = key.endsWith(".required") ? "false" : "";
    } else if (/^hook\.[\s\S]*\.(command|event|enabled)$/.test(key)) {
      value = key.endsWith(".enabled") ? "false" : "";
    }
    if (value !== null) overrides.push({ key, value });
  }
  return overrides;
}

async function runGit(cwd: string, args: string[], timeout = COMMAND_TIMEOUT_MS): Promise<string> {
  const filterOverrides = await configuredFilterSafetyArgs(cwd);
  const env = gitEnv();
  // Filter keys are passed losslessly through GIT_CONFIG_KEY_n/GIT_CONFIG_VALUE_n rather than
  // `-c key=value`, whose `=` parsing mis-parses subsection names that contain `=` (e.g.
  // `filter.evil=x.clean`). Environment pairs override config files but not `-c`, which is fine.
  if (filterOverrides.length > 0) {
    env.GIT_CONFIG_COUNT = String(filterOverrides.length);
    for (const [index, override] of filterOverrides.entries()) {
      env[`GIT_CONFIG_KEY_${index}`] = override.key;
      env[`GIT_CONFIG_VALUE_${index}`] = override.value;
    }
  }
  const { stdout } = await execFileAsync("git", [...GIT_SAFETY_ARGS, "-C", cwd, ...args], {
    timeout,
    maxBuffer: MAX_BUFFER_BYTES,
    env,
  });
  return stdout.trim();
}

/** The environment gh runs with; the viewer queries use it too. */
export function ghEnv(): NodeJS.ProcessEnv {
  return withSanitizedPath({ ...allowListedEnv(GH_ENV_KEYS), GIT_TERMINAL_PROMPT: "0" });
}

async function cloneGitHubRepo(repository: string, targetDir: string): Promise<void> {
  const cloneUrl = `https://github.com/${repository}.git`;
  await runGit(
    dirname(targetDir),
    ["clone", "--no-checkout", "--", cloneUrl, targetDir],
    CLONE_TIMEOUT_MS,
  );
  await runGit(targetDir, ["checkout", "--force"], CLONE_TIMEOUT_MS);
}

function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** realpath of the nearest existing ancestor plus the not-yet-existing remainder. */
async function realpathLoose(target: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(target);
  for (;;) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** The configured source directory as written (expanded) and with symlinks resolved. */
interface SourceDir {
  expanded: string;
  real: string;
}

async function resolveSourceDir(sourceCodeDir: string): Promise<SourceDir> {
  const expanded = expandUserPath(sourceCodeDir);
  return { expanded, real: await realpathLoose(expanded) };
}

async function isInsideSourceDir(sourceDir: SourceDir, target: string): Promise<boolean> {
  // Lexical check first, with no filesystem call: realpath on a path outside the source directory
  // can have side effects (on Windows, a UNC path such as \\host\share opens an SMB connection
  // and offers the user's credentials). The source directory is compared both as written and
  // resolved, so a symlinked source directory (macOS /tmp -> /private/tmp) still matches.
  const lexical = resolve(target);
  if (!isInside(sourceDir.expanded, lexical) && !isInside(sourceDir.real, lexical)) return false;
  // Then resolve symlinks, so a link inside the source directory cannot point outside it.
  return isInside(sourceDir.real, await realpathLoose(target));
}

async function assertInsideSourceDir(
  sourceDir: SourceDir,
  target: string,
  label: string,
): Promise<void> {
  if (!(await isInsideSourceDir(sourceDir, target))) {
    throw new Error(`${label} ${target} is outside the configured source directory.`);
  }
}

function repoParts(repository: string): { owner: string; name: string } {
  const [owner = "", name = ""] = repository.split("/");
  return { owner, name };
}

export function slugifyBranch(branch: string): string {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function defaultWorktreeName(
  repository: string,
  prNumber: number,
  headRefName: string,
  itemKind: "pr" | "issue" = "pr",
): string {
  const { name } = repoParts(repository);
  const slug = slugifyBranch(headRefName);
  const base = name || "repo";
  const kindPrefix = itemKind === "issue" ? "issue" : "pr";
  return slug ? `${base}-${kindPrefix}-${prNumber}-${slug}` : `${base}-${kindPrefix}-${prNumber}`;
}

export function isAbsoluteOrHomePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  // `isAbsolute` follows the host: on macOS and Linux it is `startsWith("/")`, on Windows it also
  // accepts drive (`D:\src`, `D:/src`) and UNC (`\\server\share`) paths.
  return trimmed === "~" || trimmed.startsWith("~/") || isAbsolute(trimmed);
}

export function isValidRepositorySlug(repository: string): boolean {
  const trimmed = repository.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) return false;
  const [owner, name] = trimmed.split("/");
  return [owner, name].every((part) => part !== "." && part !== ".." && !part.startsWith("-"));
}

export function isValidWorktreeName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return false;
  if (trimmed.startsWith(".") || trimmed.startsWith("-")) return false;
  return !/[\\/\0]/.test(trimmed);
}

export function parseGitHubRepoFromRemote(remoteUrl: string): string | null {
  const trimmed = remoteUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  if (!trimmed) return null;
  const scpMatch = trimmed.match(/^[^@/\s]+@([^:/\s]+):([^/\s]+\/[^/\s]+)$/);
  if (scpMatch) {
    if (scpMatch[1].toLowerCase() !== "github.com") return null;
    return scpMatch[2].toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== "github.com") return null;
    const parts = parsed.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
    if (parts.length === 2) {
      return `${parts[0]}/${parts[1]}`.toLowerCase();
    }
  } catch {
    return null;
  }
  return null;
}

async function findMatchingRemote(dir: string, repository: string): Promise<string | null> {
  if (!repository) return null;
  const target = repository.trim().toLowerCase();
  try {
    const remotesOut = await runGit(dir, ["remote"], 3_000);
    const remotes = remotesOut
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const ordered = [
      ...remotes.filter((name) => name === "upstream"),
      ...remotes.filter((name) => name === "origin"),
      ...remotes.filter((name) => name !== "upstream" && name !== "origin"),
    ];
    for (const remoteName of ordered) {
      const remoteUrl = await runGit(dir, ["remote", "get-url", remoteName], 3_000).catch(() => "");
      if (parseGitHubRepoFromRemote(remoteUrl) === target) {
        return remoteName;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function gitRemoteMatches(dir: string, repository: string): Promise<boolean> {
  return Boolean(await findMatchingRemote(dir, repository));
}

async function resolveGitCommonDir(dir: string): Promise<string | null> {
  try {
    return await runGit(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"], 3_000);
  } catch {
    return null;
  }
}

async function listWorktrees(
  repoDir: string,
): Promise<Array<{ path: string; branch: string | null }>> {
  try {
    const output = await runGit(repoDir, ["worktree", "list", "--porcelain"], 5_000);
    const items: Array<{ path: string; branch: string | null }> = [];
    let currentPath: string | null = null;
    let currentBranch: string | null = null;
    for (const line of output.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        if (currentPath) items.push({ path: currentPath, branch: currentBranch });
        currentPath = line.slice("worktree ".length).trim();
        currentBranch = null;
      } else if (line.startsWith("branch ")) {
        currentBranch = line
          .slice("branch ".length)
          .replace(/^refs\/heads\//, "")
          .trim();
      }
    }
    if (currentPath) items.push({ path: currentPath, branch: currentBranch });
    return items;
  } catch {
    return [];
  }
}

async function resolveSuggestedClonePath(
  sourceDir: SourceDir,
  repository: string,
): Promise<string> {
  // The slug becomes a path, so it is validated before anything is derived from it: `owner/..`
  // or `owner/..\..\outside` would otherwise probe outside the source directory.
  if (!isValidRepositorySlug(repository)) return join(sourceDir.expanded, "repo");
  const { owner, name } = repoParts(repository.trim());
  const flatPath = join(sourceDir.expanded, name);
  // Containment before `exists` or any git call: a symlink at the flat path may point elsewhere.
  // It is returned unprobed, so the launch's own boundary check refuses it by name.
  if (!(await isInsideSourceDir(sourceDir, flatPath))) return flatPath;
  if (!(await exists(flatPath)) || (await gitRemoteMatches(flatPath, repository))) {
    return flatPath;
  }
  return join(sourceDir.expanded, owner, name);
}

export async function listLocalDirsHandler(
  input: z.output<typeof listLocalDirs.input>,
  readSettings: ReadWorkspaceSettings,
): Promise<z.output<typeof listLocalDirs.output>> {
  const settings = await readSettings();
  const sourceDir = await resolveSourceDir(settings.sourceCodeDir);
  const expandedSourceDir = sourceDir.expanded;
  const query = input.query.trim().toLowerCase();
  const { name: repoName } = repoParts(input.repository);
  const entries: LocalDirEntry[] = [];
  const seen = new Set<string>();

  if (await exists(expandedSourceDir)) {
    const topItems = await readdir(expandedSourceDir, { withFileTypes: true }).catch(() => []);
    for (const item of topItems) {
      if (!item.isDirectory() || item.name.startsWith(".")) continue;
      const fullPath = join(expandedSourceDir, item.name);
      const isRepo = await isGitRepo(fullPath);
      const isMatch =
        Boolean(input.repository) &&
        (item.name.toLowerCase() === repoName.toLowerCase() ||
          (isRepo && (await gitRemoteMatches(fullPath, input.repository))));

      if (!seen.has(fullPath)) {
        seen.add(fullPath);
        entries.push({
          path: fullPath,
          label: item.name,
          kind: isRepo ? "repo" : "dir",
          branch: null,
          isMatch,
        });
      }

      if (isRepo && (isMatch || !query || item.name.toLowerCase().includes(query))) {
        const worktrees = await listWorktrees(fullPath);
        for (const wt of worktrees) {
          if (seen.has(wt.path)) continue;
          if (!(await isInsideSourceDir(sourceDir, wt.path))) continue;
          seen.add(wt.path);
          entries.push({
            path: wt.path,
            label: `${item.name} · ${basename(wt.path)}`,
            kind: "worktree",
            branch: wt.branch,
            isMatch,
          });
        }
      } else if (!isRepo) {
        // Scan one level deeper for <owner>/<repo> layouts.
        const subItems = await readdir(fullPath, { withFileTypes: true }).catch(() => []);
        for (const sub of subItems) {
          if (!sub.isDirectory() || sub.name.startsWith(".")) continue;
          const subPath = join(fullPath, sub.name);
          const subIsRepo = await isGitRepo(subPath);
          const subMatch =
            Boolean(input.repository) &&
            (sub.name.toLowerCase() === repoName.toLowerCase() ||
              (subIsRepo && (await gitRemoteMatches(subPath, input.repository))));
          if (!seen.has(subPath)) {
            seen.add(subPath);
            entries.push({
              path: subPath,
              label: `${item.name}/${sub.name}`,
              kind: subIsRepo ? "repo" : "dir",
              branch: null,
              isMatch: subMatch,
            });
          }
        }
      }
    }
  }

  const filtered = entries
    .filter((entry) => {
      if (!query) return true;
      return (
        entry.path.toLowerCase().includes(query) ||
        entry.label.toLowerCase().includes(query) ||
        (entry.branch?.toLowerCase().includes(query) ?? false)
      );
    })
    .sort((a, b) => {
      if (a.isMatch !== b.isMatch) return a.isMatch ? -1 : 1;
      const rank = { worktree: 0, repo: 1, dir: 2 };
      if (rank[a.kind] !== rank[b.kind]) return rank[a.kind] - rank[b.kind];
      return a.label.localeCompare(b.label);
    })
    .slice(0, 40);

  const suggestedClonePath = await resolveSuggestedClonePath(sourceDir, input.repository);
  return { expandedSourceDir, entries: filtered, suggestedClonePath };
}

function prRef(prNumber: number): string {
  return `refs/pr-radar/pull/${prNumber}`;
}

/**
 * Fetches the PR head into a dedicated ref and resolves that ref, never FETCH_HEAD, which a
 * concurrent fetch in the same checkout can overwrite between the fetch and the lookup.
 */
async function fetchPrHead(baseRoot: string, remote: string, prNumber: number): Promise<string> {
  await assertNoUnsafeTransportConfig(baseRoot);
  const ref = prRef(prNumber);
  await runGit(baseRoot, ["fetch", "--end-of-options", remote, `+pull/${prNumber}/head:${ref}`]);
  return runGit(baseRoot, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

async function effectiveConfigKeys(repoDir: string, pattern: string): Promise<string[]> {
  let raw: Buffer = Buffer.alloc(0);
  try {
    // No `-c` here: `git config --get-regexp` also lists command-scope values, and the baseline
    // `-c http.sslVerify=true` would otherwise self-trigger the transport guard.
    const result = await execFileAsync(
      "git",
      ["-C", repoDir, "config", "--null", "--name-only", "--get-regexp", pattern],
      {
        timeout: 3_000,
        maxBuffer: MAX_BUFFER_BYTES,
        env: { ...gitEnv(), LC_ALL: "C" },
        encoding: "buffer",
      },
    );
    raw = result.stdout as Buffer;
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== 1) throw err;
    raw = Buffer.alloc(0);
  }
  const stdout = raw.toString("utf8");
  if (!Buffer.from(stdout, "utf8").equals(raw)) {
    throw new Error(
      `Could not enumerate repository git config in ${repoDir}: keys contain invalid UTF-8.`,
    );
  }
  return stdout.split("\0").filter(Boolean);
}

const UNSAFE_TRANSPORT_CONFIG =
  "^(http\\.|remote\\..*\\.(proxy|uploadpack|vcs)$|core\\.alternaterefscommand$|fetch\\.bundleuri$|url\\.)";

async function assertNoUnsafeTransportConfig(repoDir: string): Promise<void> {
  const keys = await effectiveConfigKeys(repoDir, UNSAFE_TRANSPORT_CONFIG);
  if (keys.length > 0) {
    throw new Error(
      `Repository ${repoDir} configures transport keys that could redirect or exfiltrate the fetch (${keys[0]}); remove them from its git config before starting the agent.`,
    );
  }
}

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  try {
    await runGit(
      repoDir,
      ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
      3_000,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Resetting an existing branch to `target` is only safe when it moves forward: commits that are
 * not contained in the target would otherwise fall off the branch.
 */
async function assertBranchFastForwards(
  repoDir: string,
  branch: string,
  target: string,
  targetLabel: string,
): Promise<void> {
  if (!(await branchExists(repoDir, branch))) return;
  try {
    await runGit(repoDir, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, target], 3_000);
  } catch {
    throw new Error(
      `Branch ${branch} has local commits that are not in ${targetLabel}, so it was left unchanged. Push or rename the branch, or delete it, then try again.`,
    );
  }
}

/**
 * `checkout -B` replaces a git-ignored local file (a `.env`, say) without a word when the PR tracks
 * the same path, and the dirty check does not see ignored files. Refuse before that happens.
 */
async function assertNoIgnoredFileOverwrite(
  dir: string,
  target: string,
  prNumber: number,
): Promise<void> {
  const ignored = (
    await runGit(dir, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ])
  )
    .split("\0")
    .filter(Boolean);
  if (ignored.length === 0) return;
  // `--directory` emits an ignored directory as `private/`; stripping the slash makes the pathspec
  // also match a tracked *file* named `private` (which the incoming tree replaces the directory
  // with), not just tracked files underneath it.
  const pathspecs = [...new Set(ignored.map((path) => `:(literal)${path.replace(/\/$/, "")}`))];
  const incoming = (
    await runGit(dir, ["ls-tree", "-r", "-z", "--name-only", target, "--", ...pathspecs])
  )
    .split("\0")
    .filter(Boolean);
  if (incoming.length > 0) {
    throw new Error(
      `PR #${prNumber} tracks ${incoming[0]}, which would overwrite an ignored local file in ${dir}; move that file aside, or use CWD-WORKTREE.`,
    );
  }
}

const NUL_BYTE = 0x00;
const TAB_BYTE = 0x09;
const SLASH_BYTE = 0x2f;
const GITLINK_ENTRY_PREFIX = Buffer.from("160000 ");

/** Runs git and returns its stdout undecoded, so a caller can inspect names that are not UTF-8. */
async function runGitBytes(
  cwd: string,
  args: string[],
  timeout = COMMAND_TIMEOUT_MS,
): Promise<Buffer> {
  const { stdout } = await execFileAsync("git", [...GIT_SAFETY_ARGS, "-C", cwd, ...args], {
    timeout,
    maxBuffer: MAX_BUFFER_BYTES,
    env: gitEnv(),
    encoding: "buffer",
  });
  return stdout as Buffer;
}

/** Splits `-z` output on NUL into its non-empty records, byte for byte. */
function nulSeparatedEntries(raw: Buffer): Buffer[] {
  const entries: Buffer[] = [];
  let start = 0;
  for (let end = raw.indexOf(NUL_BYTE); end !== -1; end = raw.indexOf(NUL_BYTE, start)) {
    if (end > start) entries.push(raw.subarray(start, end));
    start = end + 1;
  }
  if (start < raw.length) entries.push(raw.subarray(start));
  return entries;
}

function hasPrefix(bytes: Buffer, prefix: Buffer): boolean {
  return bytes.subarray(0, prefix.length).equals(prefix);
}

/** The path of an `ls-files -s -z` or `ls-tree -z` record: everything after its first tab. */
function entryPathBytes(entry: Buffer): Buffer {
  return entry.subarray(entry.indexOf(TAB_BYTE) + 1);
}

/**
 * The paths of the submodule (mode 160000) entries in `ls-files -s -z` output. Only these paths are
 * decoded, and strictly: a lossy decode would mangle a non-UTF-8 submodule path and let the
 * comparison against the incoming tree miss it, so that one case fails closed. Every other tracked
 * name, whatever its bytes, is skipped undecoded.
 */
function submodulePaths(dir: string, lsFilesOutput: Buffer): string[] {
  const paths: string[] = [];
  for (const entry of nulSeparatedEntries(lsFilesOutput)) {
    if (!hasPrefix(entry, GITLINK_ENTRY_PREFIX)) continue;
    const pathBytes = entryPathBytes(entry);
    const path = pathBytes.toString("utf8");
    if (!Buffer.from(path, "utf8").equals(pathBytes)) {
      throw new Error(
        `A submodule path in ${dir} is not valid UTF-8, so it cannot be checked against the incoming tree; refusing to proceed.`,
      );
    }
    paths.push(path);
  }
  return paths;
}

/**
 * The name a case-insensitive, Unicode-normalizing filesystem (the macOS default) gives a path
 * component: `SUB` and `sub`, `ſub`, `ß`, `ẞ` and `ss`, or an NFC and an NFD spelling of one name are
 * the same directory entry there. Lower, upper, lower again approximates full Unicode case folding.
 */
function foldedName(name: string): string {
  return name.normalize("NFD").toLowerCase().toUpperCase().toLowerCase().normalize("NFD");
}

/** More spellings of one directory than this are refused: no honest tree has them. */
const MAX_PATH_SPELLINGS = 8;

const MAX_SHOWN_NAME_LENGTH = 80;

/**
 * A tree-entry name from a pull request, made safe to show: quoted, with control, format (bidi),
 * private-use, unassigned and line/paragraph-separator characters, quotes and backslashes written
 * as `\u{hex}` escapes, and cut at 80 characters.
 */
function shownName(name: string): string {
  const characters = [...name];
  const escaped = characters
    .slice(0, MAX_SHOWN_NAME_LENGTH)
    .map((character) =>
      /[\p{C}\p{Zl}\p{Zp}"\\]/u.test(character)
        ? `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
        : character,
    )
    .join("");
  return `"${escaped}${characters.length > MAX_SHOWN_NAME_LENGTH ? "…" : ""}"`;
}

/**
 * `checkout -B` also silently discards a submodule's uncommitted edits and untracked files when the
 * incoming tree replaces the gitlink (or an ancestor directory holding it) with a file, symlink or
 * directory. The dirty check passes because submodules are ignored, so refuse before the switch.
 * Names are also compared case-folded and normalized: on a case-insensitive filesystem a
 * different-looking name (`SUB` beside gitlink `sub`) lands on the same directory entry. The fold is
 * an approximation; `--no-overwrite-ignore` and git's own untracked-directory abort are the backstop
 * for spellings it misses. The target tree is walked one directory level at a time by tree id (a
 * pathspec would be Unicode-precomposed by git on macOS), never listed in full, so a huge tree
 * cannot exhaust the output buffer and a crafted one cannot multiply the work.
 */
async function assertNoGitlinkToFileOverwrite(
  dir: string,
  target: string,
  prNumber: number,
): Promise<void> {
  // Any git failure here (a missing object, a bad ref) fails closed with one fixed message;
  // the git detail stays out of the text shown to the user.
  const readGitBytes = async (args: string[]): Promise<Buffer> => {
    try {
      return await runGitBytes(dir, args);
    } catch {
      throw new Error(
        `Could not read the repository to check PR #${prNumber} against its submodules; use CWD-WORKTREE.`,
      );
    }
  };
  const gitlinkPaths = submodulePaths(dir, await readGitBytes(["ls-files", "-s", "-z"]));
  if (gitlinkPaths.length === 0) return;

  type TreeChild = { name: string; folded: string; mode: string; oid: string };
  // The direct children of a tree object, listed once per tree. A name git would never write (it
  // holds a slash, or is empty, `.` or `..`) is no single path component, so no comparison by
  // component would see it land on the gitlink: refuse the tree. A non-UTF-8 sibling name without
  // a slash cannot fold onto a strictly UTF-8 submodule path and is skipped without breaking the
  // check.
  const listings = new Map<string, TreeChild[]>();
  const children = async (treeOid: string): Promise<TreeChild[]> => {
    const cached = listings.get(treeOid);
    if (cached) return cached;
    const listed: TreeChild[] = [];
    for (const entry of nulSeparatedEntries(await readGitBytes(["ls-tree", "-z", treeOid]))) {
      const tab = entry.indexOf(TAB_BYTE);
      if (tab === -1) {
        throw new Error(
          `Could not read the repository to check PR #${prNumber} against its submodules; use CWD-WORKTREE.`,
        );
      }
      const [mode = "", , oid = ""] = entry.subarray(0, tab).toString("utf8").split(" ");
      const nameBytes = entryPathBytes(entry);
      const name = nameBytes.toString("utf8");
      if (!Buffer.from(name, "utf8").equals(nameBytes)) {
        if (nameBytes.includes(SLASH_BYTE)) {
          throw new Error(
            `PR #${prNumber} has a tree entry named ${shownName(name)}, which git would never write and which could hide a collision with a submodule; use CWD-WORKTREE.`,
          );
        }
        continue;
      }
      if (name === "" || name === "." || name === ".." || name.includes("/")) {
        throw new Error(
          `PR #${prNumber} has a tree entry named ${shownName(name)}, which git would never write and which could hide a collision with a submodule; use CWD-WORKTREE.`,
        );
      }
      listed.push({ name, folded: foldedName(name), mode, oid });
    }
    listings.set(treeOid, listed);
    return listed;
  };
  const joinPath = (directory: string, name: string): string =>
    directory === "" ? name : `${directory}/${name}`;
  const rootOid = (await readGitBytes(["rev-parse", "--verify", `${target}^{tree}`]))
    .toString("utf8")
    .trim();

  for (const path of gitlinkPaths) {
    const parts = path.split("/");
    // The directories of the target tree that carry the path so far under some spelling.
    let frontier = [{ path: "", oid: rootOid }];
    for (const [index, part] of parts.entries()) {
      const folded = foldedName(part);
      const isLeaf = index === parts.length - 1;
      const upToHere = parts.slice(0, index + 1).join("/");
      const matches: { path: string; mode: string; oid: string }[] = [];
      for (const directory of frontier) {
        for (const child of await children(directory.oid)) {
          if (child.folded === folded) {
            matches.push({ ...child, path: joinPath(directory.path, child.name) });
          }
        }
      }
      if (matches.length > MAX_PATH_SPELLINGS) {
        throw new Error(
          `PR #${prNumber} spells ${upToHere} in too many case or Unicode variants to verify that the submodule under ${path} survives; use CWD-WORKTREE.`,
        );
      }
      const exact = matches.find((match) => match.path === upToHere);
      if (isLeaf) {
        // A gitlink that becomes anything but another gitlink (file, symlink, directory, or
        // removed) discards the submodule's working tree.
        if (exact?.mode !== "160000") {
          throw new Error(
            `PR #${prNumber} replaces the submodule under ${path} with a regular file, symlink or directory, which would discard uncommitted changes inside it; move those changes aside, or use CWD-WORKTREE.`,
          );
        }
        // The gitlink itself must be the only entry that folds to its name.
        if (matches.length > 1) {
          throw new Error(
            `PR #${prNumber} adds an entry that collides with the submodule under ${path} on a case-insensitive or Unicode-normalizing filesystem, which would discard uncommitted changes inside it; move those changes aside, or use CWD-WORKTREE.`,
          );
        }
        continue;
      }
      // An ancestor directory that becomes a leaf (file or symlink) also discards the subtree.
      if (exact && exact.mode !== "040000") {
        throw new Error(
          `PR #${prNumber} replaces the submodule under ${upToHere} with a regular file or symlink, which would discard uncommitted changes inside it; move those changes aside, or use CWD-WORKTREE.`,
        );
      }
      // Another spelling may only be a directory, which merges into the same one.
      if (matches.some((match) => match.mode !== "040000")) {
        throw new Error(
          `PR #${prNumber} adds a file that collides with the directory holding the submodule under ${upToHere} on a case-insensitive or Unicode-normalizing filesystem, which would discard uncommitted changes inside it; move those changes aside, or use CWD-WORKTREE.`,
        );
      }
      frontier = matches;
    }
  }
}

/** The checked-out branch, or null on a detached HEAD. A git failure is an error, not "detached". */
async function currentBranch(repoDir: string): Promise<string | null> {
  const name = await runGit(repoDir, ["branch", "--show-current"], 3_000);
  return name || null;
}

/** Remote branch names that stand in for a default branch the remote has not recorded. */
const CONVENTIONAL_DEFAULT_BRANCHES = ["main", "master"];

/**
 * New issue branches start from the remote default branch. Without a recorded remote default the
 * current HEAD is used, but only when it is already on the conventional default branch (`main` or
 * `master`) of the remote: a PR branch, a detached PR checkout or a local-only commit would carry
 * unmerged, possibly untrusted code. Being on some other remote branch, such as a pushed PR branch,
 * does not count.
 */
async function resolveIssueStartPoint(baseRoot: string, remote: string): Promise<string> {
  const remoteHead = await runGit(
    baseRoot,
    ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`],
    3_000,
  ).catch(() => "");
  if (remoteHead) {
    const resolved = await runGit(
      baseRoot,
      ["rev-parse", "--verify", "--quiet", `${remoteHead}^{commit}`],
      3_000,
    ).catch(() => "");
    if (resolved) return resolved;
  }
  // One commit is checked and one is returned: another launch can move HEAD in between.
  // `--quiet` makes an unborn HEAD (no commit yet) exit 1 without a message; a timeout or any
  // other failure still surfaces as itself.
  const head = await runGit(
    baseRoot,
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    3_000,
  ).catch((err: unknown) => {
    if ((err as { code?: unknown } | null)?.code === 1) return "";
    throw err;
  });
  if (!head) {
    throw new Error(
      `Base checkout ${baseRoot} has no recorded default branch for ${remote} and no commit checked out yet; run git remote set-head ${remote} --auto there, or make a first commit on the default branch.`,
    );
  }
  const branch = await currentBranch(baseRoot);
  if (branch?.startsWith("pr-radar/")) {
    throw new Error(
      `Base checkout ${baseRoot} is on ${branch} and has no recorded default branch for ${remote}; check out the default branch there, or use another directory.`,
    );
  }
  for (const name of CONVENTIONAL_DEFAULT_BRANCHES) {
    // `show-ref --verify` takes only the exact full ref name. `for-each-ref` would also match a
    // branch named `main/x` by prefix, and `rev-parse` falls back to a tag literally named
    // `refs/remotes/origin/main`; a pushed branch or tag could be named either way.
    const ref = await runGit(
      baseRoot,
      ["show-ref", "--verify", "--hash", `refs/remotes/${remote}/${name}`],
      3_000,
    ).catch(() => "");
    if (!ref) continue;
    const tip = await runGit(baseRoot, ["rev-parse", "--verify", `${ref}^{commit}`], 3_000);
    const published = await runGit(
      baseRoot,
      ["merge-base", "--is-ancestor", head, tip],
      3_000,
    ).then(
      () => true,
      () => false,
    );
    if (published) return head;
  }
  throw new Error(
    `Base checkout ${baseRoot} has no recorded default branch for ${remote} and its HEAD is not on ${remote}/main or ${remote}/master, so it may carry unmerged code; run git remote set-head ${remote} --auto there, or check out the default branch.`,
  );
}

async function refreshPrWorktree(
  baseRoot: string,
  worktreePath: string,
  matchingRemote: string,
  prNumber: number,
  localBranchName: string,
): Promise<void> {
  const dirty = await runGit(worktreePath, [
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--ignore-submodules=all",
  ]);
  if (dirty) {
    throw new Error(
      `Existing worktree ${worktreePath} has uncommitted changes; commit or stash them before updating PR #${prNumber}.`,
    );
  }
  const prHead = await fetchPrHead(baseRoot, matchingRemote, prNumber);
  await assertBranchFastForwards(baseRoot, localBranchName, prHead, `the head of PR #${prNumber}`);
  await assertNoIgnoredFileOverwrite(worktreePath, prHead, prNumber);
  await assertNoGitlinkToFileOverwrite(worktreePath, prHead, prNumber);
  await runGit(worktreePath, ["checkout", "--no-overwrite-ignore", "-B", localBranchName, prHead]);
  const wtHead = await runGit(worktreePath, ["rev-parse", "HEAD"]);
  if (wtHead !== prHead) {
    throw new Error(`Worktree verification failed for PR #${prNumber}.`);
  }
}

/**
 * A reused issue worktree may be a half-created one (a `worktree add --no-checkout` whose checkout
 * failed and left every tracked file missing). Re-materialize the branch in that case; otherwise
 * the user's work is present and left alone.
 */
async function refreshIssueWorktree(worktreePath: string, localBranchName: string): Promise<void> {
  // A reused issue worktree must already be materialized. `ls-files` is empty only for a
  // `worktree add --no-checkout` whose checkout never ran (or a fully staged deletion). Recover
  // only when the directory holds nothing but `.git`; otherwise refuse rather than overwrite data
  // that `git status` alone would miss (ignored files, hidden untracked files).
  void localBranchName;
  const tracked = await runGit(worktreePath, ["ls-files"], 3_000);
  if (tracked) return;
  const localData = (await readdir(worktreePath)).filter((name) => name !== ".git");
  if (localData.length > 0) {
    throw new Error(
      `Existing worktree ${worktreePath} has no tracked files but contains local data; move that data aside or remove the worktree before reusing it.`,
    );
  }
  await runGit(worktreePath, ["checkout", "--force"], CLONE_TIMEOUT_MS);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Materializes a worktree that `worktree add --no-checkout` just registered. When the checkout
 * fails, the half-created worktree is removed, so the next request does not find it by branch and
 * hand back an unpopulated directory. If that removal fails too, both errors are reported: the
 * original cause must not be lost, and the leftover worktree needs to be named.
 */
async function populateNewWorktree(baseRoot: string, worktreePath: string): Promise<void> {
  try {
    await runGit(worktreePath, ["checkout", "--force"], CLONE_TIMEOUT_MS);
  } catch (checkoutError) {
    try {
      // No short timeout: the cleanup must be allowed to finish.
      await runGit(baseRoot, ["worktree", "remove", "--force", "--", worktreePath]);
    } catch (removalError) {
      throw new AggregateError(
        [checkoutError, removalError],
        `Checking out the new worktree ${worktreePath} failed (${errorMessage(checkoutError)}), and removing the half-created worktree failed too (${errorMessage(removalError)}); remove it with git worktree remove --force.`,
      );
    }
    throw checkoutError;
  }
}

/**
 * Launches whose workspace is being prepared right now, one entry per repository and item. Two
 * launches for the same item would race into the same clone, branch and worktree (a double click,
 * or two devices), so a second identical request gets the running launch's promise and both see one
 * result. A second request that differs (another directory or mode) is refused instead, since the
 * running launch's result would not answer it.
 */
const launchesInFlight = new Map<
  string,
  { signature: string; result: Promise<z.output<typeof prepareWorkspaceCwd.output>> }
>();

export function prepareWorkspaceCwdHandler(
  input: z.output<typeof prepareWorkspaceCwd.input>,
  readSettings: ReadWorkspaceSettings,
): Promise<z.output<typeof prepareWorkspaceCwd.output>> {
  const launchKey = `${input.repository.toLowerCase()}#${input.itemKind}-${input.prNumber}`;
  const signature = JSON.stringify(input);
  const running = launchesInFlight.get(launchKey);
  if (running) {
    if (running.signature === signature) return running.result;
    return Promise.reject(
      new Error(
        `A launch for ${input.itemKind} #${input.prNumber} of ${input.repository} is already preparing its workspace with different settings; wait for it to finish, then try again.`,
      ),
    );
  }
  const result = prepareLockedWorkspaceCwd(input, readSettings).finally(() => {
    launchesInFlight.delete(launchKey);
  });
  launchesInFlight.set(launchKey, { signature, result });
  return result;
}

async function prepareLockedWorkspaceCwd(
  input: z.output<typeof prepareWorkspaceCwd.input>,
  readSettings: ReadWorkspaceSettings,
): Promise<z.output<typeof prepareWorkspaceCwd.output>> {
  if (!isValidRepositorySlug(input.repository)) {
    throw new Error(`Invalid repository name: ${input.repository}`);
  }
  if (input.targetDir && !isAbsoluteOrHomePath(input.targetDir)) {
    throw new Error(`Target directory must be an absolute or ~/ path: ${input.targetDir}`);
  }

  const settings = await readSettings();
  // Clone, remote matching and fetch are github.com only; a launch would check out the same-named
  // github.com repository while the prompt cites the Enterprise pull request.
  const host = settings.githubHost.toLowerCase();
  if (host && host !== "github.com") {
    throw new Error(
      `Cannot launch from ${host}: PR Radar clones and fetches pull requests from github.com only. Clear the GitHub host setting to launch, or open the pull request on ${host} yourself.`,
    );
  }
  const sourceDir = await resolveSourceDir(settings.sourceCodeDir);
  let baseRoot = input.targetDir ? expandUserPath(input.targetDir) : "";
  if (input.targetDir) {
    await assertInsideSourceDir(sourceDir, baseRoot, "Target directory");
  }
  let cloned = false;

  if (!baseRoot) {
    baseRoot = await resolveSuggestedClonePath(sourceDir, input.repository);
    // A symlink in the source directory can point at a checkout elsewhere.
    await assertInsideSourceDir(sourceDir, baseRoot, "Base checkout");
  }

  let matchingRemote = "origin";
  if (!(await exists(baseRoot))) {
    if (!input.allowClone) {
      throw new Error(
        `Directory does not exist: ${baseRoot}. Select "Clone ${input.repository}" to clone it.`,
      );
    }
    await mkdir(dirname(baseRoot), { recursive: true });
    await cloneGitHubRepo(input.repository, baseRoot);
    cloned = true;
  } else {
    const info = await stat(baseRoot);
    if (!info.isDirectory()) {
      throw new Error(`Target path is not a directory: ${baseRoot}`);
    }
    if (!(await isGitRepo(baseRoot))) {
      // If a worktree subdirectory was picked, let git discovery find it, otherwise require a git repo.
      const commonDir = await runGit(baseRoot, ["rev-parse", "--git-common-dir"]).catch(() => "");
      if (!commonDir) {
        throw new Error(`Target directory is not a git repository: ${baseRoot}`);
      }
    }
    const worktreeRoot = await runGit(baseRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
    ]).catch(() => "");
    if (!worktreeRoot) {
      throw new Error(`Target directory is not a git worktree: ${baseRoot}`);
    }
    baseRoot = worktreeRoot;
    await assertInsideSourceDir(sourceDir, baseRoot, "Git worktree root");
    const matched = await findMatchingRemote(baseRoot, input.repository);
    if (!matched) {
      throw new Error(
        `Target directory ${baseRoot} does not match repository ${input.repository}.`,
      );
    }
    matchingRemote = matched;
  }

  const localBranchName =
    input.itemKind === "issue"
      ? `pr-radar/issue-${input.prNumber}`
      : `pr-radar/pr-${input.prNumber}`;

  if (input.cwdMode === "CWD-BASE") {
    const branchBeforeSwitch = await currentBranch(baseRoot);
    if (!branchBeforeSwitch) {
      throw new Error(
        `Base checkout ${baseRoot} is in detached HEAD; check out a branch or use CWD-WORKTREE.`,
      );
    }
    const dirty = await runGit(baseRoot, [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignore-submodules=all",
    ]);
    if (dirty) {
      throw new Error(
        `Base checkout ${baseRoot} has uncommitted or untracked changes; commit, stash or remove them, or use CWD-WORKTREE.`,
      );
    }
    const warning = `CWD-BASE will switch ${baseRoot} from ${branchBeforeSwitch} to ${localBranchName}.`;
    if (input.itemKind === "pr") {
      const prHead = await fetchPrHead(baseRoot, matchingRemote, input.prNumber);
      await assertBranchFastForwards(
        baseRoot,
        localBranchName,
        prHead,
        `the head of PR #${input.prNumber}`,
      );
      await assertNoIgnoredFileOverwrite(baseRoot, prHead, input.prNumber);
      await assertNoGitlinkToFileOverwrite(baseRoot, prHead, input.prNumber);
      await runGit(baseRoot, ["checkout", "--no-overwrite-ignore", "-B", localBranchName, prHead]);
      const headSha = await runGit(baseRoot, ["rev-parse", "HEAD"]);
      if (headSha !== prHead) {
        throw new Error(`Checkout verification failed for PR #${input.prNumber}.`);
      }
    } else if (await branchExists(baseRoot, localBranchName)) {
      // A tag of the same name would win a bare name lookup; the checkout takes the branch.
      const branchRef = `refs/heads/${localBranchName}`;
      await assertNoIgnoredFileOverwrite(baseRoot, branchRef, input.prNumber);
      await assertNoGitlinkToFileOverwrite(baseRoot, branchRef, input.prNumber);
      await runGit(baseRoot, ["checkout", "--no-overwrite-ignore", localBranchName]);
    } else {
      const startPoint = await resolveIssueStartPoint(baseRoot, matchingRemote);
      await assertNoIgnoredFileOverwrite(baseRoot, startPoint, input.prNumber);
      await assertNoGitlinkToFileOverwrite(baseRoot, startPoint, input.prNumber);
      await runGit(baseRoot, [
        "checkout",
        "--no-overwrite-ignore",
        "-b",
        localBranchName,
        startPoint,
      ]);
    }
    return {
      cwd: baseRoot,
      baseRoot,
      cwdTag: "CWD-BASE",
      cloned,
      worktreeCreated: false,
      warning,
    };
  }

  // CWD-WORKTREE: reuse existing worktree for this PR/issue branch if present (never reuse baseRoot).
  const resolvedBaseRoot = resolve(baseRoot);
  const existingWorktrees = await listWorktrees(baseRoot);
  // A CWD-BASE launch leaves the branch checked out in the base checkout, where `worktree add`
  // cannot also use it. Refuse, naming it, rather than fail inside git or quietly work in the base.
  const heldByBase = existingWorktrees.some(
    (wt) => wt.branch === localBranchName && resolve(wt.path) === resolvedBaseRoot,
  );
  if (heldByBase) {
    throw new Error(
      `Branch ${localBranchName} is checked out in the base checkout ${baseRoot} (an earlier CWD-BASE launch), so a worktree cannot use it too; switch that checkout to another branch, or launch with CWD-BASE.`,
    );
  }
  const existing = existingWorktrees.find(
    (wt) => wt.branch === localBranchName && resolve(wt.path) !== resolvedBaseRoot,
  );
  if (existing) {
    // `git worktree list` can name a worktree anywhere on disk.
    await assertInsideSourceDir(sourceDir, existing.path, "Existing worktree");
    if (input.itemKind === "pr") {
      await refreshPrWorktree(
        baseRoot,
        existing.path,
        matchingRemote,
        input.prNumber,
        localBranchName,
      );
    } else {
      await refreshIssueWorktree(existing.path, localBranchName);
    }
    return {
      cwd: existing.path,
      baseRoot,
      cwdTag: "CWD-WORKTREE",
      cloned,
      worktreeCreated: false,
    };
  }

  const worktreeFolder =
    input.worktreeName?.trim() ||
    defaultWorktreeName(input.repository, input.prNumber, input.headRefName, input.itemKind);
  if (!isValidWorktreeName(worktreeFolder)) {
    throw new Error(`Invalid worktree folder name: ${worktreeFolder}`);
  }
  const worktreePath = join(dirname(baseRoot), worktreeFolder);
  await assertInsideSourceDir(sourceDir, worktreePath, "Worktree folder");

  if (await exists(worktreePath)) {
    const [baseCommonDir, wtCommonDir, wtBranch] = await Promise.all([
      resolveGitCommonDir(baseRoot),
      resolveGitCommonDir(worktreePath),
      runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"], 3_000).catch(() => ""),
    ]);
    if (!baseCommonDir || wtCommonDir !== baseCommonDir || wtBranch !== localBranchName) {
      throw new Error(
        `Existing folder ${worktreePath} is not a worktree of ${input.repository} on branch ${localBranchName}. Choose a different worktree name.`,
      );
    }
    if (input.itemKind === "pr") {
      await refreshPrWorktree(
        baseRoot,
        worktreePath,
        matchingRemote,
        input.prNumber,
        localBranchName,
      );
    } else {
      await refreshIssueWorktree(worktreePath, localBranchName);
    }
    return {
      cwd: worktreePath,
      baseRoot,
      cwdTag: "CWD-WORKTREE",
      cloned,
      worktreeCreated: false,
    };
  }

  if (input.itemKind === "issue") {
    if (await branchExists(baseRoot, localBranchName)) {
      await runGit(baseRoot, [
        "worktree",
        "add",
        "--no-checkout",
        "--",
        worktreePath,
        localBranchName,
      ]);
    } else {
      const startPoint = await resolveIssueStartPoint(baseRoot, matchingRemote);
      await runGit(baseRoot, [
        "worktree",
        "add",
        "--no-checkout",
        "-b",
        localBranchName,
        "--",
        worktreePath,
        startPoint,
      ]);
    }
    await populateNewWorktree(baseRoot, worktreePath);
  } else {
    const prHead = await fetchPrHead(baseRoot, matchingRemote, input.prNumber);
    await assertBranchFastForwards(
      baseRoot,
      localBranchName,
      prHead,
      `the head of PR #${input.prNumber}`,
    );
    await runGit(baseRoot, [
      "worktree",
      "add",
      "--no-checkout",
      "-B",
      localBranchName,
      "--",
      worktreePath,
      prHead,
    ]);
    await populateNewWorktree(baseRoot, worktreePath);
  }

  return {
    cwd: worktreePath,
    baseRoot,
    cwdTag: "CWD-WORKTREE",
    cloned,
    worktreeCreated: true,
  };
}
