import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const OMP_LOOP_MAX_ITERATIONS = 1_000;
/** A `--while`/`--until` shell command is the user's own text; the client sees only its head. */
export const OMP_LOOP_CONDITION_MAX_LENGTH = 200;

/** Serialized into the relay too. Keep this predicate independent of module state. */
export function isOmpLoopMessage(message: unknown, maximum: number): boolean {
  if (message === "/loop off") return true;
  if (typeof message !== "string") return false;
  const match = /^\/loop ([1-9][0-9]{0,3})$/.exec(message);
  return match !== null && match[0] === message && Number(match[1]) <= maximum;
}

export const OmpLoopStateSchema = z.object({
  state: z.enum(["waiting", "running", "paused"]),
  limit: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("iterations"),
        initial: z.number().int().positive(),
        remaining: z.number().int().nonnegative(),
      }),
      z.object({
        kind: z.literal("duration"),
        durationMs: z.number().positive(),
        deadlineMs: z.number().nonnegative(),
      }),
    ])
    .optional(),
  condition: z
    .object({
      command: z.string().transform((command) => command.slice(0, OMP_LOOP_CONDITION_MAX_LENGTH)),
      until: z.boolean(),
    })
    .optional(),
});
export type OmpLoopState = z.infer<typeof OmpLoopStateSchema>;

export const controlOmpLoop = defineRpc({
  name: "paseo-omp.control-loop",
  input: z.discriminatedUnion("action", [
    z
      .object({
        agentId: z.string().min(1).max(256),
        action: z.literal("start"),
        iterations: z.number().int().min(1).max(OMP_LOOP_MAX_ITERATIONS),
      })
      .strict(),
    z
      .object({
        agentId: z.string().min(1).max(256),
        action: z.literal("stop"),
      })
      .strict(),
  ]),
  output: z.object({ loop: OmpLoopStateSchema.nullable() }),
});
