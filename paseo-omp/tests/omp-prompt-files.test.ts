import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  return withOmpStore({ agentDir }, () => readOmpPromptFiles({ cwd }));
}

function readInstructions(cwd: string | undefined) {
  return withOmpStore({ agentDir }, () =>
    readOmpPromptFiles({ cwd, includeModelInstructions: true }),
  );
}

async function instruction(directory: string, name: string, text: string) {
  await mkdir(join(directory, "model-instructions"), { recursive: true });
  await writeFile(join(directory, "model-instructions", name), text);
}

describe("readOmpPromptFiles", () => {
  test("finds SYSTEM.md in the agent directory", async () => {
    await writeFile(join(agentDir, "SYSTEM.md"), "you are a pirate");
    await expect(read(undefined)).resolves.toEqual({ systemFile: true, modelInstructions: [] });
  });

  test("counts an empty file, as OMP does, but not a directory of the same name", async () => {
    await writeFile(join(agentDir, "SYSTEM.md"), "");
    await expect(read(undefined)).resolves.toEqual({ systemFile: true, modelInstructions: [] });
    await rm(join(agentDir, "SYSTEM.md"));
    await mkdir(join(agentDir, "SYSTEM.md"));
    await expect(read(undefined)).resolves.toEqual({ systemFile: false, modelInstructions: [] });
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
    await expect(read(odd)).resolves.toEqual({ systemFile: false, modelInstructions: [] });
  });

  test("lists model instructions as metadata only, project files shadowing user files", async () => {
    await instruction(agentDir, "a.md", '---\nmodels: "**/a-*"\nat: general\n---\nSECRET BODY');
    await instruction(agentDir, "shadowed.md", "---\nmodels: [x/*]\nexclude: y\n---\nuser text");
    await instruction(
      join(project, ".omp"),
      "shadowed.md",
      "---\nmodels: p/*\nat: critical\n---\nproject text",
    );
    const files = await readInstructions(project);
    expect(files.modelInstructions).toEqual([
      { name: "a.md", scope: "user", models: ["**/a-*"], exclude: [], at: "general" },
      { name: "shadowed.md", scope: "project", models: ["p/*"], exclude: [], at: "critical" },
    ]);
    expect(JSON.stringify(files)).not.toContain("BODY");
    expect((await readInstructions(undefined)).modelInstructions.map((file) => file.scope)).toEqual(
      ["user", "user"],
    );
  });

  test("skips files OMP would skip and never reads them without the version gate", async () => {
    await instruction(agentDir, "no-models.md", "---\nat: general\n---\nbody");
    await instruction(agentDir, "bad-anchor.md", "---\nmodels: a\nat: nope\n---\nbody");
    await instruction(agentDir, "unknown-key.md", "---\nmodels: a\nextra: 1\n---\nbody");
    await instruction(agentDir, "empty-body.md", "---\nmodels: a\n---\n");
    await instruction(agentDir, "broken.md", "---\nmodels: [\n---\nbody");
    await instruction(agentDir, "ok.md", "---\nmodels: a\n---\nbody");
    await instruction(agentDir, "notes.txt", "---\nmodels: a\n---\nbody");
    expect((await readInstructions(undefined)).modelInstructions).toEqual([
      { name: "ok.md", scope: "user", models: ["a"], exclude: [], at: "append" },
    ]);
    expect((await read(undefined)).modelInstructions).toEqual([]);
  });

  // chmod 000 does not block reads on Windows, or for root.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "skips a model instruction file that cannot be read, keeping the rest",
    async () => {
      await writeFile(join(agentDir, "SYSTEM.md"), "");
      await instruction(agentDir, "locked.md", "---\nmodels: a\n---\nbody");
      await instruction(agentDir, "ok.md", "---\nmodels: b\n---\nbody");
      await chmod(join(agentDir, "model-instructions", "locked.md"), 0o000);
      await expect(readInstructions(undefined)).resolves.toEqual({
        systemFile: true,
        modelInstructions: [
          { name: "ok.md", scope: "user", models: ["b"], exclude: [], at: "append" },
        ],
      });
    },
  );
});

describe("promptFileNotices", () => {
  test("flags SYSTEM.md, and nothing when it is absent", () => {
    const files = { modelInstructions: [] };
    expect(promptFileNotices({ ...files, systemFile: true }).map((notice) => notice.file)).toEqual([
      "SYSTEM.md",
    ]);
    expect(promptFileNotices({ ...files, systemFile: false })).toEqual([]);
  });
});
