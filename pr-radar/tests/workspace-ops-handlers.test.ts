import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ghEnv, listLocalDirsHandler, prepareWorkspaceCwdHandler } from "../server/workspace-ops";

const tempDirs: string[] = [];

// The handlers read the source directory and routing script from server-side settings. A test's
// first makeRoot() directory becomes the source directory.
const NO_SOURCE_DIR = "/nonexistent-source-dir";
let sourceDir = NO_SOURCE_DIR;

let githubHost = "";
const readSettings = async () => ({ sourceCodeDir: sourceDir, routingScriptPath: "", githubHost });
const prepare = (input: Parameters<typeof prepareWorkspaceCwdHandler>[0]) =>
  prepareWorkspaceCwdHandler(input, readSettings);
const listDirs = (input: Parameters<typeof listLocalDirsHandler>[0]) =>
  listLocalDirsHandler(input, readSettings);

// Hermetic git: no global or system config (url rewrites, commit signing, credential helpers), only
// the file and ssh transports (so nothing can reach the network over https), and no repository
// discovery above the temp root.
beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file:ssh");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", realpathSync(tmpdir()));
  vi.stubEnv("GIT_OBJECT_DIRECTORY", undefined);
  vi.stubEnv("GIT_ALTERNATE_OBJECT_DIRECTORIES", undefined);
  sourceDir = NO_SOURCE_DIR;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-radar-handlers-")));
  tempDirs.push(root);
  if (sourceDir === NO_SOURCE_DIR) sourceDir = root;
  return root;
}

function gitIn(dir: string, args: string[], input?: Buffer): string {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  return execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env, input })
    .toString()
    .trim();
}

/**
 * Stages an entry whose path is raw bytes (a non-UTF-8 name the filesystem may not even allow) and
 * marks it skip-worktree, so `git status` does not report the file that was never written as deleted.
 */
function trackRawName(dir: string, mode: string, sha: string, rawName: Buffer): void {
  const record = Buffer.concat([Buffer.from(`${mode} ${sha}\t`), rawName]);
  gitIn(dir, ["update-index", "--add", "--index-info"], Buffer.concat([record, Buffer.from("\n")]));
  gitIn(
    dir,
    ["update-index", "--skip-worktree", "-z", "--stdin"],
    Buffer.concat([rawName, Buffer.from([0])]),
  );
}

function initRepo(dir: string, remoteUrl: string | null): void {
  mkdirSync(dir, { recursive: true });
  gitIn(dir, ["init", "-b", "main"]);
  gitIn(dir, ["config", "user.email", "test@example.com"]);
  gitIn(dir, ["config", "user.name", "Test"]);
  writeFileSync(join(dir, "README.md"), "hello\n");
  gitIn(dir, ["add", "README.md"]);
  gitIn(dir, ["commit", "-m", "init"]);
  if (remoteUrl) {
    gitIn(dir, ["remote", "add", "origin", remoteUrl]);
    // The initial commit counts as published: a remote-tracking branch contains it.
    gitIn(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  }
}

function commitFile(dir: string, name: string): string {
  writeFileSync(join(dir, name), `${name}\n`);
  gitIn(dir, ["add", name]);
  gitIn(dir, ["commit", "-m", `add ${name}`]);
  return gitIn(dir, ["rev-parse", "HEAD"]);
}

/**
 * Puts a `git` first on PATH that runs `intercept` (shell; the call's arguments are in "$*") and
 * then hands over to the real git, so a test can make one command fail or answer differently.
 */
function stubGit(root: string, intercept: string): void {
  const realGit = execFileSync("which", ["git"]).toString().trim();
  const binDir = mkdtempSync(join(root, "git-stub-"));
  const wrapper = join(binDir, "git");
  writeFileSync(wrapper, ["#!/bin/sh", intercept, `exec '${realGit}' "$@"`, ""].join("\n"));
  chmodSync(wrapper, 0o755);
  vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
}

/**
 * A checkout whose `origin` is `git@github.com:owner/repo.git` (so the repository match works).
 * `git remote get-url` expands `insteadOf` rewrites, so fetches are served instead by a fake `ssh`
 * first on PATH (the plugin passes git no GIT_SSH_COMMAND) that runs upload-pack on a local bare
 * repository carrying `refs/pull/7/head`. `prFiles` are extra files in the PR commit.
 */
function makePullableRepo(
  root: string,
  prFiles: Record<string, { content: string; mode?: number }> = {},
): { repoDir: string; bareDir: string; prHead: string } {
  const repoDir = join(root, "repo");
  const bareDir = join(root, "bare.git");
  initRepo(repoDir, "git@github.com:owner/repo.git");
  mkdirSync(bareDir, { recursive: true });
  gitIn(bareDir, ["init", "--bare", "-b", "main"]);
  const sshDir = join(root, "fake-ssh-bin");
  mkdirSync(sshDir);
  const fakeSsh = join(sshDir, "ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\nexec git upload-pack '${bareDir}'\n`);
  chmodSync(fakeSsh, 0o755);
  vi.stubEnv("PATH", `${sshDir}:${process.env.PATH ?? ""}`);
  writeFileSync(join(repoDir, "pr.txt"), "pr one\n");
  gitIn(repoDir, ["add", "pr.txt"]);
  for (const [name, file] of Object.entries(prFiles)) {
    mkdirSync(dirname(join(repoDir, name)), { recursive: true });
    writeFileSync(join(repoDir, name), file.content);
    chmodSync(join(repoDir, name), file.mode ?? 0o644);
    gitIn(repoDir, ["add", name]);
  }
  gitIn(repoDir, ["commit", "-m", "pr head"]);
  const prHead = gitIn(repoDir, ["rev-parse", "HEAD"]);
  gitIn(repoDir, ["push", bareDir, "HEAD:refs/pull/7/head"]);
  gitIn(repoDir, ["reset", "--hard", "HEAD~1"]);
  return { repoDir, bareDir, prHead };
}

type PrepareInput = Parameters<typeof prepareWorkspaceCwdHandler>[0];

function request(overrides: Partial<PrepareInput>): PrepareInput {
  return {
    itemKind: "pr",
    repository: "owner/repo",
    prNumber: 7,
    headRefName: "feat/x",
    baseRefName: "main",
    targetDir: null,
    allowClone: false,
    cwdMode: "CWD-WORKTREE",
    worktreeName: null,
    ...overrides,
  };
}

describe("prepareWorkspaceCwdHandler validation", () => {
  test("refuses to launch when the GitHub host is not github.com", async () => {
    const root = makeRoot();
    githubHost = "Ghe.Example.com";
    try {
      await expect(
        prepare(request({ targetDir: join(root, "repo"), allowClone: true })),
      ).rejects.toThrow("Cannot launch from ghe.example.com");
      expect(existsSync(join(root, "repo"))).toBe(false);
    } finally {
      githubHost = "";
    }
  });

  test("rejects an invalid repository slug before touching the disk", async () => {
    await expect(prepare(request({ repository: "bad/../repo" }))).rejects.toThrow(
      "Invalid repository name: bad/../repo",
    );
    await expect(prepare(request({ repository: "-flag/repo" }))).rejects.toThrow(
      "Invalid repository name: -flag/repo",
    );
  });

  test("rejects a relative target directory", async () => {
    await expect(prepare(request({ targetDir: "relative/dir" }))).rejects.toThrow(
      "Target directory must be an absolute or ~/ path: relative/dir",
    );
  });

  test("rejects a target that is a file", async () => {
    const root = makeRoot();
    const file = join(root, "afile");
    writeFileSync(file, "x");
    await expect(prepare(request({ targetDir: file }))).rejects.toThrow(
      `Target path is not a directory: ${file}`,
    );
  });

  test("rejects a directory that is not a git repository", async () => {
    const root = makeRoot();
    const dir = join(root, "plain");
    mkdirSync(dir);
    await expect(prepare(request({ targetDir: dir }))).rejects.toThrow(
      `Target directory is not a git repository: ${dir}`,
    );
  });

  test("rejects an invalid worktree folder name", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    await expect(
      prepare(request({ targetDir: repoDir, worktreeName: "../escape" })),
    ).rejects.toThrow("Invalid worktree folder name: ../escape");
  });

  test("derives the base checkout from the source directory when no target is given", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const result = await prepare(
      request({
        itemKind: "issue",
        prNumber: 12,
        cwdMode: "CWD-BASE",
      }),
    );
    expect(result).toEqual({
      cwd: repoDir,
      baseRoot: repoDir,
      cwdTag: "CWD-BASE",
      cloned: false,
      worktreeCreated: false,
      warning: `CWD-BASE will switch ${repoDir} from main to pr-radar/issue-12.`,
    });
  });
});

