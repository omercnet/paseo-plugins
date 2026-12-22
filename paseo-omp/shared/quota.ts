import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { OmpStoreSchema } from "./omp-store";
import { OmpUsageAmountSchema, OmpUsageNotesSchema } from "./usage-details";

// omp's usage_history stores recorded_at/resets_at as epoch milliseconds (confirmed against
// live rows: 13-digit values), not seconds. Any "time remaining" math must diff against
// Date.now() directly, never Date.now() / 1000.
export const OmpQuotaSchema = z.object({
  provider: z.string(),
  /** Server-side SHA-256 identity; never the raw OMP credential/account key. */
  accountKey: z.string(),
  limitId: z.string(),
  email: z.string().nullable(),
  accountId: z.string().nullable(),
  /** Copilot login service: public GitHub or a GitHub Enterprise (GHE) host. */
  accountService: z.enum(["github", "ghe"]).nullable(),
  /** GHE hostname; null for public GitHub and every other provider. */
  accountHost: z.string().nullable(),
  /** Raw plan OMP's cached usage report names (Codex `planType`, Copilot `plan`). */
  plan: z.string().nullable().default(null),
  /** Organization name from OMP's cached usage report, when it is not just the plan. */
  organization: z.string().nullable().default(null),
  label: z.string(),
  windowLabel: z.string().nullable(),
  usedFraction: z.number().min(0).nullable(),
  status: z.string().nullable(),
  resetsAt: z.number().int().nullable(),
  recordedAt: z.number().int(),
  amount: OmpUsageAmountSchema.optional(),
  notes: OmpUsageNotesSchema.optional(),
  reportNotes: OmpUsageNotesSchema.optional(),
});
export type OmpQuota = z.infer<typeof OmpQuotaSchema>;

export const listOmpQuotas = defineRpc({
  name: "paseo-omp.list-quotas",
  input: z.object({ store: OmpStoreSchema.optional() }),
  output: z.object({ quotas: z.array(OmpQuotaSchema) }),
});
