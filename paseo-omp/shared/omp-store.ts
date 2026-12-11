import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const OMP_PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const WINDOWS_RESERVED_PROFILE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/iu;

export function isOmpProfileName(value: string): boolean {
  return (
    value !== "default" &&
    !value.endsWith(".") &&
    OMP_PROFILE_NAME.test(value) &&
    !WINDOWS_RESERVED_PROFILE.test(value)
  );
}

export const OmpProfileNameSchema = z.string().trim().refine(isOmpProfileName, {
  message: "Invalid named OMP profile",
});
export const OmpStoreSchema = z
  .object({
    profile: OmpProfileNameSchema.optional(),
    agentDir: z
      .string()
      .min(1)
      .max(4096)
      .refine((value) => !value.includes("\0"))
      // Browser validation accepts absolute paths from any supported server OS;
      // withOmpStore additionally applies node:path.isAbsolute on the server.
      .refine(
        (value) => /^(?:\/|[A-Za-z]:[\\/]|\\)/u.test(value),
        "OMP agent directory must be absolute",
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => !(value.profile && value.agentDir),
    "Choose a profile or agent directory, not both",
  );
export type OmpStore = z.infer<typeof OmpStoreSchema>;
export const listOmpStores = defineRpc({
  name: "paseo-omp.list-stores",
  input: z.object({}).strict(),
  output: z.object({ profiles: z.array(OmpProfileNameSchema).max(128) }),
});

/** A Paseo provider that runs OMP: the bundled `omp` or one extending it, and the store it uses. */
export const OmpProviderSchema = z
  .object({ id: z.string().min(1).max(128), store: OmpStoreSchema.optional() })
  .strict();
export type OmpProvider = z.infer<typeof OmpProviderSchema>;
/** A provider entry the plugin left alone, or a legacy reference it could not migrate. */
export const OmpProviderConflictSchema = z
  .object({ id: z.string().min(1).max(128), reason: z.string().min(1).max(512) })
  .strict();
export type OmpProviderConflict = z.infer<typeof OmpProviderConflictSchema>;
export const listOmpProviders = defineRpc({
  name: "paseo-omp.list-providers",
  input: z.object({}).strict(),
  output: z.object({
    providers: z.array(OmpProviderSchema).max(256),
    conflicts: z.array(OmpProviderConflictSchema).max(256),
  }),
});

export function storeLabel(store?: OmpStore): string {
  return store?.profile
    ? `Profile: ${store.profile}`
    : store?.agentDir
      ? "Custom agent directory"
      : "Daemon default store";
}