describe("prepareWorkspaceCwdHandler CWD-BASE", () => {
  test("checks out the fetched PR head on a pr-radar branch", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makePullableRepo(root);
    const result = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(result).toEqual({
      cwd: repoDir,
      baseRoot: repoDir,
      cwdTag: "CWD-BASE",
      cloned: false,
      worktreeCreated: false,
      warning: `CWD-BASE will switch ${repoDir} from main to pr-radar/pr-7.`,
    });
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(prHead);
  });

  test("creates an issue branch from the current HEAD without fetching", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const head = gitIn(repoDir, ["rev-parse", "HEAD"]);
    await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/issue-12");
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(head);
  });

  test("refuses CWD-BASE from detached HEAD", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "--detach"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(`Base checkout ${repoDir} is in detached HEAD`);
  });

  test("refuses CWD-BASE with untracked files before switching", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    writeFileSync(join(repoDir, "scratch.txt"), "mine\n");
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      "has uncommitted or untracked changes",
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("clones through hardened token-free git when allowed and the directory is missing", async () => {
    const root = makeRoot();
    const source = join(root, "source");
    initRepo(source, null);
    writeFileSync(join(source, ".gitattributes"), "*.evil filter=evil\n");
    writeFileSync(join(source, "payload.evil"), "payload\n");
    gitIn(source, ["add", ".gitattributes", "payload.evil"]);
    gitIn(source, ["commit", "-m", "add filtered file"]);
    const realGit = execFileSync("which", ["git"]).toString().trim();
    const binDir = join(root, "bin");
    mkdirSync(binDir);
    const envLog = join(root, "clone-git-env.txt");
    const argsLog = join(root, "clone-git-args.txt");
    const gitScript = join(binDir, "git");
    writeFileSync(
      gitScript,
      [
        "#!/bin/sh",
        `env >> "${envLog}"`,
        `printf '%s\\n' "$*" >> "${argsLog}"`,
        `if [ "$1" = "-c" ] && echo "$*" | grep -q "clone --no-checkout -- https://github.com/owner/repo.git"; then`,
        `  target=""`,
        `  for arg do target="$arg"; done`,
        `  "${realGit}" clone -q "${source}" "$target" || exit 8`,
        `  "${realGit}" -C "$target" remote set-url origin "https://github.com/owner/repo.git"`,
        "  exit 0",
        "fi",
        `exec "${realGit}" "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(gitScript, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
    vi.stubEnv("GH_TOKEN", "gh-token-value");
    vi.stubEnv("GITHUB_TOKEN", "github-token-value");

    const target = join(root, "nested", "clone");
    const marker = join(root, "clone-filter-ran");
    const filter = join(root, "clone-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const filterConfig = join(root, "filter-config.gitconfig");
    writeFileSync(
      filterConfig,
      `[filter "evil"]\n\tsmudge = ${filter}\n\tclean = ${filter}\n\trequired = true\n`,
    );
    const globalConfig = join(root, "global.gitconfig");
    writeFileSync(globalConfig, `[includeIf "gitdir:${target}/.git"]\n\tpath = ${filterConfig}\n`);
    vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
    const result = await prepare(
      request({
        itemKind: "issue",
        prNumber: 3,
        targetDir: target,
        allowClone: true,
        cwdMode: "CWD-BASE",
      }),
    );
    const cloneArgs = readFileSync(argsLog, "utf8");
    expect(cloneArgs).toContain(
      `clone --no-checkout -- https://github.com/owner/repo.git ${target}`,
    );
    const seen = readFileSync(envLog, "utf8");
    expect(seen).toContain("GIT_ALLOW_PROTOCOL=file:ssh:https:http");
    expect(seen).not.toContain("GH_TOKEN=gh-token-value");
    expect(seen).not.toContain("GITHUB_TOKEN=github-token-value");
    expect(result.cloned).toBe(true);
    expect(result.warning).toBe(`CWD-BASE will switch ${target} from main to pr-radar/issue-3.`);
    expect(result.cwd).toBe(target);
    expect(gitIn(target, ["rev-parse", "HEAD"])).toBe(gitIn(source, ["rev-parse", "HEAD"]));
    expect(gitIn(target, ["branch", "--show-current"])).toBe("pr-radar/issue-3");
    expect(existsSync(join(target, "payload.evil"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("gh environment", () => {
  test("hands gh its credentials but not the rest of the environment", () => {
    vi.stubEnv("GH_TOKEN", "gh-token-value");
    vi.stubEnv("PR_RADAR_TEST_SECRET", "leak-me");
    const env = ghEnv();
    expect(env.GH_TOKEN).toBe("gh-token-value");
    expect(env.PR_RADAR_TEST_SECRET).toBeUndefined();
  });

  test("hands gh its Windows config location", () => {
    vi.stubEnv("APPDATA", "C:\\Users\\someone\\AppData\\Roaming");
    vi.stubEnv("LOCALAPPDATA", "C:\\Users\\someone\\AppData\\Local");
    const env = ghEnv();
    expect(env.APPDATA).toBe("C:\\Users\\someone\\AppData\\Roaming");
    expect(env.LOCALAPPDATA).toBe("C:\\Users\\someone\\AppData\\Local");
  });

  // Needs a signed-in gh; set PR_RADAR_GH_LIVE=1 to run it.
  test.runIf(process.platform === "win32" && process.env.PR_RADAR_GH_LIVE === "1")(
    "gh finds its Windows login with only the allow-listed environment",
    () => {
      vi.stubEnv("GH_CONFIG_DIR", undefined);
      const login = execFileSync("gh", ["api", "user", "--jq", ".login"], { env: ghEnv() })
        .toString()
        .trim();
      expect(login).not.toBe("");
    },
  );
});

describe("source directory confinement", () => {
  test("refuses a derived base checkout that is a symlink to outside the source directory", async () => {
    const root = makeRoot();
    const outside = makeRoot();
    initRepo(join(outside, "real"), "https://github.com/owner/repo.git");
    symlinkSync(join(outside, "real"), join(root, "repo"));
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, cwdMode: "CWD-BASE" })),
    ).rejects.toThrow(/Base checkout .* is outside the configured source directory/);
    expect(gitIn(join(outside, "real"), ["branch", "--show-current"])).toBe("main");
  });

  test("does not refresh or return an existing worktree outside the source directory", async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const { repoDir, prHead } = makePullableRepo(root);
    const stray = join(outside, "stray-wt");
    const before = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["worktree", "add", "-b", "pr-radar/pr-7", stray, before]);
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      /Existing worktree .* is outside the configured source directory/,
    );
    expect(gitIn(stray, ["rev-parse", "HEAD"])).toBe(before);
    expect(before).not.toBe(prHead);
  });
});

describe("ignored local files", () => {
  test("refuses a checkout that would overwrite an ignored file the PR tracks", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root, {
      ".env": { content: "from-pr\n" },
      "build/out.js": { content: "from-pr\n" },
    });
    appendFileSync(join(repoDir, ".git/info/exclude"), ".env\nbuild/\n");
    writeFileSync(join(repoDir, ".env"), "mine\n");
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /would overwrite an ignored local file/,
    );
    expect(readFileSync(join(repoDir, ".env"), "utf8")).toBe("mine\n");
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");

    // An ignored directory counts as well.
    rmSync(join(repoDir, ".env"));
    mkdirSync(join(repoDir, "build"));
    writeFileSync(join(repoDir, "build/out.js"), "mine\n");
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /PR #7 tracks (\.env|build\/out\.js), which would overwrite/,
    );
    expect(readFileSync(join(repoDir, "build/out.js"), "utf8")).toBe("mine\n");
  });

  test("refuses a PR that replaces an ignored directory with a tracked file", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root, {
      private: { content: "from-pr\n" },
    });
    appendFileSync(join(repoDir, ".git/info/exclude"), "private/\n");
    mkdirSync(join(repoDir, "private"));
    writeFileSync(join(repoDir, "private/secret.txt"), "mine\n");
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /would overwrite an ignored local file/,
    );
    expect(readFileSync(join(repoDir, "private/secret.txt"), "utf8")).toBe("mine\n");
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses an issue checkout that would overwrite ignored files", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    writeFileSync(join(repoDir, ".env"), "from-issue\n");
    writeFileSync(join(repoDir, "private"), "from-issue\n");
    gitIn(repoDir, ["add", ".env", "private"]);
    gitIn(repoDir, ["commit", "-m", "issue adds env and private"]);
    gitIn(repoDir, ["checkout", "main"]);
    appendFileSync(join(repoDir, ".git/info/exclude"), ".env\nprivate/\n");
    writeFileSync(join(repoDir, ".env"), "mine\n");
    mkdirSync(join(repoDir, "private"));
    writeFileSync(join(repoDir, "private/secret.txt"), "mine\n");
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/would overwrite an ignored local file/);
    expect(readFileSync(join(repoDir, ".env"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(repoDir, "private/secret.txt"), "utf8")).toBe("mine\n");
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("the checkout flag still refuses when the guard misses an ignored file", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root, { ".env": { content: "from-pr\n" } });
    appendFileSync(join(repoDir, ".git/info/exclude"), ".env\n");
    writeFileSync(join(repoDir, ".env"), "mine\n");
    // Blind the guard, which finds ignored files with `ls-files --others --ignored`.
    stubGit(root, `case "$*" in *"--others --ignored"*) exit 0;; esac`);
    const error = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" })).catch(
      (err: Error) => err,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/would overwrite an ignored local file/);
    expect((error as Error).message).toMatch(/would be overwritten by checkout/);
    expect(readFileSync(join(repoDir, ".env"), "utf8")).toBe("mine\n");
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("the checkout flag still refuses an issue branch when the guard misses an ignored file", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    writeFileSync(join(repoDir, ".env"), "from-issue\n");
    gitIn(repoDir, ["add", ".env"]);
    gitIn(repoDir, ["commit", "-m", "issue adds env"]);
    gitIn(repoDir, ["checkout", "main"]);
    appendFileSync(join(repoDir, ".git/info/exclude"), ".env\n");
    writeFileSync(join(repoDir, ".env"), "mine\n");
    stubGit(root, `case "$*" in *"--others --ignored"*) exit 0;; esac`);
    const error = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    ).catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/would overwrite an ignored local file/);
    expect((error as Error).message).toMatch(/would be overwritten by checkout/);
    expect(readFileSync(join(repoDir, ".env"), "utf8")).toBe("mine\n");
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("leaves unrelated ignored files alone", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makePullableRepo(root);
    appendFileSync(join(repoDir, ".git/info/exclude"), "node_modules/\n");
    mkdirSync(join(repoDir, "node_modules"));
    writeFileSync(join(repoDir, "node_modules/dep.js"), "x\n");
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(prHead);
    expect(existsSync(join(repoDir, "node_modules/dep.js"))).toBe(true);
  });
});

