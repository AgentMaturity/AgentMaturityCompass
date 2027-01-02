import { z } from "zod";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

// This is the complete request surface of a gateway:text lease. A provider adding
// a tool or request option must never opt an existing owner into it.
const textBlocks = z.array(z.strictObject({ type: z.literal("text"), text: z.string() })).min(1);
const content = z.union([z.string(), textBlocks]);
const model = z.string();
const tokens = z.number().int().positive();
const chat = z.strictObject({
  model,
  messages: z.array(z.strictObject({ role: z.enum(["system", "developer", "user", "assistant"]), content })).min(1)
});
const messages = z.strictObject({
  model, max_tokens: tokens, system: content.optional(),
  messages: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), content })).min(1)
});
const parts = z.array(z.strictObject({ text: z.string() })).min(1);
const generate = z.strictObject({
  contents: z.array(z.strictObject({ role: z.enum(["user", "model"]).optional(), parts })).min(1),
  systemInstruction: z.strictObject({ parts }).optional()
});

// A new media grant supports bounded, non-streaming requests. No nested
// tools, references to remote assets, second model or custom voice data.
const operationBodies = {
  audio: z.strictObject({
    model, input: z.string().min(1), voice: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    response_format: z.enum(["mp3", "opus", "aac", "flac", "wav", "pcm"]).optional(),
    speed: z.number().positive().optional(), instructions: z.string().optional()
  }),
  embeddings: z.strictObject({
    model, input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    dimensions: z.number().int().positive().optional(), encoding_format: z.enum(["float", "base64"]).optional()
  }),
  images: z.strictObject({
    model, prompt: z.string().min(1), n: z.literal(1).optional(), size: z.string().optional(),
    quality: z.string().optional(), response_format: z.enum(["url", "b64_json"]).optional(),
    output_format: z.enum(["png", "jpeg", "webp"]).optional()
  })
};

export interface TextRequest {
  target: string;
  destinationSha256?: string;
  contentType?: string;
  contentEncoding?: string;
  body?: Buffer;
}

/** Preflight admits the bounded body read only. A final decision always requires the exact body and model. */
export function permitsTextRequest(route: string, model: string, request: TextRequest | undefined, preflight: boolean,
  operation?: keyof typeof operationBodies): boolean {
  if (request?.target !== route || request.contentEncoding !== undefined ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.contentType ?? "")) return false;
  if (preflight) return request.body === undefined;
  if (!request.body?.length || request.body.length > 512 * 1024) return false;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(request.body);
    assertNoDuplicateJsonKeys(text);
    const body: unknown = JSON.parse(text);
    if (operation) {
      const parsed = operationBodies[operation].safeParse(body);
      return parsed.success && parsed.data.model === model;
    }
    if (route.startsWith("/gemini/")) return generate.safeParse(body).success;
    const parsed = (route.startsWith("/anthropic/") ? messages : chat).safeParse(body);
    return parsed.success && parsed.data.model === model;
  } catch { return false; }
}

/** The gateway supplies the upstream credential separately after policy checks. */
export function textRequestHeaders(path: string): Record<string, string> {
  return { "content-type": "application/json", ...(path.startsWith("/anthropic/") ? { "anthropic-version": "2023-06-01" } : {}) };
}
