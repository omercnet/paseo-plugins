import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { OmpWorkspaceCwdSchema } from "./hub";
import { OmpStoreSchema } from "./omp-store";

export const OmpModelInstructionSchema = z.object({
  name: z.string(),
  scope: z.enum(["user", "project"]),
  models: z.array(z.string()),
  exclude: z.array(z.string()),
  at: z.string(),
});
export type OmpModelInstruction = z.infer<typeof OmpModelInstructionSchema>;

/** Facts only: never the text of a prompt file. */
export const OmpPromptFilesSchema = z.object({
  /** A SYSTEM.md exists in the agent directory (or the workspace's `.omp/`): it replaces OMP's default instruction template. */
  systemFile: z.boolean(),
  modelInstructions: z.array(OmpModelInstructionSchema),
});
export type OmpPromptFiles = z.infer<typeof OmpPromptFilesSchema>;

export const getOmpPromptFiles = defineRpc({
  name: "paseo-omp.get-prompt-files",
  input: z.object({
    store: OmpStoreSchema.optional(),
    cwd: OmpWorkspaceCwdSchema.optional(),
    includeModelInstructions: z.boolean().optional(),
  }),
  output: OmpPromptFilesSchema,
});