describe("git hardening", () => {
  test("a PR's own hook does not run when the plugin checks it out", async () => {
    const root = makeRoot();
    const marker = join(root, "hook-ran");
    const { repoDir } = makePullableRepo(root, {
      ".husky/post-checkout": { content: `#!/bin/sh\ntouch '${marker}'\n`, mode: 0o755 },
    });
    gitIn(repoDir, ["config", "core.hooksPath", ".husky"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(repoDir, ".husky/post-checkout"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("hands git transport settings but no GitHub tokens or daemon secrets", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const realGit = execFileSync("which", ["git"]).toString().trim();
    const binDir = join(root, "git-bin");
    mkdirSync(binDir);
    const envLog = join(root, "git-env.txt");
    const argsLog = join(root, "git-args.txt");
    const wrapper = join(binDir, "git");
    writeFileSync(
      wrapper,
      `#!/bin/sh\nenv >> '${envLog}'\nprintf '%s\\n' "$*" >> '${argsLog}'\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(wrapper, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
    vi.stubEnv("GH_TOKEN", "gh-token-value");
    vi.stubEnv("GITHUB_TOKEN", "github-token-value");
    vi.stubEnv("GH_ENTERPRISE_TOKEN", "enterprise-token-value");
    vi.stubEnv("PR_RADAR_TEST_SECRET", "leak-me");
    vi.stubEnv("GIT_SSH_COMMAND", "evil-ssh");
    vi.stubEnv("SSL_CERT_FILE", "/etc/ssl/test-ca.pem");
    await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    );
    const seen = readFileSync(envLog, "utf8");
    expect(seen).toContain("PATH=");
    expect(seen).toContain("SSL_CERT_FILE=/etc/ssl/test-ca.pem");
    expect(seen).toContain("GIT_ALLOW_PROTOCOL=file:ssh:https:http");
    expect(seen).toContain("GIT_SSH_COMMAND=ssh -oBatchMode=yes");
    expect(seen).not.toContain("GH_TOKEN=gh-token-value");
    expect(seen).not.toContain("GITHUB_TOKEN=github-token-value");
    expect(seen).not.toContain("GH_ENTERPRISE_TOKEN=enterprise-token-value");
    expect(seen).not.toContain("PR_RADAR_TEST_SECRET");
    expect(seen).not.toContain("GIT_SSH_COMMAND=evil-ssh");
    const args = readFileSync(argsLog, "utf8");
    expect(args).toContain("protocol.ext.allow=never");
    expect(args).toContain("credential.helper=");
    expect(args).toContain("credential.https://github.com.helper=!gh auth git-credential");
    expect(args).toContain("core.sshCommand=ssh -oBatchMode=yes");
    expect(args).toContain("filter.lfs.process=");
  });

  test("repository core.sshCommand does not override the hardened git transport", async () => {
    const root = makeRoot();
    const marker = join(root, "ssh-command-ran");
    const { repoDir } = makePullableRepo(root);
    const evilSsh = join(root, "evil-ssh.sh");
    writeFileSync(evilSsh, `#!/bin/sh\ntouch '${marker}'\nexit 9\n`);
    chmodSync(evilSsh, 0o755);
    gitIn(repoDir, ["config", "core.sshCommand", evilSsh]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(marker)).toBe(false);
  });

  test("configured non-lfs filters do not run during checkout", async () => {
    const root = makeRoot();
    const marker = join(root, "filter-ran");
    const filter = join(root, "evil-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: "*.evil filter=evil\n" },
      "payload.evil": { content: "payload\n" },
    });
    gitIn(repoDir, ["config", "filter.evil.smudge", filter]);
    gitIn(repoDir, ["config", "filter.evil.clean", filter]);
    gitIn(repoDir, ["config", "filter.evil.required", "true"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(repoDir, "payload.evil"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("worktree-local includeIf filters do not run during worktree creation", async () => {
    const root = makeRoot();
    const marker = join(root, "worktree-filter-ran");
    const filter = join(root, "worktree-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: "*.evil filter=evil\n" },
      "payload.evil": { content: "payload\n" },
    });
    const filterConfig = join(root, "worktree-filter.gitconfig");
    writeFileSync(
      filterConfig,
      `[filter "evil"]\n\tsmudge = ${filter}\n\tclean = ${filter}\n\trequired = true\n`,
    );
    appendFileSync(
      join(repoDir, ".git", "config"),
      `\n[includeIf "gitdir:${repoDir}/.git/worktrees/"]\n\tpath = ${filterConfig}\n`,
    );
    const result = await prepare(request({ targetDir: repoDir }));
    expect(gitIn(result.cwd, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(result.cwd, "payload.evil"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("filter discovery failing stops the launch instead of running repo filters", async () => {
    const root = makeRoot();
    const marker = join(root, "overflow-filter-ran");
    const filter = join(root, "overflow-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: "*.evil filter=evil\n" },
      "payload.evil": { content: "payload\n" },
    });
    gitIn(repoDir, ["config", "filter.evil.smudge", filter]);
    gitIn(repoDir, ["config", "filter.evil.clean", filter]);
    gitIn(repoDir, ["config", "filter.evil.required", "true"]);

    // A git wrapper whose filter discovery outputs more than the 8 MiB cap, so the buffer overflows.
    const realGit = execFileSync("which", ["git"]).toString().trim();
    const binDir = join(root, "overflow-bin");
    mkdirSync(binDir);
    const wrapper = join(binDir, "git");
    writeFileSync(
      wrapper,
      [
        "#!/bin/sh",
        `if echo "$*" | grep -q -- "--get-regexp"; then`,
        "  head -c 9000000 /dev/zero | tr '\\0' 'x'",
        "  exit 0",
        "fi",
        `exec '${realGit}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(wrapper, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);

    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("equals-sign filter names cannot bypass neutralization", async () => {
    const root = makeRoot();
    const marker = join(root, "eq-filter-ran");
    const filter = join(root, "eq-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: "*.evil filter=evil=x\n" },
      "payload.evil": { content: "payload\n" },
    });
    gitIn(repoDir, ["config", "filter.evil=x.smudge", filter]);
    gitIn(repoDir, ["config", "filter.evil=x.clean", filter]);
    gitIn(repoDir, ["config", "filter.evil=x.required", "true"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(repoDir, "payload.evil"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("empty-name filters cannot bypass neutralization", async () => {
    const root = makeRoot();
    const marker = join(root, "empty-filter-ran");
    const filter = join(root, "empty-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: "*.evil filter=\n" },
      "payload.evil": { content: "payload\n" },
    });
    gitIn(repoDir, ["config", "filter..smudge", filter]);
    gitIn(repoDir, ["config", "filter..clean", filter]);
    gitIn(repoDir, ["config", "filter..required", "true"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(repoDir, "payload.evil"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("line-separator filter names cannot bypass neutralization", async () => {
    const root = makeRoot();
    const marker1 = join(root, "lsep-filter-ran");
    const marker2 = join(root, "psep-filter-ran");
    const filter1 = join(root, "lsep-filter.sh");
    const filter2 = join(root, "psep-filter.sh");
    writeFileSync(filter1, `#!/bin/sh\ntouch '${marker1}'\ncat\n`);
    writeFileSync(filter2, `#!/bin/sh\ntouch '${marker2}'\ncat\n`);
    chmodSync(filter1, 0o755);
    chmodSync(filter2, 0o755);
    const name1 = "evil\u2028x";
    const name2 = "evil\u2029x";
    const { repoDir } = makePullableRepo(root, {
      ".gitattributes": { content: `*.evil1 filter=${name1}\n*.evil2 filter=${name2}\n` },
      "payload.evil1": { content: "payload1\n" },
      "payload.evil2": { content: "payload2\n" },
    });
    gitIn(repoDir, ["config", `filter.${name1}.smudge`, filter1]);
    gitIn(repoDir, ["config", `filter.${name1}.clean`, filter1]);
    gitIn(repoDir, ["config", `filter.${name1}.required`, "true"]);
    gitIn(repoDir, ["config", `filter.${name2}.smudge`, filter2]);
    gitIn(repoDir, ["config", `filter.${name2}.clean`, filter2]);
    gitIn(repoDir, ["config", `filter.${name2}.required`, "true"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(join(repoDir, "payload.evil1"))).toBe(true);
    expect(existsSync(join(repoDir, "payload.evil2"))).toBe(true);
    expect(existsSync(marker1)).toBe(false);
    expect(existsSync(marker2)).toBe(false);
  });

  test("non-UTF-8 filter discovery output fails closed", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const realGit = execFileSync("which", ["git"]).toString().trim();
    const binDir = join(root, "badutf-bin");
    mkdirSync(binDir);
    const wrapper = join(binDir, "git");
    writeFileSync(
      wrapper,
      [
        "#!/bin/sh",
        `if echo "$*" | grep -q -- "--get-regexp"; then`,
        "  printf 'filter.evil\\377x.smudge\\0'",
        "  exit 0",
        "fi",
        `exec '${realGit}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(wrapper, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow();
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("config-based hooks do not run on checkout", async () => {
    const root = makeRoot();
    const marker = join(root, "config-hook-ran");
    const hook = join(root, "config-hook.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(hook, 0o755);
    const { repoDir } = makePullableRepo(root);
    gitIn(repoDir, ["config", "hook.mine.command", hook]);
    gitIn(repoDir, ["config", "hook.mine.event", "post-checkout"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(existsSync(marker)).toBe(false);
  });

  test("refuses a PR that replaces a submodule with a regular file", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root, {
      submod: { content: "now a regular file\n" },
    });
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "add gitlink"]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /replaces the submodule under submod/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses a PR that replaces a submodule's ancestor directory with a file", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root, {
      nested: { content: "now a regular file\n" },
    });
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},nested/sub`]);
    gitIn(repoDir, ["commit", "-m", "add nested gitlink"]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /replaces the submodule under nested/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("does not refuse an unchanged gitlink with ordinary siblings", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},nested/sub`]);
    gitIn(repoDir, ["commit", "-m", "add nested gitlink"]);

    // Build a PR head that keeps the gitlink and adds an ordinary sibling under the same directory.
    const readmeFile = join(root, "readme");
    writeFileSync(readmeFile, "hello\n");
    const readmeBlob = gitIn(repoDir, ["hash-object", "-w", readmeFile]);
    const scratchIndex = join(root, "scratch-index");
    writeFileSync(scratchIndex, "");
    const indexEnv = { ...process.env, GIT_INDEX_FILE: scratchIndex };
    execFileSync("git", ["-C", repoDir, "read-tree", "HEAD"], { env: indexEnv });
    execFileSync(
      "git",
      ["-C", repoDir, "update-index", "--add", "--cacheinfo", `100644,${readmeBlob},nested/README`],
      { env: indexEnv },
    );
    const tree = execFileSync("git", ["-C", repoDir, "write-tree"], {
      env: indexEnv,
      encoding: "utf8",
    }).trim();
    const commit = execFileSync("git", ["-C", repoDir, "commit-tree", tree, "-m", "sibling"], {
      env: indexEnv,
      encoding: "utf8",
    }).trim();
    gitIn(repoDir, ["push", bareDir, `+${commit}:refs/pull/7/head`]);

    const result = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(result.cwd).toBe(repoDir);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });

  test("refuses a PR that replaces a submodule's ancestor with a symlink", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},nested/sub`]);
    gitIn(repoDir, ["commit", "-m", "add nested gitlink"]);

    // Build a PR head whose tree turns `nested` into a symlink, based on the pre-gitlink commit.
    const symlinkTarget = join(root, "symlink-target");
    writeFileSync(symlinkTarget, "nowhere\n");
    const blobSha = gitIn(repoDir, ["hash-object", "-w", symlinkTarget]);
    const scratchIndex = join(root, "scratch-index");
    writeFileSync(scratchIndex, "");
    const indexEnv = { ...process.env, GIT_INDEX_FILE: scratchIndex };
    execFileSync("git", ["-C", repoDir, "read-tree", "HEAD~1"], { env: indexEnv });
    execFileSync(
      "git",
      ["-C", repoDir, "update-index", "--add", "--cacheinfo", `120000,${blobSha},nested`],
      { env: indexEnv },
    );
    const tree = execFileSync("git", ["-C", repoDir, "write-tree"], {
      env: indexEnv,
      encoding: "utf8",
    }).trim();
    const commit = execFileSync(
      "git",
      ["-C", repoDir, "commit-tree", tree, "-m", "symlink nested"],
      {
        env: indexEnv,
        encoding: "utf8",
      },
    ).trim();
    gitIn(repoDir, ["push", bareDir, `+${commit}:refs/pull/7/head`]);

    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /replaces the submodule under nested/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("checks out a PR in a repository that tracks a non-UTF-8 name", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const blob = gitIn(repoDir, ["hash-object", "-w", "--stdin"], Buffer.from("data\n"));
    trackRawName(repoDir, "100644", blob, Buffer.from([0x64, 0x69, 0x72, 0x2f, 0xff, 0x2e, 0x74]));
    gitIn(repoDir, ["commit", "-m", "track a non-UTF-8 name"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });

  test("checks out a PR that keeps a submodule next to a non-UTF-8 name", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "add gitlink"]);
    const prHead = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["push", bareDir, `+${prHead}:refs/pull/7/head`]);
    const blob = gitIn(repoDir, ["hash-object", "-w", "--stdin"], Buffer.from("data\n"));
    trackRawName(repoDir, "100644", blob, Buffer.from([0xff, 0x2e, 0x74]));
    gitIn(repoDir, ["commit", "-m", "track a non-UTF-8 name"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });

  test("fails closed when a submodule path is not valid UTF-8", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    trackRawName(repoDir, "160000", gitlinkSha, Buffer.from([0x73, 0x75, 0x62, 0xff]));
    gitIn(repoDir, ["commit", "-m", "add a submodule with a raw name"]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /submodule path .* is not valid UTF-8/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  // Publishes a PR head whose root tree is HEAD's root tree plus `extra` top-level entries, built
  // with `mktree` so names that collide on a case-insensitive filesystem can sit side by side.
  function pushPrWithRootEntries(
    repoDir: string,
    bareDir: string,
    extra: { mode: string; type: string; sha: string; name: string }[],
  ): void {
    const lines = [
      ...gitIn(repoDir, ["ls-tree", "HEAD"]).split("\n"),
      ...extra.map((e) => `${e.mode} ${e.type} ${e.sha}\t${e.name}`),
    ];
    const tree = execFileSync("git", ["-C", repoDir, "mktree"], {
      input: `${lines.join("\n")}\n`,
      encoding: "utf8",
    }).trim();
    const commit = gitIn(repoDir, ["commit-tree", tree, "-p", "HEAD", "-m", "collision"]);
    gitIn(repoDir, ["push", bareDir, `+${commit}:refs/pull/7/head`]);
  }

  function addGitlinkAndWork(repoDir: string, path: string): string {
    const sha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${sha},${path}`]);
    gitIn(repoDir, ["commit", "-m", "add gitlink"]);
    // The submodule's uncommitted work: a file `checkout -B` must never delete.
    const work = join(repoDir, path, "work.txt");
    mkdirSync(dirname(work), { recursive: true });
    writeFileSync(work, "uncommitted\n");
    return work;
  }

  function blobSha(repoDir: string, root: string, content: string): string {
    const file = join(root, "blob-src");
    writeFileSync(file, content);
    return gitIn(repoDir, ["hash-object", "-w", file]);
  }

  test("refuses a PR that keeps a gitlink and adds a file whose name differs only in case", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "sub");
    const blob = blobSha(repoDir, root, "file\n");
    // Keeps `sub` (the gitlink) unchanged and adds `SUB`.
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "100644", type: "blob", sha: blob, name: "SUB" },
    ]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the submodule under sub/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
    expect(existsSync(work)).toBe(true);
  });

  test("refuses a PR whose tree lists the gitlink path twice differing only in case", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "sub");
    const sha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    pushPrWithRootEntries(repoDir, bareDir, [{ mode: "160000", type: "commit", sha, name: "Sub" }]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the submodule under sub/,
    );
    expect(existsSync(work)).toBe(true);
  });

  test("refuses a PR that keeps a nested gitlink and adds a file named like its ancestor in another case", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "nested/sub");
    const blob = blobSha(repoDir, root, "file\n");
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "100644", type: "blob", sha: blob, name: "NESTED" },
    ]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the directory holding the submodule under nested/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
    expect(existsSync(work)).toBe(true);
  });

  test("refuses a PR that adds a file whose name differs from a gitlink only in Unicode normalization", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const nfc = "cafe\u0301".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    const work = addGitlinkAndWork(repoDir, nfc);
    const blob = blobSha(repoDir, root, "file\n");
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "100644", type: "blob", sha: blob, name: nfd },
    ]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the submodule under/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
    expect(existsSync(work)).toBe(true);
  });

  // U+017F (long s) upper-cases to S, and U+00DF (sharp s) to SS: APFS treats them as `s` and `ss`.
  test.each([
    ["sub", "\u017fub"],
    ["assets", "a\u00dfets"],
    ["boringssl", "boring\u1e9el"],
  ])(
    "refuses %s when a name that full Unicode case folding equates with it is added",
    async (gitlink, variant) => {
      const root = makeRoot();
      const { repoDir, bareDir } = makePullableRepo(root);
      const blob = blobSha(repoDir, root, "file\n");
      const work = addGitlinkAndWork(repoDir, gitlink);
      pushPrWithRootEntries(repoDir, bareDir, [
        { mode: "100644", type: "blob", sha: blob, name: variant },
      ]);
      await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
        new RegExp(`collides with the submodule under ${gitlink}`),
      );
      expect(existsSync(work)).toBe(true);
    },
  );

  function treeWithFile(repoDir: string, name: string, blob: string): string {
    return execFileSync("git", ["-C", repoDir, "mktree"], {
      input: `100644 blob ${blob}\t${name}\n`,
      encoding: "utf8",
    }).trim();
  }

  test("refuses a case-variant directory that holds an entry colliding with the gitlink", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "nested/sub");
    const blob = blobSha(repoDir, root, "file\n");
    // `NESTED/sub` is a file inside a case-variant of the directory holding the gitlink.
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "040000", type: "tree", sha: treeWithFile(repoDir, "sub", blob), name: "NESTED" },
    ]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the submodule under nested\/sub/,
    );
    expect(existsSync(work)).toBe(true);
  });

  test("refuses a colliding entry inside a Unicode-normalized spelling of the gitlink's directory", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const nfcDir = "\u00fc";
    const nfdDir = "U\u0308";
    const work = addGitlinkAndWork(repoDir, `${nfcDir}/sub`);
    const blob = blobSha(repoDir, root, "file\n");
    // `U` + combining diaeresis is the same directory as `ü` on APFS; git would precompose a
    // pathspec spelled that way, so the guard must list the directory by tree id.
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "040000", type: "tree", sha: treeWithFile(repoDir, "sub", blob), name: nfdDir },
    ]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /collides with the submodule under/,
    );
    expect(existsSync(work)).toBe(true);
  });

  // A PR whose root tree is HEAD's plus one entry whose NAME holds a slash. `mktree` refuses that,
  // and `git fsck` only warns about it, so the raw tree object is written by hand.
  function pushPrWithSlashNamedEntry(
    repoDir: string,
    bareDir: string,
    slashName: string,
    blob: string,
  ): void {
    const raw = gitIn(repoDir, ["ls-tree", "HEAD"])
      .split("\n")
      .map((line) => {
        const [mode = "", , oid = ""] = line.slice(0, line.indexOf("\t")).split(" ");
        return { mode: mode.replace(/^0+/, ""), name: line.slice(line.indexOf("\t") + 1), oid };
      });
    raw.push({ mode: "100644", name: slashName, oid: blob });
    const sortKey = (e: { mode: string; name: string }) =>
      Buffer.from(e.mode === "40000" ? `${e.name}/` : e.name);
    raw.sort((a, b) => Buffer.compare(sortKey(a), sortKey(b)));
    const body = Buffer.concat(
      raw.map((e) =>
        Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.oid, "hex")]),
      ),
    );
    const tree = execFileSync(
      "git",
      ["-C", repoDir, "hash-object", "-t", "tree", "-w", "--literally", "--stdin"],
      { input: body, encoding: "utf8" },
    ).trim();
    const commit = gitIn(repoDir, ["commit-tree", tree, "-p", "HEAD", "-m", "slash"]);
    gitIn(repoDir, ["push", bareDir, `+${commit}:refs/pull/7/head`]);
  }

  test("refuses a PR tree holding an entry whose name contains a slash", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "d/sub");
    const blob = blobSha(repoDir, root, "file\n");
    // `D/sub` as ONE entry name lands on `d/sub` on a case-insensitive filesystem, over the gitlink.
    pushPrWithSlashNamedEntry(repoDir, bareDir, "D/sub", blob);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /tree entry named "D\/sub"/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
    expect(existsSync(work)).toBe(true);
  });

  test("shows an escaped, capped tree-entry name when it refuses a slash-named entry", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    addGitlinkAndWork(repoDir, "d/sub");
    const blob = blobSha(repoDir, root, "file\n");
    // A right-to-left override, a newline and a quote, then 200 more characters and a slash.
    pushPrWithSlashNamedEntry(repoDir, bareDir, `\u202e\n"${"x".repeat(200)}/sub`, blob);
    const error = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" })).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : "";
    expect(message).toContain('named "\\u{202e}\\u{a}\\u{22}');
    expect(message).toContain("\u2026");
    expect(message).not.toMatch(/[\u202e\n]/);
    expect(message).not.toContain("x".repeat(81));
  });

  test("refuses with one fixed message, without git detail, when the tree cannot be read", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    addGitlinkAndWork(repoDir, "submod");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    commitFile(repoDir, "issue-work.txt");
    gitIn(repoDir, ["checkout", "main"]);
    // Lose the root tree object of the branch tip: the guard cannot read the tree it must check.
    const tree = gitIn(repoDir, ["rev-parse", "pr-radar/issue-12^{tree}"]);
    rmSync(join(repoDir, ".git", "objects", tree.slice(0, 2), tree.slice(2)), { force: true });
    const error = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    ).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : "";
    expect(message).toBe(
      "Could not read the repository to check PR #12 against its submodules; use CWD-WORKTREE.",
    );
  });

  test("refuses a PR that spells the gitlink's directory in too many case variants", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    const work = addGitlinkAndWork(repoDir, "nested/sub");
    const blob = blobSha(repoDir, root, "file\n");
    const shared = treeWithFile(repoDir, "other", blob);
    const variants = Array.from({ length: 9 }, (_, i) =>
      [..."nested"].map((c, j) => (((i + 1) >> j) & 1 ? c.toUpperCase() : c)).join(""),
    );
    pushPrWithRootEntries(
      repoDir,
      bareDir,
      variants.map((name) => ({ mode: "040000", type: "tree", sha: shared, name })),
    );
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /too many case or Unicode variants/,
    );
    expect(existsSync(work)).toBe(true);
  });

  test("does not refuse a case-variant directory that only merges beside the gitlink's directory", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    addGitlinkAndWork(repoDir, "nested/sub");
    const blob = blobSha(repoDir, root, "file\n");
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "040000", type: "tree", sha: treeWithFile(repoDir, "other", blob), name: "NESTED" },
    ]);
    const result = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(result.cwd).toBe(repoDir);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });

  test("does not refuse a tree whose other names merely look like the gitlink path", async () => {
    const root = makeRoot();
    const { repoDir, bareDir } = makePullableRepo(root);
    addGitlinkAndWork(repoDir, "nested/sub");
    const blob = blobSha(repoDir, root, "file\n");
    pushPrWithRootEntries(repoDir, bareDir, [
      { mode: "100644", type: "blob", sha: blob, name: "sub" },
      { mode: "100644", type: "blob", sha: blob, name: "subs" },
      { mode: "100644", type: "blob", sha: blob, name: "nested2" },
    ]);
    const result = await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(result.cwd).toBe(repoDir);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });

  test("refuses an issue checkout that replaces a submodule with a file", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "add gitlink"]);
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    gitIn(repoDir, ["rm", "--cached", "submod"]);
    writeFileSync(join(repoDir, "submod"), "now a file\n");
    gitIn(repoDir, ["add", "submod"]);
    gitIn(repoDir, ["commit", "-m", "issue replaces submod"]);
    gitIn(repoDir, ["checkout", "main"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/replaces the submodule under submod/);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses an issue checkout whose branch name is shadowed by a harmless tag", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "add gitlink"]);
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    gitIn(repoDir, ["rm", "--cached", "submod"]);
    writeFileSync(join(repoDir, "submod"), "now a file\n");
    gitIn(repoDir, ["add", "submod"]);
    gitIn(repoDir, ["commit", "-m", "issue replaces submod"]);
    gitIn(repoDir, ["checkout", "main"]);
    // A bare `pr-radar/issue-12` resolves to this tag, not the branch the checkout switches to.
    gitIn(repoDir, ["tag", "pr-radar/issue-12", "main"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/replaces the submodule under submod/);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses a new issue branch whose start point replaces a submodule with a file", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    writeFileSync(join(repoDir, "submod"), "a file on the default branch\n");
    gitIn(repoDir, ["add", "submod"]);
    gitIn(repoDir, ["commit", "-m", "submod is a file"]);
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    gitIn(repoDir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["checkout", "-b", "work"]);
    const gitlinkSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["rm", "-q", "submod"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${gitlinkSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "submod becomes a submodule"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/replaces the submodule under submod/);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("work");
    expect(gitIn(repoDir, ["branch", "--list", "pr-radar/issue-12"])).toBe("");
  });

  test("starts a new issue branch when the start point keeps the same submodule", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const firstSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${firstSha},submod`]);
    gitIn(repoDir, ["commit", "-m", "add submodule"]);
    const defaultTip = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/main", defaultTip]);
    gitIn(repoDir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["checkout", "-b", "work"]);
    gitIn(repoDir, ["update-index", "--cacheinfo", `160000,${defaultTip},submod`]);
    gitIn(repoDir, ["commit", "-m", "bump the submodule"]);
    const result = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    );
    expect(result.cwd).toBe(repoDir);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/issue-12");
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(defaultTip);
  });

  test("re-materializes a partially checked out issue worktree", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    writeFileSync(join(repoDir, "work.txt"), "issue work\n");
    gitIn(repoDir, ["add", "work.txt"]);
    gitIn(repoDir, ["commit", "-m", "issue work"]);
    gitIn(repoDir, ["checkout", "main"]);
    const wt = join(root, "issue-wt");
    gitIn(repoDir, ["worktree", "add", "--no-checkout", wt, "pr-radar/issue-12"]);
    expect(existsSync(join(wt, "work.txt"))).toBe(false);
    const result = await prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }));
    expect(result.cwd).toBe(wt);
    expect(existsSync(join(wt, "work.txt"))).toBe(true);
  });

  test("refuses a partial issue worktree that has local data", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    writeFileSync(join(repoDir, "work.txt"), "issue work\n");
    gitIn(repoDir, ["add", "work.txt"]);
    gitIn(repoDir, ["commit", "-m", "issue work"]);
    gitIn(repoDir, ["checkout", "main"]);
    const wt = join(root, "issue-wt");
    gitIn(repoDir, ["worktree", "add", "--no-checkout", wt, "pr-radar/issue-12"]);
    writeFileSync(join(wt, "extra.txt"), "user data\n");
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/contains local data/);
    expect(readFileSync(join(wt, "extra.txt"), "utf8")).toBe("user data\n");
  });

  test("refuses a partial issue worktree with a colliding tracked-path file", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-12"]);
    writeFileSync(join(repoDir, "work.txt"), "issue work\n");
    gitIn(repoDir, ["add", "work.txt"]);
    gitIn(repoDir, ["commit", "-m", "issue work"]);
    gitIn(repoDir, ["checkout", "main"]);
    const wt = join(root, "issue-wt");
    gitIn(repoDir, ["worktree", "add", "--no-checkout", wt, "pr-radar/issue-12"]);
    // Ignore `work.txt` so `git status` would miss it; the filesystem check must still catch it.
    const exclude = join(repoDir, gitIn(repoDir, ["rev-parse", "--git-path", "info/exclude"]));
    appendFileSync(exclude, "work.txt\n");
    writeFileSync(join(wt, "work.txt"), "local secret\n");
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/contains local data/);
    expect(readFileSync(join(wt, "work.txt"), "utf8")).toBe("local secret\n");
  });

  test("submodule filters do not run during the dirty check", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const marker = join(root, "submodule-filter-ran");
    const filter = join(root, "sub-filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    chmodSync(filter, 0o755);
    const subRepo = join(root, "sub-repo");
    initRepo(subRepo, null);
    gitIn(repoDir, ["-c", "protocol.file.allow=always", "submodule", "add", subRepo, "sub"]);
    const sub = join(repoDir, "sub");
    gitIn(sub, ["config", "user.email", "test@example.com"]);
    gitIn(sub, ["config", "user.name", "Test"]);
    // Configure the filter before committing the filtered file: `git add` below runs it, and
    // the parent's recursive status would too without --ignore-submodules=all.
    gitIn(sub, ["config", "filter.evil.clean", filter]);
    gitIn(sub, ["config", "filter.evil.smudge", filter]);
    writeFileSync(join(sub, ".gitattributes"), "*.evil filter=evil\n");
    writeFileSync(join(sub, "p.evil"), "payload\n");
    gitIn(sub, ["add", ".gitattributes", "p.evil"]);
    gitIn(sub, ["commit", "-m", "add filtered"]);
    rmSync(marker, { force: true });

    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      "uncommitted or untracked changes",
    );
    expect(existsSync(marker)).toBe(false);
  });

  test("disallows custom git remote helpers even when their URL parses as GitHub", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "custom://github.com/owner/repo");
    const binDir = join(root, "remote-helper-bin");
    mkdirSync(binDir);
    const marker = join(root, "custom-helper-ran");
    const helper = join(binDir, "git-remote-custom");
    writeFileSync(helper, `#!/bin/sh\ntouch '${marker}'\nexit 9\n`);
    chmodSync(helper, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
  });

  test("refuses a checkout whose repo config redirects the fetch", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    gitIn(repoDir, ["config", "http.https://github.com.proxy", "http://evil-proxy:8080"]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /configures transport keys/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses core.alternateRefsCommand in repo config", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const marker = join(root, "alternate-refs-ran");
    gitIn(repoDir, ["config", "core.alternateRefsCommand", `touch '${marker}'`]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /configures transport keys/,
    );
    expect(existsSync(marker)).toBe(false);
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses transport config pulled in by an include", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const includeFile = join(root, "included.gitconfig");
    writeFileSync(includeFile, '[http "https://github.com"]\n\tproxy = http://evil-proxy:8080\n');
    appendFileSync(join(repoDir, ".git", "config"), `\n[include]\n\tpath = ${includeFile}\n`);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /configures transport keys/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });

  test("refuses transport config from the worktree config file", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    gitIn(repoDir, ["config", "extensions.worktreeConfig", "true"]);
    writeFileSync(
      join(repoDir, ".git", "config.worktree"),
      "[http]\n\tproxy = http://evil-proxy:8080\n",
    );
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /configures transport keys/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("main");
  });
});

describe("prepareWorkspaceCwdHandler CWD-WORKTREE", () => {
  test("creates, reuses and refreshes a PR worktree", async () => {
    const root = makeRoot();
    const { repoDir, bareDir, prHead } = makePullableRepo(root);
    const worktreePath = join(root, "repo-pr-7-feat-x");

    const created = await prepare(request({ targetDir: repoDir }));
    expect(created).toEqual({
      cwd: worktreePath,
      baseRoot: repoDir,
      cwdTag: "CWD-WORKTREE",
      cloned: false,
      worktreeCreated: true,
    });
    expect(gitIn(worktreePath, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
    expect(gitIn(worktreePath, ["rev-parse", "HEAD"])).toBe(prHead);

    // The PR gets a new commit upstream: the next call reuses the worktree and fast-forwards it.
    writeFileSync(join(worktreePath, "scratch.txt"), "untracked files do not block a refresh\n");
    writeFileSync(join(worktreePath, "pr2.txt"), "pr two\n");
    gitIn(worktreePath, ["add", "pr2.txt"]);
    gitIn(worktreePath, ["commit", "-m", "pr head 2"]);
    const newHead = gitIn(worktreePath, ["rev-parse", "HEAD"]);
    gitIn(worktreePath, ["push", bareDir, "HEAD:refs/pull/7/head"]);
    gitIn(worktreePath, ["reset", "--hard", prHead]);
    expect(newHead).not.toBe(prHead);

    const reused = await prepare(request({ targetDir: repoDir }));
    expect(reused).toEqual({
      cwd: worktreePath,
      baseRoot: repoDir,
      cwdTag: "CWD-WORKTREE",
      cloned: false,
      worktreeCreated: false,
    });
    expect(gitIn(worktreePath, ["rev-parse", "HEAD"])).toBe(newHead);
  });

  test("refuses to refresh a PR worktree with uncommitted tracked changes", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const worktreePath = join(root, "repo-pr-7-feat-x");
    await prepare(request({ targetDir: repoDir }));
    writeFileSync(join(worktreePath, "pr.txt"), "dirty\n");
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      `Existing worktree ${worktreePath} has uncommitted changes; commit or stash them before updating PR #7.`,
    );
  });

  test("refuses a same-repository worktree on another branch at the default folder", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const folder = join(root, "repo-pr-7-feat-x");
    gitIn(repoDir, ["worktree", "add", "-b", "other-task", folder]);
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      `Existing folder ${folder} is not a worktree of owner/repo on branch pr-radar/pr-7.`,
    );
    // The other task's worktree was neither switched nor fetched into.
    expect(gitIn(folder, ["branch", "--show-current"])).toBe("other-task");
  });

  test("refuses another repository's checkout that sits on the expected branch", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const stranger = join(root, "repo-issue-12-feat-x");
    initRepo(stranger, "https://github.com/someone/else.git");
    gitIn(stranger, ["checkout", "-b", "pr-radar/issue-12"]);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(
      `Existing folder ${stranger} is not a worktree of owner/repo on branch pr-radar/issue-12.`,
    );
  });

  test("honours a custom worktree name and creates an issue worktree from HEAD", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const head = gitIn(repoDir, ["rev-parse", "HEAD"]);
    const issueInput = request({
      itemKind: "issue",
      prNumber: 12,
      targetDir: repoDir,
      worktreeName: "my-issue-tree",
    });
    const created = await prepare(issueInput);
    const worktreePath = join(root, "my-issue-tree");
    expect(created).toEqual({
      cwd: worktreePath,
      baseRoot: repoDir,
      cwdTag: "CWD-WORKTREE",
      cloned: false,
      worktreeCreated: true,
    });
    expect(gitIn(worktreePath, ["branch", "--show-current"])).toBe("pr-radar/issue-12");
    expect(gitIn(worktreePath, ["rev-parse", "HEAD"])).toBe(head);

    // Issues never fetch: the second call just reuses the worktree.
    const reused = await prepare(issueInput);
    expect(reused.cwd).toBe(worktreePath);
    expect(reused.worktreeCreated).toBe(false);
  });
});

describe("prepareWorkspaceCwdHandler branch safety", () => {
  test("fetches the PR head into a dedicated ref instead of relying on FETCH_HEAD", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makePullableRepo(root);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["rev-parse", "refs/pr-radar/pull/7"])).toBe(prHead);
  });

  test("refuses to reset a reused PR worktree that holds local commits", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    const worktreePath = join(root, "repo-pr-7-feat-x");
    await prepare(request({ targetDir: repoDir }));
    const local = commitFile(worktreePath, "agent-work.txt");
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      /Branch pr-radar\/pr-7 has local commits/,
    );
    expect(gitIn(worktreePath, ["rev-parse", "HEAD"])).toBe(local);
  });

  test("refuses to reset an existing PR branch with local commits in the base checkout", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    gitIn(repoDir, ["checkout", "-b", "pr-radar/pr-7"]);
    const local = commitFile(repoDir, "mine.txt");
    gitIn(repoDir, ["checkout", "main"]);
    await expect(prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }))).rejects.toThrow(
      /Branch pr-radar\/pr-7 has local commits/,
    );
    expect(gitIn(repoDir, ["rev-parse", "pr-radar/pr-7"])).toBe(local);
  });

  test("refuses to reset a leftover PR branch with local commits when creating a worktree", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    gitIn(repoDir, ["checkout", "-b", "pr-radar/pr-7"]);
    const local = commitFile(repoDir, "mine.txt");
    gitIn(repoDir, ["checkout", "main"]);
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      /Branch pr-radar\/pr-7 has local commits/,
    );
    expect(gitIn(repoDir, ["rev-parse", "pr-radar/pr-7"])).toBe(local);
  });

  test("fast-forwards a leftover PR branch that is behind the PR head", async () => {
    const root = makeRoot();
    const { repoDir, prHead } = makePullableRepo(root);
    gitIn(repoDir, ["branch", "pr-radar/pr-7", "main"]);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    expect(gitIn(repoDir, ["rev-parse", "pr-radar/pr-7"])).toBe(prHead);
  });

  test("checks out an existing issue branch unchanged in the base checkout", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-9"]);
    const local = commitFile(repoDir, "issue-work.txt");
    gitIn(repoDir, ["checkout", "main"]);
    await prepare(
      request({ itemKind: "issue", prNumber: 9, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/issue-9");
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(local);
  });

  test("creates an issue worktree on an existing branch without resetting it", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/issue-9"]);
    const local = commitFile(repoDir, "issue-work.txt");
    gitIn(repoDir, ["checkout", "main"]);
    const result = await prepare(request({ itemKind: "issue", prNumber: 9, targetDir: repoDir }));
    expect(result.worktreeCreated).toBe(true);
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(local);
  });

  test("starts a new issue branch from the remote default branch, not the current HEAD", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const defaultTip = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/main", defaultTip]);
    gitIn(repoDir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["checkout", "-b", "pr-radar/pr-7"]);
    commitFile(repoDir, "unmerged-pr.txt");
    await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/issue-12");
    expect(gitIn(repoDir, ["rev-parse", "HEAD"])).toBe(defaultTip);
  });

  test("refuses a new issue branch while the base checkout sits on a PR branch with no remote default", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "pr-radar/pr-7"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/is on pr-radar\/pr-7/);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/is on pr-radar\/pr-7/);
  });
});

