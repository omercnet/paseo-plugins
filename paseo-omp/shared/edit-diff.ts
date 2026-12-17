import { z } from "zod";

export const OMP_EDIT_DIFF_KIND = "omp-edit-diff";

export const ompEditDiffSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        op: z.enum(["create", "update", "delete"]).optional(),
        from: z.string().optional(),
        diff: z.string(),
        truncated: z.boolean(),
      }),
    )
    .min(1),
  /** Longest directory every path shares; file paths are relative to it. Empty when none. */
  dir: z.string(),
  omittedFiles: z.number().int().nonnegative(),
});
export type OmpEditDiff = z.infer<typeof ompEditDiffSchema>;

/**
 * Diff characters kept across all files. A UTF-16 unit serializes to at most 3 UTF-8 bytes, so
 * this plus the file cap stays well under the 64 KiB plugin item data limit.
 */
const MAX_DIFF_CHARS = 8_000;
const MAX_FILES = 20;

const editRowSchema = z.object({
  name: z.literal("edit"),
  callId: z.string(),
  status: z.literal("completed"),
  detail: z.object({
    type: z.literal("unknown"),
    output: z.looseObject({
      details: z.looseObject({
        perFileResults: z
          .array(
            z.looseObject({
              path: z.string().min(1),
              diff: z.string().optional(),
              op: z.enum(["create", "update", "delete"]).optional(),
              sourcePath: z.string().optional(),
            }),
          )
          .min(1),
      }),
    }),
  }),
});

/** Cuts `diff` at the last whole line that fits in `budget` characters. */
function clip(diff: string, budget: number): string {
  if (diff.length <= budget) return diff;
  const cut = diff.lastIndexOf("\n", budget);
  return cut > 0 ? diff.slice(0, cut) : "";
}

/** The `/`-terminated directory prefix every path shares, or "" when they share none. */
export function commonDirPrefix(paths: readonly string[]): string {
  const [first = [], ...rest] = paths.map((path) => path.split("/").slice(0, -1));
  let length = first.length;
  for (const parts of rest) {
    let index = 0;
    while (index < length && parts[index] === first[index]) index++;
    length = index;
  }
  return length === 0 ? "" : `${first.slice(0, length).join("/")}/`;
}

/**
 * Replaces a completed multi-file `edit` row with a read-only per-file diff card. Paseo maps a
 * single-file result through `details.path`, but a multi-file result only has `perFileResults`,
 * so the built-in provider leaves it as an unknown row.
 */
export function transformOmpEditDiffItem(item: unknown) {
  const row = editRowSchema.safeParse(item);
  if (!row.success) return undefined;
  const results = row.data.detail.output.details.perFileResults;
  const prefix = commonDirPrefix(
    results.flatMap((file) => (file.sourcePath ? [file.path, file.sourcePath] : [file.path])),
  );
  let budget = MAX_DIFF_CHARS;
  const files = results.slice(0, MAX_FILES).map((file) => {
    const full = file.diff ?? "";
    const diff = clip(full, budget);
    budget -= diff.length;
    return {
      path: file.path.slice(prefix.length),
      ...(file.op ? { op: file.op } : {}),
      ...(file.sourcePath ? { from: file.sourcePath.slice(prefix.length) } : {}),
      diff,
      truncated: diff.length < full.length,
    };
  });
  const dir = prefix === "/" ? prefix : prefix.slice(0, -1);
  const data: OmpEditDiff = { files, dir, omittedFiles: results.length - files.length };
  return {
    items: [
      { type: "plugin" as const, kind: OMP_EDIT_DIFF_KIND, id: row.data.callId, version: 1, data },
    ],
  };
}
