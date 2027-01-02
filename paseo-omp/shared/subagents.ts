import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { OmpGoalStateSchema } from "./goal";
import { OmpLoopStateSchema } from "./loop";

export const OMP_SUBAGENT_STEER_MAX_LENGTH = 16_384;
export const OMP_SUBAGENT_DESCRIPTION_MAX_LENGTH = 512;
export const OMP_BRIEF_PATH_MAX_LENGTH = 4_096;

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

/** Saves OMP's local handoff brief, without a model call or a session change. */
export const saveOmpBrief = defineRpc({
  name: "paseo-omp.save-brief",
  input: z.object({ agentId: AgentIdSchema }),
  /** `savedPath` is `null` when the session has no recorded task to brief yet. */
  output: z.object({ savedPath: z.string().min(1).max(OMP_BRIEF_PATH_MAX_LENGTH).nullable() }),
});

/** Which OMP session capabilities are on, read from the session's `get_state` (OMP 19.8.3+). */
export const getOmpSessionCapabilities = defineRpc({
  name: "paseo-omp.get-session-capabilities",
  input: z.object({ agentId: AgentIdSchema }),
  output: z.object({
    planMode: z.boolean(),
    extendedContext: z.boolean(),
    advisorsEnabled: z.boolean(),
    /** Advisors with a live model; an enabled setting alone does not review anything. */
    advisors: z.number().int().min(0),
    /** Set while one of those advisors is reviewing; OMP before 19.9.2 does not say. */
    advisorReviewing: z.boolean().optional(),
    /** Absent on older OMP; null when loop mode is off. */
    loop: OmpLoopStateSchema.nullable().optional(),
    /** Absent on older OMP; null when the session has no goal. */
    goal: OmpGoalStateSchema.nullable().optional(),
  }),
});
export type OmpSessionCapabilities = z.infer<typeof getOmpSessionCapabilities.output>;

/** Switches OMP's plan mode with `/plan on|off` and reports the mode OMP is in afterwards. */
export const setOmpPlanMode = defineRpc({
  name: "paseo-omp.set-plan-mode",
  input: z.object({ agentId: AgentIdSchema, enabled: z.boolean() }),
  output: z.object({ planMode: z.boolean() }),
});

export const OMP_SUBAGENT_STRIP_KIND = "omp-subagents";
/** One live subagent that no `task` call started, such as OMP's `/tan` agent. Same data as a strip. */
export const OMP_BACKGROUND_SUBAGENT_KIND = "omp-background-subagent";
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

/** The per-agent status the strip's note reads, for surfaces that need the proxy on this agent. */
export const getOmpSubagentControls = defineRpc({
  name: "paseo-omp.get-subagent-controls",
  input: z.object({ agentId: AgentIdSchema }),
  output: z.object({ controls: OmpSubagentControlsSchema }),
});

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