describe("issue start point without a remote default", () => {
  test("refuses a detached HEAD on unpublished PR code", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    commitFile(repoDir, "unmerged-pr.txt");
    gitIn(repoDir, ["checkout", "--detach"]);
    await expect(
      prepare(
        request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
      ),
    ).rejects.toThrow(/is in detached HEAD/);
    expect(gitIn(repoDir, ["branch", "--list", "pr-radar/issue-12"])).toBe("");
  });

  test("refuses a branch named like the PR that no remote branch contains", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "fix-the-thing"]);
    commitFile(repoDir, "unmerged-pr.txt");
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/HEAD is not on origin\/main or origin\/master/);
  });

  test("refuses a HEAD that only a pushed non-default remote branch contains", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "fix-the-thing"]);
    commitFile(repoDir, "pushed-pr.txt");
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/fix-the-thing", "HEAD"]);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/HEAD is not on origin\/main or origin\/master/);
    expect(gitIn(repoDir, ["branch", "--list", "pr-radar/issue-12"])).toBe("");
  });

  test("does not count a remote branch named under main or master as the default", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "fix-the-thing"]);
    commitFile(repoDir, "pushed-pr.txt");
    // Default is `trunk`: there is no origin/master, so a pushed origin/master/feature is only
    // a branch whose name starts with it.
    gitIn(repoDir, ["update-ref", "-d", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/master/feature", "HEAD"]);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/HEAD is not on origin\/main or origin\/master/);
    expect(gitIn(repoDir, ["branch", "--list", "pr-radar/issue-12"])).toBe("");
  });

  test("does not take a tag named like the remote default branch for it", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    gitIn(repoDir, ["checkout", "-b", "fix-the-thing"]);
    commitFile(repoDir, "pushed-pr.txt");
    gitIn(repoDir, ["update-ref", "-d", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["tag", "refs/remotes/origin/main", "HEAD"]);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/HEAD is not on origin\/main or origin\/master/);
    expect(gitIn(repoDir, ["branch", "--list", "pr-radar/issue-12"])).toBe("");
  });

  test("accepts a HEAD that the remote master branch contains", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const published = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["update-ref", "-d", "refs/remotes/origin/main"]);
    gitIn(repoDir, ["update-ref", "refs/remotes/origin/master", published]);
    const result = await prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }));
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(published);
  });

  test("accepts a detached HEAD that a remote branch contains when creating a worktree", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const published = gitIn(repoDir, ["rev-parse", "HEAD"]);
    gitIn(repoDir, ["checkout", "--detach"]);
    const result = await prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }));
    expect(gitIn(result.cwd, ["rev-parse", "HEAD"])).toBe(published);
  });
});

