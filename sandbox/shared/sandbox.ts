import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const hostStatusSchema = z.enum(["error", "connecting", "online", "offline", "disabled"]);

/** Docker resource caps, fixed when the sandbox is created. An absent field means no limit. */
export const sandboxLimitsSchema = z.object({
  cpus: z.number().positive().max(1024).optional(),
  /** A byte count with a unit, such as `4g`. */
  memory: z
    .string()
    .regex(/^\d+[kmg]$/i, "Memory is a number and a unit, such as 512m or 4g")
    .optional(),
  pids: z.number().int().positive().optional(),
});
export type SandboxLimits = z.infer<typeof sandboxLimitsSchema>;

const MEMORY_UNIT = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 } as const;
/** Docker refuses a memory limit below 6 MiB, and treats 0 as no limit. */
const MEMORY_FLOOR_BYTES = 6 * 1024 ** 2;

/**
 * Limits for a new sandbox: the stored shape, minus values Docker rejects or ignores. The stored
 * shape stays loose so a record saved by an older release still reads.
 */
export const newSandboxLimitsSchema = sandboxLimitsSchema.refine(
  ({ memory }) => {
    if (!memory) return true;
    const unit = MEMORY_UNIT[memory.slice(-1).toLowerCase() as keyof typeof MEMORY_UNIT];
    const bytes = Number.parseInt(memory, 10) * unit;
    return Number.isSafeInteger(bytes) && bytes >= MEMORY_FLOOR_BYTES;
  },
  { message: "Memory must be at least 6m and fit in a byte count", path: ["memory"] },
);

export const sandboxSchema = z.object({
  id: z.string(),
  name: z.string(),
  repoUrl: z.string().nullable(),
  createdAt: z.string(),
  runtime: z.enum(["running", "stopped", "missing"]),
  /** The connected host Paseo shows in its sidebar, once the sandbox registered one. */
  host: z
    .object({
      status: hostStatusSchema,
      serverId: z.string().nullable(),
      /** The daemon's own explanation for a failed connection. */
      error: z.string().nullable(),
    })
    .nullable(),
  /** Running with older credentials than the ones saved now. Restart to apply. */
  stale: z.boolean(),
  /** Plain-words description of the operation in flight. */
  busy: z.string().nullable(),
  /** The last operation's failure, until the next one starts. */
  error: z.string().nullable(),
  limits: sandboxLimitsSchema,
  /** The project's workspace on the sandbox host, once the sandbox opened it. */
  workspaceId: z.string().nullable(),
});
export type Sandbox = z.infer<typeof sandboxSchema>;

const sandboxList = z.object({
  runtime: z.object({ available: z.boolean(), problem: z.string().nullable() }),
  sandboxes: z.array(sandboxSchema),
});
const idInput = z.object({ id: z.string().min(1) });

export const listSandboxes = defineRpc({
  name: "sandbox.list",
  input: z.object({}),
  output: sandboxList,
});

/**
 * Starts provisioning and answers at once; progress and failure arrive through
 * `sandbox.list` as `busy` and `error`. `repoUrl` is an https URL or `owner/repo` on GitHub.
 */
export const createSandbox = defineRpc({
  name: "sandbox.create",
  input: z.object({
    name: z.string().trim().min(1).max(64),
    repoUrl: z.string().trim().min(1).max(512),
    limits: newSandboxLimitsSchema.optional(),
  }),
  output: z.object({ id: z.string() }),
});

export const startSandbox = defineRpc({
  name: "sandbox.start",
  input: idInput,
  output: z.object({}),
});

export const stopSandbox = defineRpc({
  name: "sandbox.stop",
  input: idInput,
  output: z.object({}),
});

/** Deletes the sandbox and everything stored in it. */
export const removeSandbox = defineRpc({
  name: "sandbox.remove",
  input: idInput,
  output: z.object({}),
});

/** What the plugin did for one sandbox, and the tail of its daemon's output. Secrets are masked. */
export const sandboxLogs = defineRpc({
  name: "sandbox.logs",
  input: idInput,
  output: z.object({
    activity: z.array(z.object({ at: z.string(), text: z.string() })),
    output: z.string(),
  }),
});
