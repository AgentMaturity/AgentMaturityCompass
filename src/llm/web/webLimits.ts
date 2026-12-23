import { z } from "zod";

export const WEB_AUDIT = "NATIVE_WEB_SEARCH";
export const SEARCH_LIMIT = 3;
export const continuationSchema = z.strictObject({
  counted: z.number().int().min(0).max(SEARCH_LIMIT),
  attempt: z.number().int().min(1).max(2),
  remaining: z.number().int().min(1).max(SEARCH_LIMIT),
  blocks: z.array(z.record(z.string(), z.unknown())).min(1).max(256)
});
export type Continuation = z.infer<typeof continuationSchema>;

export function searchLimit(header: { encoderId: string; encoderVersion: number; params: Record<string, unknown> }): number {
  if (header.encoderId === "anthropic-messages" && header.encoderVersion === 8)
    return header.params.webContinuation === undefined ? SEARCH_LIMIT : continuationSchema.parse(header.params.webContinuation).remaining;
  if (header.encoderId === "openai-responses" && header.encoderVersion === 7) return SEARCH_LIMIT;
  return 0;
}

export function searchFee(count: number): number {
  return count / 100;
}
