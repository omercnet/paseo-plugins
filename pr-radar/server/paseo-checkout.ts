import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { promisify } from "node:util";
import type { z } from "zod";
import type { prepareWorkspaceCwd } from "../shared/viewer-scope";
import {
  defaultWorktreeName,
  ghEnv,
  isAbsoluteOrHomePath,
  isValidRepositorySlug,
  isValidWorktreeName,
  resolveLaunchBase,
  type WorkspaceOpsSettings,
} from "./workspace-ops";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const LIST_PAGE_LIMIT = 200;
const LIST_MAX_PAGES = 50;

/** Metadata key that marks a workspace PR Radar created through Paseo for one row. */
export const ITEM_METADATA_KEY = "pr-radar.item";

type PrepareInput = z.output<typeof prepareWorkspaceCwd.input>;
type PrepareOutput = z.output<typeof prepareWorkspaceCwd.output>;

interface WorkspaceEntryLike {
  id: string;
  workspaceDirectory?: string;
  metadata?: Record<string, unknown>;
  archivingAt?: string | null;
}

interface WorkspaceListLike {
  entries: WorkspaceEntryLike[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

interface WorkspaceHandleLike {
  readonly id: string;
  readonly directory: string | null;
  readonly metadata: Record<string, unknown> | null;
  /** Top-level keys replace; needs a host with workspace metadata support. */
  setMetadata(patch: Record<string, string>): Promise<void>;
  archive(): Promise<{ archivedAt: string | null; error: string | null }>;
}

/**
 * The part of the Paseo host API this backend uses, described structurally so shipped code does
 * not import `@getpaseo/client`.
 */
export interface PaseoCheckoutHost {
  workspaces: {
    list(options?: {
      includeBackground?: boolean;
      page?: { limit: number; cursor?: string };
    }): Promise<WorkspaceListLike>;
    create(options: {
      title?: string;
      metadata?: Record<string, string>;
      source:
        | { kind: "directory"; path: string }
        | {
            kind: "worktree";
            cwd?: string;
            action?: "branch-off" | "checkout";
            refName?: string;
            branchName?: string;
            checkoutSource?: {
              kind: "change_request";
              forge?: string;
              number: number;
              projectPath?: string;
            };
            worktreeSlug?: string;
          };
    }): Promise<WorkspaceHandleLike>;
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

/** Git for reading the created worktree and branch state. PR checkout itself is Paseo's. */
const GIT_SAFETY_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.pager=cat",
];

async function runGit(cwd: string, args: string[], timeout = COMMAND_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync("git", [...GIT_SAFETY_ARGS, "-C", cwd, ...args], {
    timeout,
    maxBuffer: MAX_BUFFER_BYTES,
    env: { ...ghEnv(), GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout.trim();
}

/**
 * gh pinned to github.com: launches are github.com only, so a GH_HOST in the daemon environment
 * (for example an Enterprise host) must not send the PR lookup to another host.
 */
async function runGh(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("gh", args, {
    cwd,
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    env: { ...ghEnv(), GH_HOST: `github.com` },
  });
  return stdout.trim();
}

export function itemMetadataValue(
  input: Pick<PrepareInput, "repository" | "itemKind" | "prNumber">,
) {
  return `${input.itemKind}:${input.repository.trim().toLowerCase()}#${input.prNumber}`;
}

export function issueBranchName(repository: string, issueNumber: number): string {
  return `pr-radar/${repository.trim().toLowerCase()}/issue-${issueNumber}`;
}

/**
 * The repository `gh` resolves the checkout to, which is the repository Paseo's PR lookup asks
 * for a pull request. `gh repo view` with no argument prefers an `upstream` remote, but
 * `gh repo set-default` or a fork without `upstream` makes it the fork.
 */
async function ghResolvedRepository(baseRoot: string): Promise<string> {
  let out: string;
  try {
    out = await runGh(baseRoot, ["repo", "view", "--json", "owner,name"]);
  } catch (err) {
    throw new Error(
      `Could not tell which GitHub repository gh resolves ${baseRoot} to (${firstLine(errorMessage(err))}); refusing the Paseo checkout.`,
    );
  }
  try {
    const parsed = JSON.parse(out) as { owner?: { login?: unknown }; name?: unknown };
    if (typeof parsed.owner?.login === "string" && typeof parsed.name === "string") {
      return `${parsed.owner.login}/${parsed.name}`.toLowerCase();
    }
  } catch {
    // fall through
  }
  throw new Error(
    `gh repo view returned no repository for ${baseRoot}; refusing the Paseo checkout.`,
  );
}

async function pullRequestHeadSha(baseRoot: string, repository: string, prNumber: number) {
  const out = await runGh(baseRoot, [
    "api",
    `repos/${repository}/pulls/${prNumber}`,
    "--jq",
    ".head.sha",
  ]);
  const sha = out.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) {
    throw new Error(`Could not read the head commit of ${repository}#${prNumber} from GitHub.`);
  }
  return sha;
}

async function branchTip(baseRoot: string, branch: string): Promise<string | null> {
  return runGit(
    baseRoot,
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    3_000,
  ).catch(() => null);
}

async function localBranchNames(baseRoot: string): Promise<Set<string>> {
  const out = await runGit(baseRoot, [`for-each-ref`, `--format=%(refname:short)`, `refs/heads`]);
  return new Set(
    out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

/**
 * Note about branches that appeared while a failed creation ran. They are reported, never
 * deleted: another launch, an agent or the user can create a branch in the same repository
 * meanwhile, and Paseo does not say which branch it created.
 */
async function leftoverBranchNote(baseRoot: string, before: Set<string>): Promise<string> {
  try {
    const after = await localBranchNames(baseRoot);
    const branches = [...after].filter((branch) => !before.has(branch));
    if (branches.length === 0) return ``;
    return (
      ` Local branches new since the launch started were left in place: ` +
      branches.join(", ") +
      `. A branch left by the failed creation may be among them; remove it with git branch -D only if it is unused.`
    );
  } catch (err) {
    return (
      ` A local branch left by the failed creation may remain; it was not deleted (` +
      errorMessage(err) +
      `).`
    );
  }
}

/**
 * Finds the workspace recorded for this item. Stops at the first match. If the scan cannot reach
 * the end of the list (page cap, or more pages without a cursor), it fails instead of reporting
 * `none found`, which would create a duplicate workspace.
 */
async function findReusableWorkspace(
  paseo: PaseoCheckoutHost,
  itemValue: string,
): Promise<WorkspaceEntryLike | null> {
  let cursor: string | undefined;
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const result = await paseo.workspaces.list({
      includeBackground: true,
      page: { limit: LIST_PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
    });
    for (const entry of result.entries) {
      if (entry.archivingAt) continue;
      if (entry.metadata?.[ITEM_METADATA_KEY] !== itemValue) continue;
      if (!entry.workspaceDirectory || !(await exists(entry.workspaceDirectory))) continue;
      return entry;
    }
    if (!result.pageInfo.hasMore) return null;
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!cursor) {
      throw new Error(
        `Could not finish listing Paseo workspaces (more pages but no cursor), so an existing workspace for this item cannot be ruled out; try again.`,
      );
    }
  }
  throw new Error(
    `Could not finish listing Paseo workspaces within ` +
      LIST_MAX_PAGES +
      ` pages, so an existing workspace for this item cannot be ruled out; archive unused workspaces or try again.`,
  );
}

function discardNote(problem: string | null): string {
  return problem
    ? ` Archiving the new workspace failed: ${problem}.`
    : ` The new workspace was archived.`;
}

async function headOf(directory: string): Promise<string> {
  return (await runGit(directory, ["rev-parse", "HEAD"])).toLowerCase();
}

async function discardWorkspace(handle: WorkspaceHandleLike): Promise<string | null> {
  try {
    const result = await handle.archive();
    if (result.archivedAt) return null;
    return result.error ?? "archive did not complete";
  } catch (err) {
    return errorMessage(err);
  }
}

/**
 * CWD-WORKTREE launch through Paseo (`checkoutBackend: "paseo"`). The base checkout is resolved
 * read-only; Paseo creates (or PR Radar reuses) the workspace.
 */
export async function preparePaseoWorkspaceCwd(
  input: PrepareInput,
  settings: WorkspaceOpsSettings,
  paseo: PaseoCheckoutHost,
): Promise<PrepareOutput> {
  if (!isValidRepositorySlug(input.repository)) {
    throw new Error(`Invalid repository name: ${input.repository}`);
  }
  if (input.targetDir && !isAbsoluteOrHomePath(input.targetDir)) {
    throw new Error(`Target directory must be an absolute or ~/ path: ${input.targetDir}`);
  }
  const host = settings.githubHost.toLowerCase();
  if (host && host !== "github.com") {
    throw new Error(
      `Cannot launch from ${host}: PR Radar clones and fetches pull requests from github.com only. Clear the GitHub host setting to launch, or open the pull request on ${host} yourself.`,
    );
  }

  const { baseRoot, cloned } = await resolveLaunchBase(input, settings);
  const repository = input.repository.trim();
  const itemValue = itemMetadataValue(input);
  const label = `${input.itemKind === "issue" ? "issue" : "PR"} #${input.prNumber}`;

  // Fork refusal, keyed on the repository gh resolves this checkout to: that is the repository
  // Paseo looks the pull request up in.
  if (input.itemKind === "pr") {
    const resolved = await ghResolvedRepository(baseRoot);
    if (resolved !== repository.toLowerCase()) {
      throw new Error(
        `Refusing to check out PR #${input.prNumber} of ${repository} through Paseo: gh resolves ${baseRoot} to ${resolved}, so Paseo could check out ${resolved}'s own PR #${input.prNumber}. Use a checkout gh resolves to ${repository}, or set checkoutBackend to legacy.`,
      );
    }
  }

  const existing = await findReusableWorkspace(paseo, itemValue);
  if (existing?.workspaceDirectory) {
    let warning: string | undefined;
    if (input.itemKind === "pr") {
      const expected = await pullRequestHeadSha(baseRoot, repository, input.prNumber).catch(
        () => null,
      );
      const actual = await headOf(existing.workspaceDirectory).catch(() => null);
      if (expected && actual && expected !== actual) {
        warning = `The reused workspace for PR #${input.prNumber} is at ${actual.slice(0, 12)}, not the PR head ${expected.slice(0, 12)}; it was not refreshed.`;
      }
    }
    return {
      cwd: existing.workspaceDirectory,
      baseRoot,
      cwdTag: "CWD-WORKTREE",
      cloned,
      worktreeCreated: false,
      ...(warning ? { warning } : {}),
    };
  }

  const expectedHead =
    input.itemKind === "pr" ? await pullRequestHeadSha(baseRoot, repository, input.prNumber) : null;

  const worktreeSlug =
    input.worktreeName?.trim() ||
    defaultWorktreeName(repository, input.prNumber, input.headRefName, input.itemKind);
  if (!isValidWorktreeName(worktreeSlug)) {
    throw new Error(`Invalid worktree folder name: ${worktreeSlug}`);
  }

  let source: Parameters<PaseoCheckoutHost["workspaces"]["create"]>[0]["source"];
  if (input.itemKind === "pr") {
    source = {
      kind: "worktree",
      cwd: baseRoot,
      action: "checkout",
      checkoutSource: {
        kind: "change_request",
        forge: "github",
        number: input.prNumber,
        projectPath: repository,
      },
      worktreeSlug,
    };
  } else {
    const branch = issueBranchName(repository, input.prNumber);
    const branchExists = (await branchTip(baseRoot, branch)) !== null;
    source = branchExists
      ? { kind: "worktree", cwd: baseRoot, action: "checkout", refName: branch, worktreeSlug }
      : {
          kind: "worktree",
          cwd: baseRoot,
          action: "branch-off",
          branchName: branch,
          worktreeSlug,
        };
  }

  const branchesBefore = await localBranchNames(baseRoot);
  let created: WorkspaceHandleLike;
  try {
    // No item metadata yet: the workspace becomes reusable only after every check below passes.
    created = await paseo.workspaces.create({
      title: `${repository}#${input.prNumber}`,
      source,
    });
  } catch (err) {
    const message = errorMessage(err);
    const cleanup = message.includes(`worktree.create.after failed`)
      ? await leftoverBranchNote(baseRoot, branchesBefore)
      : ``;
    throw new Error(`${message}${cleanup}`);
  }

  const directory = created.directory;
  if (!directory) {
    const problem = await discardWorkspace(created);
    throw new Error(
      `Paseo created workspace ${created.id} for ${label} without a directory.${discardNote(problem)}`,
    );
  }

  // Backstop: the checked-out commit must be the pull request's head on the row's repository.
  if (expectedHead) {
    let actual: string;
    try {
      actual = await headOf(directory);
    } catch (err) {
      const problem = await discardWorkspace(created);
      throw new Error(
        `Could not read the checked-out commit of the new workspace for PR #${input.prNumber} of ${repository} (${errorMessage(err)}); the workspace was not marked for reuse.${discardNote(problem)}${await leftoverBranchNote(baseRoot, branchesBefore)}`,
      );
    }
    if (actual !== expectedHead) {
      const problem = await discardWorkspace(created);
      throw new Error(
        `Paseo checked out ${actual.slice(0, 12)} for PR #${input.prNumber} of ${repository}, but the PR head is ${expectedHead.slice(0, 12)}; the workspace was not marked for reuse.${discardNote(problem)}${await leftoverBranchNote(baseRoot, branchesBefore)}`,
      );
    }
  }

  // Mark the workspace reusable only now that the directory, and for PRs the head, are verified.
  // Workspace metadata is what reuse looks up, so a host that cannot store it cannot be used.
  try {
    await created.setMetadata({ [ITEM_METADATA_KEY]: itemValue });
  } catch (err) {
    const problem = await discardWorkspace(created);
    throw new Error(
      `Paseo could not store workspace metadata for ${label} (${errorMessage(err)}); the Paseo checkout backend needs a host that supports workspace metadata.${discardNote(problem)}`,
    );
  }

  return {
    cwd: directory,
    baseRoot,
    cwdTag: `CWD-WORKTREE`,
    cloned,
    worktreeCreated: true,
  };
}
