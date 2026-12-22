import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type {
  getOmpPromptFiles,
  OmpModelInstruction,
  OmpPromptFiles,
} from "../shared/omp-prompt-files";
import { currentOmpEnvironment, ompAgentDir } from "./paths";

const MODEL_INSTRUCTION_BYTES = 256 * 1024;
const GlobSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
const GlobsSchema = z.union([GlobSchema.transform((value) => [value]), z.array(GlobSchema).min(1)]);
// OMP 19.8.7 validates anchors against its bundled system prompt, even for custom templates.
const FrontmatterSchema = z.strictObject({
  models: GlobsSchema,
  exclude: GlobsSchema.optional().default([]),
  at: z
    .enum([
      "engineering",
      "skills_rules",
      "tools",
      "general",
      "tool_io",
      "specialized_tools",
      "exploration",
      "delegation",
      "before_editing",
      "verify",
      "cleanup",
      "delivery",
      "critical",
      "append",
    ])
    .nullable()
    .optional()
    .transform((value) => value ?? "append"),
});

async function readModelInstructions(
  directory: string,
  scope: OmpModelInstruction["scope"],
): Promise<OmpModelInstruction[]> {
  const folder = join(directory, "model-instructions");
  let entries: string[];
  try {
    entries = await readdir(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  const files: OmpModelInstruction[] = [];
  for (const name of entries.sort()) {
    if (name.startsWith(".") || !name.endsWith(".md")) continue;
    const path = join(folder, name);
    const file = await stat(path).catch(() => null);
    if (!file?.isFile() || file.size > MODEL_INSTRUCTION_BYTES) continue;
    const content = await readFile(path, "utf8").catch(() => null);
    if (content === null) continue;
    const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content);
    if (!header || !content.slice(header[0].length).trim()) continue;
    let fields: unknown;
    try {
      fields = parseYaml(header[1]);
    } catch {
      // OMP skips malformed files. Never send YAML errors, which can contain prompt text.
      continue;
    }
    const metadata = FrontmatterSchema.safeParse(fields);
    if (metadata.success) files.push({ name, scope, ...metadata.data });
  }
  return files;
}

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
export async function readOmpPromptFiles({
  cwd,
  includeModelInstructions = false,
}: RpcInput<typeof getOmpPromptFiles>): Promise<OmpPromptFiles> {
  const agentDir = ompAgentDir();
  const directories = [agentDir, ...(cwd ? [join(cwd, ".omp")] : [])];
  const systemFile = await hasPromptFile(directories, "SYSTEM.md");
  if (!includeModelInstructions) return { systemFile, modelInstructions: [] };
  const environment = currentOmpEnvironment();
  const home = environment.HOME ?? environment.USERPROFILE ?? homedir();
  const projectScoped = cwd && resolve(cwd) !== resolve(home);
  const userFiles = await readModelInstructions(agentDir, "user");
  const projectFiles = projectScoped
    ? await readModelInstructions(join(cwd, ".omp"), "project")
    : [];
  const projectNames = new Set(projectFiles.map((file) => file.name));
  return {
    systemFile,
    modelInstructions: [
      ...userFiles.filter((file) => !projectNames.has(file.name)),
      ...projectFiles,
    ],
  };
}
