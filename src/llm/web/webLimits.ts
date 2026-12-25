import { z } from "zod";

export const WEB_AUDIT = "NATIVE_WEB_SEARCH";
/** The usual number of searches for one answer, and the most that an owner can allow. */
export const SEARCH_LIMIT = 3, MOST_SEARCHES = 10;
const sites = z.array(z.string().min(3).max(253)).min(1).max(100);
/** What a request says about its searches when they are not the usual ones. One list at most. */
export const webRulesSchema = z.strictObject({
  searches: z.number().int().min(1).max(MOST_SEARCHES), only: sites.optional(), never: sites.optional()
}).refine(({ only, never }) => only === undefined || never === undefined);
export type WebRules = z.infer<typeof webRulesSchema>;

export const continuationSchema = z.strictObject({
  counted: z.number().int().min(0).max(MOST_SEARCHES),
  attempt: z.number().int().min(1).max(2),
  remaining: z.number().int().min(1).max(MOST_SEARCHES),
  blocks: z.array(z.record(z.string(), z.unknown())).min(1).max(256)
});
export type Continuation = z.infer<typeof continuationSchema>;

/** The ways to ask with a web search: the usual one, and the one that carries rules. The bytes of both stay as they are, so old records can be built again. */
export const WEB_ENCODER = { anthropic: { usual: 8, withRules: 9 }, openai: { usual: 7, withRules: 8 } } as const;

type Header = { encoderId: string; encoderVersion: number; params: Record<string, unknown> };
/** The rules in a request, `null` for the usual search, or undefined: this request searches nothing. */
export function searchRules({ encoderId, encoderVersion, params }: Header): WebRules | null | undefined {
  const versions = encoderId === "anthropic-messages" ? WEB_ENCODER.anthropic : encoderId === "openai-responses" ? WEB_ENCODER.openai : null;
  if (encoderVersion === versions?.usual) return null;
  return encoderVersion === versions?.withRules ? webRulesSchema.parse(params.webRules) : undefined;
}

export function searchLimit(header: Header): number {
  const rules = searchRules(header);
  if (rules === undefined) return 0;
  return header.encoderId === "anthropic-messages" && header.params.webContinuation !== undefined
    ? continuationSchema.parse(header.params.webContinuation).remaining : rules?.searches ?? SEARCH_LIMIT;
}

/** The search tool as each company takes it. The check of a spending limit compares a request with the same words. */
export function claudeSearchTool(limit: number, rules: WebRules | null = null): Record<string, unknown> {
  return { type: "web_search_20250305", name: "web_search", max_uses: limit,
    ...(rules?.only ? { allowed_domains: rules.only } : rules?.never ? { blocked_domains: rules.never } : {}) };
}
export function openaiSearchTool(rules: WebRules | null = null): Record<string, unknown> {
  return { type: "web_search", ...(rules?.only ? { filters: { allowed_domains: rules.only } } : rules?.never ? { filters: { blocked_domains: rules.never } } : {}) };
}

export function searchFee(count: number): number {
  return count / 100;
}
