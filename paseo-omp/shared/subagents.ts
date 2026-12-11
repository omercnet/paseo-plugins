import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const OMP_SUBAGENT_STEER_MAX_LENGTH = 16_384;
export const OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH = 512;

const AgentIdSchema = z.string().min(1).max(256);
const SubagentIdSchema = z.string().min(1).max(256);

/**
 * Off by default: controls need a launch wrap on every OMP agent, and Paseo fails an open when a
 * second plugin wraps the same agent differently.
 */
export const subagentControlSettings = defineSettings({
  id: "subagent-controls",
  scope: "host",
  version: 1,
  schema: z.object({ enabled: z.boolean().default(false) }),
});

export const cancelOmpSubagent = defineRpc({
  name: "paseo-omp.cancel-subagent",
  input: z.object({ agentId: AgentIdSchema, subagentId: SubagentIdSchema }),
  /** `false` when the subagent had already finished; cancelling is idempotent. */
  output: z.object({ cancelled: z.boolean() }),
});

export const steerOmpSubagent = defineRpc({
  name: "paseo-omp.steer-subagent",
  input: z.object({
    agentId: AgentIdSchema,
    subagentId: SubagentIdSchema,
    message: z.string().trim().min(1).max(OMP_SUBAGENT_STEER_MAX_LENGTH),
  }),
  output: z.object({ accepted: z.literal(true) }),
});

export const OMP_SUBAGENT_STRIP_KIND = "omp-subagents";
export const MAX_OMP_SUBAGENT_STRIP_ENTRIES = 64;

/**
 * Whether the plugin can reach the agent's OMP process. `attached`: yes. `off`: the setting is off.
 * `reload`: the agent opened before controls were on, or before the plugin started. `wrapped`:
 * another plugin wraps the agent's launch. `unsupported`: Windows.
 */
export const OmpSubagentControlsSchema = z.enum([
  "attached",
  "off",
  "reload",
  "wrapped",
  "unsupported",
]);
export type OmpSubagentControls = z.infer<typeof OmpSubagentControlsSchema>;

/**
 * The running subagents of one `task` call, rendered below its tool card. `controls` and `handle`
 * default so rows the removed `omp-plugin` provider saved still parse, without controls.
 */
export const ompSubagentStripSchema = z.object({
  controls: OmpSubagentControlsSchema.default("reload"),
  subagents: z
    .array(
      z.object({
        id: z.string().min(1).max(512),
        /** OMP's subagent ID when the plugin can steer or stop it, otherwise `null`. */
        handle: SubagentIdSchema.nullable().default(null),
        agent: z.string().min(1).max(256),
        description: z.string().max(OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH).nullable(),
        /** Epoch milliseconds when the plugin first saw the subagent running. */
        runningSince: z.number().int().nonnegative(),
      }),
    )
    .max(MAX_OMP_SUBAGENT_STRIP_ENTRIES),
});
export type OmpSubagentStrip = z.infer<typeof ompSubagentStripSchema>;
