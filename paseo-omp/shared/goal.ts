import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The objective is the user's own text; the client sees only its head. */
export const OMP_GOAL_OBJECTIVE_MAX_LENGTH = 200;

/** Serialized into the relay too. Keep this predicate independent of module state. */
export function isOmpGoalMessage(message: unknown): boolean {
  return message === "/goal pause" || message === "/goal resume" || message === "/goal drop";
}

export const OmpGoalStateSchema = z.object({
  enabled: z.boolean(),
  mode: z.string().max(32),
  goal: z.object({
    // A status OMP adds later must not break the whole session read.
    status: z.string().max(32),
    objective: z.string().transform((text) => text.slice(0, OMP_GOAL_OBJECTIVE_MAX_LENGTH)),
    tokenBudget: z.number().int().positive().optional(),
    tokensUsed: z.number().int().nonnegative(),
    timeUsedSeconds: z.number().nonnegative(),
  }),
});
export type OmpGoalState = z.infer<typeof OmpGoalStateSchema>;

export const controlOmpGoal = defineRpc({
  name: "paseo-omp.control-goal",
  input: z
    .object({
      agentId: z.string().min(1).max(256),
      action: z.enum(["pause", "resume", "drop"]),
    })
    .strict(),
  output: z.object({ goal: OmpGoalStateSchema.nullable() }),
});
