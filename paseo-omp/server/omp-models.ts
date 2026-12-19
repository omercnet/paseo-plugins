import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { z } from "zod";
import {
  type listOmpModels,
  type OmpModelCandidate,
  OmpModelCandidateSchema,
  OmpModelCostSchema,
  type OmpModelListResult,
} from "../shared/omp-models";
import { modelsEnvironment } from "./omp-models-file";
import { resolveOmpExecutable } from "./omp-settings";
import { type BoundedRun, defaultSpawn, runBounded } from "./provider-diagnostics";
import { OmpPublicError, truncateUtf8 } from "./security";

const REQUEST_ID = "paseo-omp-models";
const MODELS_TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 1_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_BYTES = 256;
const MAX_LIST_ITEMS = 16;

/** The parts of OMP's `get_available_models` answer the picker shows; the rest is ignored. */
const OmpModelSchema = z.object({
  provider: z.string(),
  id: z.string(),
  name: z.string().optional().catch(undefined),
  reasoning: z.boolean().optional().catch(undefined),
  input: z.array(z.string()).optional().catch(undefined),
  contextWindow: z
    .number()
    .int()
    .nonnegative()
    .max(100_000_000)
    .nullable()
    .optional()
    .catch(undefined),
  thinking: z
    .object({ efforts: z.array(z.string()).optional() })
    .optional()
    .catch(undefined),
  pricingStatus: z.enum(["free", "included", "variable", "unknown"]).optional().catch(undefined),
  cost: OmpModelCostSchema.optional().catch(undefined),
});
const ModelsResponseSchema = z.object({
  type: z.literal("response"),
  id: z.literal(REQUEST_ID),
  success: z.literal(true),
  data: z.object({ models: z.array(z.unknown()) }),
});

/** Runs OMP once with `request` on stdin and returns what it printed before exiting. */
export type OmpModelsRun = (cwd: string, request: string) => Promise<BoundedRun>;

async function runOmpModels(cwd: string, request: string): Promise<BoundedRun> {
  const executable = await resolveOmpExecutable();
  if (!executable) throw new OmpPublicError("The omp executable was not found.");
  // OMP answers the queued request, then exits when stdin closes. --no-skills skips the
  // startup work a catalog lookup never needs.
  return runBounded(
    defaultSpawn,
    executable,
    ["--mode", "rpc", "--no-session", "--no-skills"],
    modelsEnvironment(true),
    MODELS_TIMEOUT_MS,
    KILL_GRACE_MS,
    MAX_OUTPUT_BYTES,
    cwd,
    0,
    request,
  );
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function toCandidate(raw: unknown): OmpModelCandidate[] {
  const model = OmpModelSchema.safeParse(raw);
  if (!model.success) return [];
  const text = (value: string, maxBytes = MAX_TEXT_BYTES) => truncateUtf8(value, maxBytes);
  const { provider, id, name, reasoning, input, contextWindow, thinking, pricingStatus, cost } =
    model.data;
  const candidate = OmpModelCandidateSchema.safeParse({
    selector: `${text(provider)}/${text(id)}`,
    provider: text(provider),
    id: text(id),
    ...(name !== undefined ? { name: text(name) } : {}),
    reasoning: reasoning === true,
    input: (input ?? []).slice(0, MAX_LIST_ITEMS).map((value) => text(value)),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    thinkingLevels: (thinking?.efforts ?? [])
      .slice(0, MAX_LIST_ITEMS)
      .map((value) => text(value, 32)),
    ...(pricingStatus !== undefined ? { pricingStatus } : {}),
    ...(cost !== undefined ? { cost } : {}),
  });
  return candidate.success ? [candidate.data] : [];
}

export async function resolveListOmpModels(
  input: RpcInput<typeof listOmpModels>,
  run: OmpModelsRun = runOmpModels,
): Promise<OmpModelListResult> {
  const cwd = input.cwd ?? homedir();
  if (!isAbsolute(cwd) || cwd.includes("\0")) {
    throw new OmpPublicError("The workspace path is invalid.");
  }
  const result = await run(
    cwd,
    `${JSON.stringify({ id: REQUEST_ID, type: "get_available_models" })}\n`,
  );
  for (const line of result.stdout.split("\n")) {
    const response = ModelsResponseSchema.safeParse(parseLine(line));
    if (response.success) return { models: response.data.data.models.flatMap(toCandidate) };
  }
  throw new OmpPublicError("Could not list OMP models.");
}
