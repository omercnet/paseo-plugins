import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { OmpPromptFiles } from "../shared/omp-prompt-files";
import { ompAgentDir } from "./paths";

// OMP checks for the file's existence, so an empty file still counts. A `.omp` that is a file
// (ENOTDIR) simply has no prompt files in it.
async function hasFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

async function hasPromptFile(directories: readonly string[], name: string): Promise<boolean> {
  const found = await Promise.all(directories.map((directory) => hasFile(join(directory, name))));
  return found.some(Boolean);
}

/** Where OMP looks: the agent directory, plus the workspace's `.omp/` for a project view. */
export async function readOmpPromptFiles(cwd: string | undefined): Promise<OmpPromptFiles> {
  const directories = [ompAgentDir(), ...(cwd ? [join(cwd, ".omp")] : [])];
  return { systemFile: await hasPromptFile(directories, "SYSTEM.md") };
}
