import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ITEM_METADATA_KEY,
  issueBranchName,
  type PaseoCheckoutHost,
} from "../server/paseo-checkout";
import { prepareWorkspaceCwdHandler } from "../server/workspace-ops";
import { DEFAULT_PR_RADAR_SETTINGS, PrRadarSettingsSchema } from "../shared/settings";

const tempDirs: string[] = [];
const NO_SOURCE_DIR = "/nonexistent-source-dir";
let sourceDir = NO_SOURCE_DIR;

type Backend = "legacy" | "paseo";
function settings(checkoutBackend?: Backend) {
  return async () => ({
    sourceCodeDir: sourceDir,
    routingScriptPath: "",
    githubHost: "",
    ...(checkoutBackend ? { checkoutBackend } : {}),
  });
}

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file:ssh");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", realpathSync(tmpdir()));
  sourceDir = NO_SOURCE_DIR;
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function gitIn(dir: string, args: string[]): string {
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) {
    delete env[key];
  }
  return execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env })
    .toString()
    .trim();
}

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-radar-paseo-")));
  tempDirs.push(root);
  if (sourceDir === NO_SOURCE_DIR) sourceDir = root;
  return root;
}

/** A checkout of owner/repo on main, plus a PR head commit that is not on main. */
function makeRepo(root: string): { repoDir: string; mainSha: string; prHead: string } {
  const repoDir = join(root, "repo");
  mkdirSync(repoDir, { recursive: true });
  gitIn(repoDir, ["init", "-q", "-b", "main"]);
  gitIn(repoDir, ["config", "user.email", "test@example.com"]);
  gitIn(repoDir, ["config", "user.name", "Test"]);
  writeFileSync(join(repoDir, "README.md"), "hello\n");
  gitIn(repoDir, ["add", "README.md"]);
  gitIn(repoDir, ["commit", "-q", "-m", "init"]);
  gitIn(repoDir, ["remote", "add", "origin", "git@github.com:owner/repo.git"]);
  const mainSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
  gitIn(repoDir, ["checkout", "-q", "-b", "pr-head"]);
  writeFileSync(join(repoDir, "pr.txt"), "pr\n");
  gitIn(repoDir, ["add", "pr.txt"]);
  gitIn(repoDir, ["commit", "-q", "-m", "pr head"]);
  const prHead = gitIn(repoDir, ["rev-parse", "HEAD"]);
  gitIn(repoDir, ["checkout", "-q", "main"]);
  gitIn(repoDir, ["branch", "-D", "pr-head"]);
  return { repoDir, mainSha, prHead };
}

/** Fake gh: repo view answers ghResolved; the pulls API answers headSha. */
function stubGh(root: string, ghResolved: string, headSha: string): void {
  const [owner, name] = ghResolved.split("/");
  const binDir = mkdtempSync(join(root, "gh-stub-"));
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "repo" ] && [ "$2" = "view" ]; then',
    `  echo '{"owner":{"login":"${owner}"},"name":"${name}"}'`,
    "  exit 0",
    "fi",
    'if [ "$1" = "api" ]; then',
    `  echo '${headSha}'`,
    "  exit 0",
    "fi",
    "exit 1",
    "",
  ].join("\n");
  writeFileSync(join(binDir, "gh"), script);
  chmodSync(join(binDir, "gh"), 0o755);
  vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
}

interface FakeWorkspace {
  id: string;
  workspaceDirectory?: string;
  metadata?: Record<string, unknown>;
  branch: string | null;
}

interface CreateCall {
  metadata?: Record<string, string>;
  source: Record<string, unknown>;
}

/**
 * Fake Paseo host. create mimics the spike: a PR checkout makes a local branch named after the
 * head ref (suffixed when the name is taken), an issue branch-off makes branchName, and a
 * throwing worktree.create.after hook removes the worktree but leaves the new branch.
 */
