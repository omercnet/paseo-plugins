import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { promptFileNotices } from "../client/provider-diagnostics-state";
import { readOmpPromptFiles } from "../server/omp-prompt-files";
import { withOmpStore } from "../server/paths";

const SCRATCH_PREFIX = join(tmpdir(), "omp-prompt-files-test-");

let root: string;
let agentDir: string;
let project: string;

beforeEach(async () => {
  root = await mkdtemp(SCRATCH_PREFIX);
  agentDir = join(root, "agent");
  project = join(root, "project");
  await mkdir(agentDir, { recursive: true });
  await mkdir(join(project, ".omp"), { recursive: true });
});

afterEach(async () => {
  // Only ever removes the scratch directory this test created.
  if (root.startsWith(SCRATCH_PREFIX)) await rm(root, { recursive: true, force: true });
});

function read(cwd: string | undefined) {
  return withOmpStore({ agentDir }, () => readOmpPromptFiles(cwd));
}

describe("readOmpPromptFiles", () => {
  test("finds SYSTEM.md in the agent directory", async () => {
    await writeFile(join(agentDir, "SYSTEM.md"), "you are a pirate");
    await expect(read(undefined)).resolves.toEqual({ systemFile: true });
  });

  test("counts an empty file, as OMP does, but not a directory of the same name", async () => {
    await writeFile(join(agentDir, "SYSTEM.md"), "");
    await expect(read(undefined)).resolves.toEqual({ systemFile: true });
    await rm(join(agentDir, "SYSTEM.md"));
    await mkdir(join(agentDir, "SYSTEM.md"));
    await expect(read(undefined)).resolves.toEqual({ systemFile: false });
  });

  test("reads a workspace's .omp/ only for a workspace view", async () => {
    await writeFile(join(project, ".omp", "SYSTEM.md"), "project prompt");
    expect((await read(undefined)).systemFile).toBe(false);
    expect((await read(project)).systemFile).toBe(true);
  });

  test("treats a .omp that is a file as having no prompt files", async () => {
    const odd = join(root, "odd");
    await mkdir(odd);
    await writeFile(join(odd, ".omp"), "not a directory");
    await expect(read(odd)).resolves.toEqual({ systemFile: false });
  });
});

describe("promptFileNotices", () => {
  test("flags SYSTEM.md, and nothing when it is absent", () => {
    expect(promptFileNotices({ systemFile: true }).map((notice) => notice.file)).toEqual([
      "SYSTEM.md",
    ]);
    expect(promptFileNotices({ systemFile: false })).toEqual([]);
  });
});
