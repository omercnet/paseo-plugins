import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const topSettings = defineSettings({
  id: "top",
  scope: "host",
  version: 1,
  schema: z.object({
    /** A session is heavy after holding this many cores for `heavySeconds`... */
    heavyCores: z.number().positive().default(1),
    heavySeconds: z.number().int().min(10).max(300).default(30),
    /** ...or with this share of the host's memory. */
    heavyMemoryPercent: z.number().int().min(1).max(100).default(25),
    /** Notify when one of this host's sessions turns heavy. */
    notify: z.boolean().default(true),
    /** Sessions listed by name; 0 lists none and stops reading process tables altogether. */
    sessions: z.number().int().min(0).max(50).default(10),
  }),
});

export type TopSettings = z.infer<typeof topSettings.schema>;
