import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";

// Records every path the plugin hands to node:fs/promises and every directory git is pointed at,
// so a test can prove a rejected target was never touched (realpath on a Windows UNC path opens
// an SMB connection; `exists` and git probe whatever path they are given).
const touched: string[] = [];

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(actual)) {
    wrapped[key] =
      typeof value === "function"
        ? (...args: unknown[]) => {
            if (typeof args[0] === "string") touched.push(args[0]);
            return (value as (...a: unknown[]) => unknown)(...args);
          }
        : value;
  }
  return wrapped;
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const recordGitDir = (args: unknown) => {
    if (!Array.isArray(args)) return;
    const at = args.indexOf("-C");
    if (at >= 0 && typeof args[at + 1] === "string") touched.push(args[at + 1]);
  };
  const realAsync = (actual.execFile as unknown as Record<symbol, (...a: unknown[]) => unknown>)[
    promisify.custom
  ];
  const execFile = (...args: unknown[]) => {
    recordGitDir(args[1]);
    return (actual.execFile as (...a: unknown[]) => unknown)(...args);
  };
  Object.assign(execFile, {
    [promisify.custom]: (...args: unknown[]) => {
      recordGitDir(args[1]);
      return realAsync(...args);
    },
  });
  return { ...actual, execFile };
});

const { listLocalDirsHandler, prepareWorkspaceCwdHandler } = await import(
  "../server/workspace-ops"
);

// The source directory sits one level below its own temp root, so a probe of its parent is an
// outside path the test can see.
const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "pr-radar-lexical-")));
const sourceDir = join(tempRoot, "src");
mkdirSync(sourceDir);
const readSettings = async () => ({
  sourceCodeDir: sourceDir,
  routingScriptPath: "",
  githubHost: "",
});

function outsideSourceDir(paths: readonly string[]): string[] {
  return paths.filter((path) => {
    const rel = relative(sourceDir, resolve(path));
    return rel.startsWith("..") || isAbsolute(rel);
  });
}

afterEach(() => {
  touched.length = 0;
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

// A UNC share on Windows; elsewhere an absolute path outside the source directory.
const outsideTarget =
  process.platform === "win32" ? "\\\\unc-placeholder\\share\\repo" : "/pr-radar-outside/repo";

describe("source directory boundary is checked before the filesystem", () => {
  test("rejects a launch target outside the source directory without touching it", async () => {
    await expect(
      prepareWorkspaceCwdHandler(
        {
          itemKind: "pr",
          repository: "owner/repo",
          prNumber: 7,
          headRefName: "feat/x",
          baseRefName: "main",
          targetDir: outsideTarget,
          allowClone: false,
          cwdMode: "CWD-WORKTREE",
          worktreeName: null,
        },
        readSettings,
      ),
    ).rejects.toThrow(/Target directory .* is outside the configured source directory/);
    expect(touched.length).toBeGreaterThan(0);
    expect(outsideSourceDir(touched)).toEqual([]);
  });

  test.each([
    "owner/..",
    "owner/../outside",
    "../outside",
    "owner/..\\..\\outside",
    "owner/.",
    "owner/",
  ])(
    "suggests no clone path from the escaping slug %j and touches nothing outside",
    async (repository) => {
      const result = await listLocalDirsHandler({ query: "", repository }, readSettings);
      expect(result.suggestedClonePath).toBe(join(sourceDir, "repo"));
      expect(touched.length).toBeGreaterThan(0);
      expect(outsideSourceDir(touched)).toEqual([]);
    },
  );
});