function fakePaseo(options: {
  repoDir: string;
  worktreeRoot: string;
  prHead: string;
  headRef?: string;
  checkedOutSha?: string;
  failAfterHook?: boolean;
  dropMetadata?: boolean;
  existing?: FakeWorkspace[];
}) {
  const workspaces: FakeWorkspace[] = [...(options.existing ?? [])];
  const creates: CreateCall[] = [];
  const archived: string[] = [];
  let counter = 0;
  const host: PaseoCheckoutHost = {
    workspaces: {
      async list() {
        return {
          entries: workspaces.map((ws) => ({ ...ws })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      async create(opts) {
        creates.push({
          metadata: opts.metadata,
          source: { ...opts.source } as Record<string, unknown>,
        });
        counter += 1;
        const source = opts.source as {
          action?: string;
          refName?: string;
          branchName?: string;
          checkoutSource?: { number: number };
        };
        let branch: string;
        if (source.checkoutSource) {
          const base = options.headRef ?? "feat/x";
          branch = base;
          let n = 1;
          while (branchExists(options.repoDir, branch)) {
            branch = `${base}-${n}`;
            n += 1;
          }
          gitIn(options.repoDir, ["branch", branch, options.checkedOutSha ?? options.prHead]);
        } else if (source.action === "checkout" && source.refName) {
          branch = source.refName;
          let n = 1;
          while (branchCheckedOut(options.repoDir, branch)) {
            branch = `${source.refName}-${n}`;
            n += 1;
          }
          if (branch !== source.refName) {
            gitIn(options.repoDir, ["branch", branch, source.refName]);
          }
        } else {
          branch = source.branchName ?? "branch";
          gitIn(options.repoDir, ["branch", branch, "main"]);
        }
        const path = join(options.worktreeRoot, `wt-${counter}`);
        gitIn(options.repoDir, ["worktree", "add", "-q", path, branch]);
        if (options.failAfterHook) {
          gitIn(options.repoDir, ["worktree", "remove", "--force", path]);
          throw new Error("Plugin other-plugin worktree.create.after failed: boom");
        }
        const id = `wks_${counter}`;
        const metadata = options.dropMetadata ? {} : { ...(opts.metadata ?? {}) };
        workspaces.push({ id, workspaceDirectory: path, metadata, branch });
        return {
          id,
          directory: path,
          metadata,
          async archive() {
            archived.push(id);
            const index = workspaces.findIndex((ws) => ws.id === id);
            if (index >= 0) workspaces.splice(index, 1);
            if (existsSync(path)) gitIn(options.repoDir, ["worktree", "remove", "--force", path]);
            return { archivedAt: new Date().toISOString(), error: null };
          },
        };
      },
    },
  };
  return { host, workspaces, creates, archived };
}

function branchExists(repoDir: string, branch: string): boolean {
  try {
    gitIn(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

function branchCheckedOut(repoDir: string, branch: string): boolean {
  return gitIn(repoDir, ["worktree", "list", "--porcelain"])
    .split("\n")
    .includes(`branch refs/heads/${branch}`);
}

function localBranches(repoDir: string): string[] {
  return gitIn(repoDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .split("\n")
    .filter(Boolean)
    .sort();
}

/** Serves fetches of git@github.com:owner/repo.git from a local bare repo through a fake ssh. */
function servePullRefsOverFakeSsh(root: string, repoDir: string, prHead: string): void {
  const bareDir = join(root, "bare.git");
  mkdirSync(bareDir, { recursive: true });
  gitIn(bareDir, ["init", "-q", "--bare", "-b", "main"]);
  gitIn(repoDir, ["push", "-q", bareDir, `${prHead}:refs/pull/7/head`]);
  const sshDir = mkdtempSync(join(root, "fake-ssh-"));
  writeFileSync(join(sshDir, "ssh"), `#!/bin/sh\nexec git upload-pack '${bareDir}'\n`);
  chmodSync(join(sshDir, "ssh"), 0o755);
  vi.stubEnv("PATH", `${sshDir}:${process.env.PATH ?? ""}`);
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    itemKind: "pr" as const,
    repository: "owner/repo",
    prNumber: 7,
    headRefName: "feat/x",
    baseRefName: "main",
    targetDir: null,
    allowClone: false,
    cwdMode: "CWD-WORKTREE" as const,
    worktreeName: null,
    ...overrides,
  };
}

describe("checkoutBackend setting", () => {
  test("defaults to legacy", () => {
    expect(DEFAULT_PR_RADAR_SETTINGS.checkoutBackend).toBe("legacy");
    expect(PrRadarSettingsSchema.parse({}).checkoutBackend).toBe("legacy");
    expect(PrRadarSettingsSchema.parse({ checkoutBackend: "paseo" }).checkoutBackend).toBe("paseo");
    expect(PrRadarSettingsSchema.safeParse({ checkoutBackend: "other" }).success).toBe(false);
  });
});

describe("default (legacy) backend", () => {
  test("does not call Paseo and keeps creating pr-radar/pr-N worktrees", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    // Legacy fetches refs/pull/7/head from the remote; serve it from the repo itself.
    servePullRefsOverFakeSsh(root, repoDir, prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const result = await prepareWorkspaceCwdHandler(request(), settings(), fake.host);
    expect(fake.creates).toHaveLength(0);
    expect(result.cwdTag).toBe("CWD-WORKTREE");
    expect(gitIn(result.cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("pr-radar/pr-7");
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(prHead);
  });
});

describe("paseo backend", () => {
  test("creates a workspace through Paseo with item metadata and checks the head SHA", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const result = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    expect(fake.creates).toHaveLength(1);
    expect(fake.creates[0]?.metadata).toEqual({ [ITEM_METADATA_KEY]: "pr:owner/repo#7" });
    expect(fake.creates[0]?.source).toMatchObject({
      kind: "worktree",
      cwd: repoDir,
      action: "checkout",
      checkoutSource: { kind: "change_request", forge: "github", number: 7 },
    });
    expect(result.worktreeCreated).toBe(true);
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(prHead);
    expect(branchExists(repoDir, "pr-radar/pr-7")).toBe(false);
  });

  test("CWD-BASE stays on the legacy path", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    servePullRefsOverFakeSsh(root, repoDir, prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const result = await prepareWorkspaceCwdHandler(
      request({ cwdMode: "CWD-BASE" }),
      settings("paseo"),
      fake.host,
    );
    expect(fake.creates).toHaveLength(0);
    expect(result.cwdTag).toBe("CWD-BASE");
  });

  test("refuses when gh resolves the checkout to a fork, even with an upstream remote", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    gitIn(repoDir, ["remote", "rename", "origin", "upstream"]);
    gitIn(repoDir, ["remote", "add", "origin", "git@github.com:someone/repo.git"]);
    stubGh(root, "someone/repo", prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    await expect(
      prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host),
    ).rejects.toThrow(/gh resolves .* to someone\/repo/);
    expect(fake.creates).toHaveLength(0);
  });

  test("allows a fork checkout whose gh resolves to the row's repository", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    gitIn(repoDir, ["remote", "rename", "origin", "upstream"]);
    gitIn(repoDir, ["remote", "add", "origin", "git@github.com:someone/repo.git"]);
    stubGh(root, "Owner/Repo", prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const result = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    expect(result.worktreeCreated).toBe(true);
  });

  test("head SHA mismatch after create discards the workspace and its new branch", async () => {
    const root = makeRoot();
    const { repoDir, mainSha, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const fake = fakePaseo({
      repoDir,
      worktreeRoot: join(root, "paseo-wt"),
      prHead,
      checkedOutSha: mainSha,
    });
    await expect(
      prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host),
    ).rejects.toThrow(/but the PR head is/);
    expect(fake.archived).toEqual(["wks_1"]);
    expect(localBranches(repoDir)).toEqual(["main"]);
    expect(gitIn(repoDir, ["worktree", "list"]).split("\n")).toHaveLength(1);
  });

  test("reuses the workspace recorded in metadata instead of creating a suffixed branch", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const first = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    const second = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    expect(second.cwd).toBe(first.cwd);
    expect(second.worktreeCreated).toBe(false);
    expect(fake.creates).toHaveLength(1);
    expect(localBranches(repoDir)).toEqual(["feat/x", "main"]);
  });

  test("does not reuse a workspace recorded for another item", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const other = join(root, "other");
    mkdirSync(other);
    const fake = fakePaseo({
      repoDir,
      worktreeRoot: join(root, "paseo-wt"),
      prHead,
      existing: [
        {
          id: "wks_other",
          workspaceDirectory: other,
          metadata: { [ITEM_METADATA_KEY]: "issue:owner/repo#7" },
          branch: null,
        },
      ],
    });
    const result = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    expect(result.cwd).not.toBe(other);
    expect(fake.creates).toHaveLength(1);
  });

  test("warns when a reused PR workspace is behind the PR head", async () => {
    const root = makeRoot();
    const { repoDir, mainSha, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const stale = join(root, "stale");
    gitIn(repoDir, ["worktree", "add", "-q", "-b", "feat/x", stale, mainSha]);
    const fake = fakePaseo({
      repoDir,
      worktreeRoot: join(root, "paseo-wt"),
      prHead,
      existing: [
        {
          id: "wks_stale",
          workspaceDirectory: stale,
          metadata: { [ITEM_METADATA_KEY]: "pr:owner/repo#7" },
          branch: "feat/x",
        },
      ],
    });
    const result = await prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host);
    expect(result.cwd).toBe(stale);
    expect(result.warning).toMatch(/not the PR head/);
    expect(gitIn(stale, ["rev-parse", "HEAD"])).toBe(mainSha);
  });

  test("deletes the leftover local branch when worktree.create.after fails", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const fake = fakePaseo({
      repoDir,
      worktreeRoot: join(root, "paseo-wt"),
      prHead,
      failAfterHook: true,
    });
    await expect(
      prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host),
    ).rejects.toThrow(
      /worktree\.create\.after failed: boom Deleted the leftover local branch feat\/x\./,
    );
    expect(localBranches(repoDir)).toEqual(["main"]);
  });

  test("keeps branches when creation fails for another reason", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    gitIn(repoDir, ["branch", "feat/x", prHead]);
    const host: PaseoCheckoutHost = {
      workspaces: {
        async list() {
          return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
        },
        async create() {
          throw new Error("Pull request not found");
        },
      },
    };
    await expect(prepareWorkspaceCwdHandler(request(), settings("paseo"), host)).rejects.toThrow(
      "Pull request not found",
    );
    expect(localBranches(repoDir)).toEqual(["feat/x", "main"]);
  });

  test("fails when the host does not store workspace metadata", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    stubGh(root, "owner/repo", prHead);
    const fake = fakePaseo({
      repoDir,
      worktreeRoot: join(root, "paseo-wt"),
      prHead,
      dropMetadata: true,
    });
    await expect(
      prepareWorkspaceCwdHandler(request(), settings("paseo"), fake.host),
    ).rejects.toThrow(/did not store workspace metadata/);
    expect(fake.archived).toEqual(["wks_1"]);
  });

  test("issue rows branch off pr-radar/owner/repo/issue-N and reuse it by metadata", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const input = request({ itemKind: "issue", prNumber: 8, headRefName: "" });
    const first = await prepareWorkspaceCwdHandler(input, settings("paseo"), fake.host);
    expect(issueBranchName("owner/repo", 8)).toBe("pr-radar/owner/repo/issue-8");
    expect(gitIn(first.cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(
      "pr-radar/owner/repo/issue-8",
    );
    expect(fake.creates[0]?.metadata).toEqual({ [ITEM_METADATA_KEY]: "issue:owner/repo#8" });
    const second = await prepareWorkspaceCwdHandler(input, settings("paseo"), fake.host);
    expect(second.cwd).toBe(first.cwd);
    expect(fake.creates).toHaveLength(1);
  });

  test("issue rows check out an existing issue branch with its commits", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makeRepo(root);
    const branch = issueBranchName("owner/repo", 8);
    gitIn(repoDir, ["branch", branch, prHead]);
    const fake = fakePaseo({ repoDir, worktreeRoot: join(root, "paseo-wt"), prHead });
    const result = await prepareWorkspaceCwdHandler(
      request({ itemKind: "issue", prNumber: 8, headRefName: "" }),
      settings("paseo"),
      fake.host,
    );
    expect(fake.creates[0]?.source).toMatchObject({ action: "checkout", refName: branch });
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(prHead);
  });
});
