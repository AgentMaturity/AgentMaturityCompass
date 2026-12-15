import { z } from "zod";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

// This is the complete request surface of a gateway:text lease. A provider adding
// a tool or request option must never opt an existing owner into it.
const textBlocks = z.array(z.strictObject({ type: z.literal("text"), text: z.string() })).min(1);
const content = z.union([z.string(), textBlocks]);
const common = { model: z.string(), temperature: z.number().optional(), top_p: z.number().optional(), stream: z.boolean().optional() };
const tokens = z.number().int().positive();
const chat = z.strictObject({
  ...common, max_tokens: tokens.optional(), max_completion_tokens: tokens.optional(),
  messages: z.array(z.strictObject({ role: z.enum(["system", "developer", "user", "assistant"]), content })).min(1)
});
const messages = z.strictObject({
  ...common, max_tokens: tokens, system: content.optional(),
  messages: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), content })).min(1)
});
const parts = z.array(z.strictObject({ text: z.string() })).min(1);
const generate = z.strictObject({
  contents: z.array(z.strictObject({ role: z.enum(["user", "model"]).optional(), parts })).min(1),
  systemInstruction: z.strictObject({ parts }).optional(),
  generationConfig: z.strictObject({ temperature: z.number().optional(), maxOutputTokens: tokens.optional(), topP: z.number().optional() }).optional()
});

export interface TextRequest {
  target: string;
  contentType?: string;
  contentEncoding?: string;
  body?: Buffer;
}

/** Preflight admits the bounded body read only. A final decision always requires the exact body and model. */
export function permitsTextRequest(route: string, model: string, request: TextRequest | undefined, preflight: boolean): boolean {
  if (request?.target !== route || request.contentEncoding !== undefined ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.contentType ?? "")) return false;
  if (preflight) return request.body === undefined;
  if (!request.body?.length || request.body.length > 512 * 1024) return false;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(request.body);
    assertNoDuplicateJsonKeys(text);
    const body: unknown = JSON.parse(text);
    if (route.startsWith("/gemini/")) return generate.safeParse(body).success;
    const parsed = (route.startsWith("/anthropic/") ? messages : chat).safeParse(body);
    return parsed.success && parsed.data.model === model;
  } catch { return false; }
}

/** The gateway supplies the upstream credential separately after policy checks. */
export function textRequestHeaders(path: string): Record<string, string> {
  return { "content-type": "application/json", ...(path.startsWith("/anthropic/") ? { "anthropic-version": "2023-06-01" } : {}) };
}
