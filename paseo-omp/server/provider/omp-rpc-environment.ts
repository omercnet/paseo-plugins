import { isAbsolute } from "node:path";
import { buildOmpEnvironment } from "../omp-environment";
import { validateNativeSessionId } from "../session-descriptors";
import {
  MAX_MODEL_SELECTOR_BYTES,
  MAX_PATH_LENGTH,
  MAX_SYSTEM_PROMPT_LENGTH,
  OmpThinkingLevelSchema,
  validateBoundedText,
} from "./omp-rpc-values";
import type { OmpOutputRedaction } from "./settings";

export interface OmpStartOptions {
  cwd: string;
  env?: Readonly<Record<string, string>>;
  outputRedaction?: OmpOutputRedaction;
  inheritEnv?: readonly string[];
  /** Server-owned environment source; tests provide isolated roots instead of ambient process.env. */
  environment?: NodeJS.ProcessEnv;
  command?: readonly string[];
  model?: string;
  mode?: "full" | "write" | "ask";
  thinkingOption?: string;
  systemPrompt?: string;
  roleModels?: Readonly<{ smol?: string; slow?: string; plan?: string }>;
  tools?: readonly string[];
  sessionDir?: string;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Resume this exact native OMP session; never use this to start a new conversation. */
  resumeSessionId?: string;
  /** Authorized transcript of `resumeSessionId`; when set, OMP resumes this file directly. */
  resumeSessionFile?: string;
  noSession?: boolean;
  signal?: AbortSignal;
}

export interface OmpSpawnRequest {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached: boolean;
  inheritedRedactionValues: string[];
}

export function buildOmpSpawnRequest(
  options: OmpStartOptions,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): OmpSpawnRequest {
  const environmentSource = options.environment ?? sourceEnv;
  const cwd = validateBoundedText(options.cwd, "working directory", MAX_PATH_LENGTH);
  if (!isAbsolute(cwd)) throw new Error("OMP working directory must be absolute");
  const commandPrefix = options.command ?? [environmentSource.OMP_COMMAND ?? "omp"];
  if (commandPrefix.length === 0) throw new Error("Invalid OMP command");
  const [rawCommand, ...rawPrefixArgs] = commandPrefix;
  const command = validateBoundedText(rawCommand, "command", MAX_PATH_LENGTH);
  const args = rawPrefixArgs.map((argument) =>
    validateBoundedText(argument, "command argument", MAX_PATH_LENGTH),
  );
  if (/[\r\n]/u.test(command)) throw new Error("Invalid OMP command");
  const mode = options.mode ?? "full";
  if (mode !== "full" && mode !== "write" && mode !== "ask") throw new Error("Invalid OMP mode");
  const approvalMode = mode === "full" ? "yolo" : mode === "write" ? "write" : "always-ask";
  if (!args.some((argument) => argument === "--mode" || argument.startsWith("--mode="))) {
    args.push("--mode", "rpc-ui");
  }
  args.push("--approval-mode", approvalMode);
  if (options.tools) {
    if (options.tools.length === 0) args.push("--no-tools");
    else args.push("--tools", options.tools.join(","));
  }
  if (options.model !== undefined) {
    args.push("--model", validateBoundedText(options.model, "model", MAX_MODEL_SELECTOR_BYTES));
  }
  if (options.thinkingOption !== undefined) {
    const thinking = OmpThinkingLevelSchema.safeParse(options.thinkingOption);
    if (!thinking.success) throw new Error("Invalid OMP thinking option");
    args.push("--thinking", thinking.data);
  }
  if (options.roleModels?.smol) {
    args.push(
      "--smol",
      validateBoundedText(options.roleModels.smol, "smol model", MAX_MODEL_SELECTOR_BYTES),
    );
  }
  if (options.roleModels?.slow) {
    args.push(
      "--slow",
      validateBoundedText(options.roleModels.slow, "slow model", MAX_MODEL_SELECTOR_BYTES),
    );
  }
  if (options.roleModels?.plan) {
    args.push(
      "--plan",
      validateBoundedText(options.roleModels.plan, "plan model", MAX_MODEL_SELECTOR_BYTES),
    );
  }
  if (options.sessionDir !== undefined) {
    args.push(
      "--session-dir",
      validateBoundedText(options.sessionDir, "session directory", MAX_PATH_LENGTH),
    );
  }
  if (options.resumeSessionFile !== undefined) {
    // OMP opens an absolute .jsonl directly, skipping its id lookup and global fallback.
    const file = validateBoundedText(options.resumeSessionFile, "session file", MAX_PATH_LENGTH);
    if (!isAbsolute(file) || !file.endsWith(".jsonl")) throw new Error("Invalid OMP session file");
    args.push("--resume", file);
  } else if (options.resumeSessionId !== undefined) {
    args.push("--resume", validateNativeSessionId(options.resumeSessionId));
  }
  if (options.noSession) args.push("--no-session");
  const systemPrompt = options.systemPrompt?.trim();
  if (systemPrompt) {
    args.push(
      "--append-system-prompt",
      validateBoundedText(systemPrompt, "system prompt", MAX_SYSTEM_PROMPT_LENGTH),
    );
  }
  const { env, inheritedRedactionValues } = buildOmpEnvironment(
    options.env,
    options.inheritEnv,
    environmentSource,
  );
  env.OMP_NO_WEBP = "1";
  return {
    command,
    args,
    cwd,
    env,
    inheritedRedactionValues,
    detached: process.platform !== "win32",
  };
}
