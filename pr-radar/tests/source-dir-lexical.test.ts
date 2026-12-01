import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

// Records every path the plugin touches, so a test can prove a target was rejected before any
// filesystem call on it (realpath on a Windows UNC path opens an SMB connection).
const touched: string[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const record =
    <A extends unknown[], R>(fn: (target: string, ...rest: A) => R) =>
    (target: string, ...rest: A): R => {
      touched.push(String(target));
      return fn(target, ...rest);
    };
  return {
    ...actual,
    realpath: record(actual.realpath as (target: string) => Promise<string>),
    access: record(actual.access as (target: string, mode?: number) => Promise<void>),
    stat: record(actual.stat as (target: string) => ReturnType<typeof actual.stat>),
  };
});

const { prepareWorkspaceCwdHandler } = await import("../server/workspace-ops");

const sourceDir = realpathSync(mkdtempSync(join(tmpdir(), "pr-radar-lexical-")));
const readSettings = async () => ({ sourceCodeDir: sourceDir, routingScriptPath: "" });

afterEach(() => {
  touched.length = 0;
});

// A UNC share on Windows; elsewhere an absolute path outside the source directory.
const outsideTarget =
  process.platform === "win32" ? "\\\\pr-radar-test-host\\share\\repo" : "/pr-radar-outside/repo";

describe("source directory boundary is checked before the filesystem", () => {
  test("rejects a target outside the source directory without touching it", async () => {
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
    const share = process.platform === "win32" ? "pr-radar-test-host" : "pr-radar-outside";
    expect(touched.filter((target) => target.includes(share))).toEqual([]);
  });
});

process.on("exit", () => rmSync(sourceDir, { recursive: true, force: true }));
