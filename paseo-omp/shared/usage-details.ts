import { z } from "zod";

/** Quantities only. Never forward provider metadata or credential identifiers. */
export const OmpUsageAmountSchema = z.object({
  unit: z.enum([
    "percent",
    "tokens",
    "requests",
    "credits",
    "usd",
    "kwh",
    "minutes",
    "bytes",
    "unknown",
  ]),
  used: z.number().optional(),
  limit: z.number().optional(),
  remaining: z.number().optional(),
});
export type OmpUsageAmount = z.infer<typeof OmpUsageAmountSchema>;

// Only OMP-generated meter/history notes are public. Arbitrary provider text can contain secrets.
const SafeNote = z
  .string()
  .max(256)
  .refine(
    (note) =>
      /^Last 14 days \(last seen\): [○·▁▂▃▄▅▆▇█]{14} \(○ zero, · no data\)$/u.test(note) ||
      (/^Metered this month: (?:\$-?\d+\.\d{2}(?: · )?)?(?:-?\d+(?:\.\d+)? kWh)?$/u.test(note) &&
        note !== "Metered this month: "),
  );
export const OmpUsageNotesSchema = z.array(SafeNote).max(4);

export function usageNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap((note) => {
    const parsed = SafeNote.safeParse(note);
    return parsed.success ? [parsed.data] : [];
  });
}

export function usageAmount(value: unknown): OmpUsageAmount | undefined {
  const parsed = OmpUsageAmountSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const amount = parsed.data;
  return amount.used !== undefined || amount.limit !== undefined || amount.remaining !== undefined
    ? amount
    : undefined;
}