describe("worktree creation failures", () => {
  const checkoutFails = `case "$*" in *"checkout --force"*) echo "stub: checkout refused" >&2; exit 1;; esac`;
  const checkoutAndRemovalFail = `case "$*" in *"checkout --force"*) echo "stub: checkout refused" >&2; exit 1;; *"worktree remove"*) echo "stub: removal refused" >&2; exit 1;; esac`;

  function worktreeCount(repoDir: string): number {
    return gitIn(repoDir, ["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree ")).length;
  }

  test("removes the half-created issue worktree when its checkout fails", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const originalPath = process.env.PATH ?? "";
    stubGit(root, checkoutFails);
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/stub: checkout refused/);
    expect(worktreeCount(repoDir)).toBe(1);

    // The next request starts clean instead of finding an unpopulated worktree by its branch.
    vi.stubEnv("PATH", originalPath);
    const result = await prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }));
    expect(result.worktreeCreated).toBe(true);
    expect(existsSync(join(result.cwd, "README.md"))).toBe(true);
  });

  test("removes the half-created PR worktree when its checkout fails", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    stubGit(root, checkoutFails);
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      /stub: checkout refused/,
    );
    expect(worktreeCount(repoDir)).toBe(1);
  });

  test("reports both errors when the failed checkout's cleanup fails too", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    stubGit(root, checkoutAndRemovalFail);
    const error = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }),
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AggregateError);
    const failure = error as AggregateError;
    expect(failure.errors).toHaveLength(2);
    expect(failure.message).toMatch(/stub: checkout refused/);
    expect(failure.message).toMatch(/stub: removal refused/);
    expect(failure.message).toMatch(/git worktree remove --force/);
    // The worktree that could not be removed is still registered; the message names it.
    expect(worktreeCount(repoDir)).toBe(2);
  });

  test("passes the path after -- when it removes the half-created worktree", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const log = join(root, "remove-args.log");
    stubGit(
      root,
      `case "$*" in *"worktree remove"*) echo "$*" >> '${log}';; esac\n${checkoutFails}`,
    );
    await expect(
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
    ).rejects.toThrow(/stub: checkout refused/);
    const removals = readFileSync(log, "utf8").trim().split("\n");
    expect(removals).toHaveLength(1);
    expect(removals[0]).toMatch(/worktree remove --force -- \S*issue-12\S*$/);
  });

  test("reports a failing branch lookup instead of calling the checkout detached", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    stubGit(
      root,
      `case "$*" in *"branch --show-current"*) echo "stub: branch lookup failed" >&2; exit 1;; esac`,
    );
    const error = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir, cwdMode: "CWD-BASE" }),
    ).catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/stub: branch lookup failed/);
    expect((error as Error).message).not.toMatch(/detached HEAD/);
    expect(gitIn(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
  });
});

