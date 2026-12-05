/**
 * Agent-facing inspection contracts: accessibility snapshot, page logs, JS evaluation and
 * ref-addressed actions. Shared so the MCP adapter, supervisor and runtime agree on bounds.
 */
import { z } from "zod";

/** "0" removes the evaluate tool from an agent's browser adapter; anything else keeps it. */
export const EVALUATE_ENV = "PASEO_SHARED_BROWSER_EVALUATE";

export const SNAPSHOT_DEFAULT_MAX_CHARS = 30_000;
export const SNAPSHOT_MAX_CHARS = 100_000;
export const LOGS_DEFAULT_LIMIT = 100;
export const LOGS_MAX_LIMIT = 500;
export const EVALUATE_MAX_EXPRESSION_CHARS = 20_000;
export const EVALUATE_RESULT_MAX_CHARS = 80_000;
export const EVALUATE_DEFAULT_TIMEOUT_MS = 10_000;
export const EVALUATE_MAX_TIMEOUT_MS = 60_000;
export const FILL_MAX_CHARS = 4_000;

export const elementRefSchema = z.string().regex(/^e[1-9]\d{0,6}$/, "Expected a ref like e12");

export const snapshotInputSchema = z.object({
  ref: elementRefSchema.optional(),
  interactiveOnly: z.boolean().default(false),
  maxChars: z.number().int().min(1_000).max(SNAPSHOT_MAX_CHARS).default(SNAPSHOT_DEFAULT_MAX_CHARS),
});
export type SnapshotInput = z.output<typeof snapshotInputSchema>;

export const LOG_KINDS = ["all", "errors", "console", "network"] as const;
export const logsInputSchema = z.object({
  kind: z.enum(LOG_KINDS).default("all"),
  sinceId: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(LOGS_MAX_LIMIT).default(LOGS_DEFAULT_LIMIT),
  urlContains: z.string().min(1).max(200).optional(),
});
export type LogsInput = z.output<typeof logsInputSchema>;

export const evaluateInputSchema = z.object({
  expression: z.string().min(1).max(EVALUATE_MAX_EXPRESSION_CHARS),
  awaitPromise: z.boolean().default(true),
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(EVALUATE_MAX_TIMEOUT_MS)
    .default(EVALUATE_DEFAULT_TIMEOUT_MS),
});
export type EvaluateInput = z.output<typeof evaluateInputSchema>;

export const clickRefInputSchema = z.object({
  ref: elementRefSchema,
  button: z.enum(["left", "right", "middle"]).default("left"),
  clickCount: z.union([z.literal(1), z.literal(2)]).default(1),
});
export type ClickRefInput = z.output<typeof clickRefInputSchema>;

export const fillRefInputSchema = z.object({
  ref: elementRefSchema,
  text: z.string().max(FILL_MAX_CHARS),
  submit: z.boolean().default(false),
});
export type FillRefInput = z.output<typeof fillRefInputSchema>;
