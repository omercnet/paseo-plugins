/**
 * Agent-facing inspection contracts: accessibility snapshot, page logs, JS evaluation and
 * ref-addressed actions. Shared so the MCP adapter, supervisor and runtime agree on bounds.
 */
import { z } from "zod";

/** "0" removes the evaluate tool from an agent's browser adapter; anything else keeps it. */
export const EVALUATE_ENV = "PASEO_SHARED_BROWSER_EVALUATE";

/** "1" lets the logs tool return request and response bodies; anything else removes that option. */
export const NETWORK_BODIES_ENV = "PASEO_SHARED_BROWSER_NETWORK_BODIES";

/** The byte size above which a body goes to a file instead of the tool result. Set by the user, fixed per adapter. */
export const NETWORK_BODY_INLINE_BYTES_ENV = "PASEO_SHARED_BROWSER_NETWORK_BODY_INLINE_BYTES";
export const DEFAULT_BODY_INLINE_BYTES = 50_000;
export const MAX_BODY_INLINE_BYTES = 1_000_000;

/** "1" gives the agent the HAR start and stop tools; anything else removes them. */
export const HAR_RECORDING_ENV = "PASEO_SHARED_BROWSER_HAR_RECORDING";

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
  requestId: z.string().min(1).max(100).optional(),
  includeBodies: z.boolean().default(false),
  bodyInlineBytes: z
    .number()
    .int()
    .min(0)
    .max(MAX_BODY_INLINE_BYTES)
    .default(DEFAULT_BODY_INLINE_BYTES),
});
export type LogsInput = z.output<typeof logsInputSchema>;

/** Whether a HAR embeds response bodies is the user's network body setting, never the agent's. */
export const harStartInputSchema = z.object({
  content: z.enum(["none", "text"]).default("none"),
});
export type HarStartInput = z.output<typeof harStartInputSchema>;

export const harStopInputSchema = z.object({
  name: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Use letters, digits, '.', '_' or '-'")
    .optional(),
});
export type HarStopInput = z.output<typeof harStopInputSchema>;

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