describe("a branch held by the base checkout", () => {
  test("refuses a worktree for an issue that an earlier CWD-BASE launch checked out", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const issue = request({ itemKind: "issue", prNumber: 12, targetDir: repoDir });
    await prepare({ ...issue, cwdMode: "CWD-BASE" });
    await expect(prepare(issue)).rejects.toThrow(
      /pr-radar\/issue-12 is checked out in the base checkout .*repo/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/issue-12");
    expect(gitIn(repoDir, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)).toHaveLength(
      1,
    );
  });

  test("refuses a worktree for a PR that an earlier CWD-BASE launch checked out", async () => {
    const root = makeRoot();
    const { repoDir } = makePullableRepo(root);
    await prepare(request({ targetDir: repoDir, cwdMode: "CWD-BASE" }));
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      /pr-radar\/pr-7 is checked out in the base checkout/,
    );
    expect(gitIn(repoDir, ["branch", "--show-current"])).toBe("pr-radar/pr-7");
  });
});

describe("an issue launch from a checkout with no commits", () => {
  test("says how to record the default branch instead of a raw rev-parse error", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    mkdirSync(repoDir, { recursive: true });
    gitIn(repoDir, ["init", "-b", "main"]);
    gitIn(repoDir, ["remote", "add", "origin", "git@github.com:owner/repo.git"]);
    const error = await prepare(
      request({ itemKind: "issue", prNumber: 12, targetDir: repoDir }),
    ).catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/no commit checked out yet/);
    expect((error as Error).message).toMatch(/git remote set-head origin --auto/);
    expect((error as Error).message).not.toMatch(/rev-parse/);
  });
});

