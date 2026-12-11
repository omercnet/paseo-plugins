import { defineRpc, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

const MAX_IMAGE_ENCODED_BYTES = 8 * 1024 * 1024;

export const ompImageMimeTypeSchema = z.enum([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
/** SHA-256 of the image bytes, naming the file in the server's image cache. */
export const ompImageRefSchema = z.string().regex(/^[0-9a-f]{64}$/u);

const ompImageSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{16}$/u),
  ref: ompImageRefSchema,
  mimeType: ompImageMimeTypeSchema,
});
export type OmpImage = z.infer<typeof ompImageSchema>;

export const getOmpImage = defineRpc({
  name: "paseo-omp.get-image",
  input: z.strictObject({ ref: ompImageRefSchema, mimeType: ompImageMimeTypeSchema }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("available"), data: z.string().max(MAX_IMAGE_ENCODED_BYTES) }),
    z.object({ status: z.literal("missing") }),
  ]),
});

/**
 * Image bytes never change for a reference, but a missing image can be restored by a transcript
 * replay, so only an available result stays fresh.
 */
export function ompImageStaleTime(result: RpcOutput<typeof getOmpImage> | undefined): number {
  return result?.status === "available" ? Number.POSITIVE_INFINITY : 0;
}

const MISSING_IMAGE_RECHECK_MS = 15_000;
const MISSING_IMAGE_RECHECKS = 8;

/** A mounted missing image is rechecked a bounded number of times so a restored image appears. */
export function ompImageRefetchInterval(
  result: RpcOutput<typeof getOmpImage> | undefined,
  completedFetches: number,
): number | false {
  return result?.status === "missing" && completedFetches <= MISSING_IMAGE_RECHECKS
    ? MISSING_IMAGE_RECHECK_MS
    : false;
}

export interface OmpImageTimelineData {
  label: string;
  images: OmpImage[];
}