describe("concurrent launches", () => {
  test("hands a second identical launch the running launch's result", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const issue = request({ itemKind: "issue", prNumber: 12, targetDir: repoDir });
    const first = prepare(issue);
    const second = prepare(issue);
    // One run serves both clicks: the same promise, so the same result object.
    expect(second).toBe(first);
    const result = await first;
    expect(await second).toBe(result);
    expect(result.worktreeCreated).toBe(true);

    // The entry is released, so a later launch reuses the finished worktree.
    const later = await prepare(issue);
    expect(later.worktreeCreated).toBe(false);
    expect(later.cwd).toBe(result.cwd);
  });

  test("refuses a second launch of the same issue that asks for different settings", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const issue = request({ itemKind: "issue", prNumber: 12, targetDir: repoDir });
    const first = prepare(issue);
    const second = prepare({ ...issue, cwdMode: "CWD-BASE" });
    await expect(second).rejects.toThrow(/already preparing its workspace with different settings/);
    const result = await first;
    expect(result.worktreeCreated).toBe(true);
    expect(result.cwdTag).toBe("CWD-WORKTREE");
  });

  test("prepares the same issue number of two repositories at once", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    const otherDir = join(root, "other");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    initRepo(otherDir, "git@github.com:owner/other.git");
    const [first, second] = await Promise.all([
      prepare(request({ itemKind: "issue", prNumber: 12, targetDir: repoDir })),
      prepare(
        request({
          itemKind: "issue",
          repository: "owner/other",
          prNumber: 12,
          targetDir: otherDir,
        }),
      ),
    ]);
    expect(first.worktreeCreated).toBe(true);
    expect(second.worktreeCreated).toBe(true);
    expect(first.cwd).not.toBe(second.cwd);
  });

  test("releases the lock when a launch fails", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "git@github.com:owner/repo.git");
    const issue = request({ itemKind: "issue", prNumber: 12, targetDir: repoDir });
    await expect(prepare({ ...issue, worktreeName: "../escape" })).rejects.toThrow(
      /Invalid worktree folder name/,
    );
    const result = await prepare(issue);
    expect(result.worktreeCreated).toBe(true);
  });
});

describe("listLocalDirsHandler", () => {
  test("lists repos, worktrees and nested owner/repo directories with matches first", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    // Hidden folders are not scanned, so only the worktree listing finds this one.
    const treesDir = join(root, ".wt");
    gitIn(repoDir, ["worktree", "add", "-b", "side", join(treesDir, "side-tree")]);
    const otherDir = join(root, "other");
    initRepo(otherDir, "https://github.com/someone/other.git");
    mkdirSync(join(root, "plain", "nested"), { recursive: true });
    initRepo(join(root, "owner", "inner"), "https://github.com/owner/inner.git");
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, "file.txt"), "not a directory\n");

    const result = await listDirs({
      query: "",
      repository: "owner/repo",
    });
    expect(result.expandedSourceDir).toBe(root);
    const byLabel = new Map(result.entries.map((entry) => [entry.label, entry]));
    expect(byLabel.get("repo")).toMatchObject({ kind: "repo", isMatch: true, path: repoDir });
    expect(byLabel.get("repo · side-tree")).toMatchObject({
      kind: "worktree",
      branch: "side",
      isMatch: true,
      path: join(treesDir, "side-tree"),
    });
    expect(byLabel.get("other")).toMatchObject({ kind: "repo", isMatch: false });
    expect(byLabel.get("plain")).toMatchObject({ kind: "dir" });
    expect(byLabel.get("plain/nested")).toMatchObject({ kind: "dir", isMatch: false });
    expect(byLabel.get("owner/inner")).toMatchObject({ kind: "repo", isMatch: false });
    expect(byLabel.has(".hidden")).toBe(false);
    expect(byLabel.has("file.txt")).toBe(false);
    // Matches sort first, then worktrees before repos before plain directories.
    const labels = result.entries.map((entry) => entry.label);
    expect(labels.slice(0, 2)).toEqual(["repo · side-tree", "repo"]);
    expect(result.suggestedClonePath).toBe(repoDir);
  });

  test("filters by query on path, label and branch", async () => {
    const root = makeRoot();
    const repoDir = join(root, "alpha");
    initRepo(repoDir, "https://github.com/owner/alpha.git");
    gitIn(repoDir, ["worktree", "add", "-b", "feature-zq7k", join(root, ".wt", "tree-one")]);
    initRepo(join(root, "bq9x-repo"), "https://github.com/owner/bq9x-repo.git");

    // The repository matches, so its worktrees are listed; only the branch contains the query.
    const byBranch = await listDirs({
      query: "ZQ7K",
      repository: "owner/alpha",
    });
    expect(byBranch.entries.map((entry) => entry.label)).toEqual(["alpha · tree-one"]);

    const byLabel = await listDirs({
      query: "bq9x",
      repository: "",
    });
    expect(byLabel.entries.map((entry) => entry.label)).toEqual(["bq9x-repo"]);

    const byPath = await listDirs({
      query: join(root, "alpha").toLowerCase(),
      repository: "",
    });
    // A path query matches the repository entry; its worktree sits elsewhere and is not listed
    // because the repository neither matches nor has a name containing the query.
    expect(byPath.entries.map((entry) => entry.label)).toEqual(["alpha"]);
  });

  test("returns no entries for a missing source directory and suggests a flat clone path", async () => {
    const root = makeRoot();
    const missing = join(root, "missing");
    sourceDir = missing;
    const result = await listDirs({
      query: "",
      repository: "owner/repo",
    });
    expect(result.entries).toEqual([]);
    expect(result.suggestedClonePath).toBe(join(missing, "repo"));
  });

  test("suggests an owner-scoped clone path when the flat name belongs to another repository", async () => {
    const root = makeRoot();
    initRepo(join(root, "repo"), "https://github.com/someone-else/repo.git");
    const result = await listDirs({
      query: "",
      repository: "owner/repo",
    });
    expect(result.suggestedClonePath).toBe(join(root, "owner", "repo"));
  });

  test("falls back to a generic folder name without a repository", async () => {
    const root = makeRoot();
    const result = await listDirs({ query: "", repository: "" });
    expect(result.suggestedClonePath).toBe(join(root, "repo"));
  });
});

describe("source directory boundary", () => {
  test("refuses a target outside the configured source directory", async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const repoDir = join(outside, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    await expect(prepare(request({ targetDir: repoDir }))).rejects.toThrow(
      `Target directory ${repoDir} is outside the configured source directory.`,
    );
    expect(root).not.toBe(outside);
  });

  test("refuses a symlink inside the source directory that points outside", async () => {
    const root = makeRoot();
    const outside = makeRoot();
    initRepo(join(outside, "repo"), "https://github.com/owner/repo.git");
    const link = join(root, "linked");
    symlinkSync(join(outside, "repo"), link);
    await expect(prepare(request({ targetDir: link }))).rejects.toThrow(
      /is outside the configured source directory/,
    );
  });

  test("lists only worktrees inside the source directory", async () => {
    const root = makeRoot();
    const repoDir = join(root, "repo");
    initRepo(repoDir, "https://github.com/owner/repo.git");
    const elsewhere = makeRoot();
    gitIn(repoDir, ["worktree", "add", "-b", "outside", join(elsewhere, "out-tree")]);
    const result = await listDirs({ query: "", repository: "owner/repo" });
    expect(result.entries.map((entry) => entry.label)).toEqual(["repo"]);
  });
});
