import { openaiResponsesEncoderV5 } from "../request/openaiResponsesEncoderV5.js";
import { claudeSearchTool, continuationSchema, openaiSearchTool, SEARCH_LIMIT, WEB_ENCODER, webRulesSchema, type WebRules } from "./webLimits.js";
import { canonicalize } from "../../utils/json.js";
import { anthropicMessagesEncoderV6 } from "../request/anthropicMessagesEncoderV6.js";
import type { RequestEncoder } from "../request/requestEncoder.js";
import { RequestEncodingError, type EncodableRequest } from "../request/requestSpec.js";

function webBody(body: Record<string, unknown>): Buffer {
  const bytes = Buffer.from(canonicalize(body));
  if (bytes.length > 32 * 1024 * 1024) throw new RequestEncodingError("The question is too long. Start a new chat.");
  return bytes;
}

// Only a pause inside this answer carries the company's complete blocks. A later question carries plain history.
function claudeBody(request: EncodableRequest, rules: WebRules | null): Buffer {
  if (request.tools?.length) throw new RequestEncodingError("A web chat cannot use workspace tools.");
  const { webContinuation, ...params } = request.params;
  const next = webContinuation === undefined ? null : continuationSchema.parse(webContinuation);
  const messages = [...request.messages];
  if (next) while (messages.at(-1)?.role === "assistant") messages.pop();
  const body = JSON.parse(anthropicMessagesEncoderV6.encode({ ...request, params, messages }).toString()) as { messages: unknown[] };
  if (next) body.messages.push({ role: "assistant", content: next.blocks });
  return webBody({ ...body, tools: [claudeSearchTool(next?.remaining ?? rules?.searches ?? SEARCH_LIMIT, rules)] });
}

function openaiBody(request: EncodableRequest, rules: WebRules | null): Buffer {
  if (request.tools?.length) throw new RequestEncodingError("A web chat cannot use workspace tools.");
  const body = JSON.parse(openaiResponsesEncoderV5.encode(request).toString()) as Record<string, unknown>;
  return webBody({ ...body, tools: [openaiSearchTool(rules)], include: ["web_search_call.action.sources"],
    store: false, max_tool_calls: rules?.searches ?? SEARCH_LIMIT });
}

/** The rules stand in the signed request beside its other settings, and never go out under their own name. */
const withRules = (encode: (request: EncodableRequest, rules: WebRules) => Buffer): RequestEncoder["encode"] => request => {
  const { webRules, ...params } = request.params;
  return encode({ ...request, params }, webRulesSchema.parse(webRules));
};

export const claudeWebEncoder: RequestEncoder = { id: anthropicMessagesEncoderV6.id, version: WEB_ENCODER.anthropic.usual, encode: request => claudeBody(request, null) };
export const openaiWebEncoder: RequestEncoder = { id: openaiResponsesEncoderV5.id, version: WEB_ENCODER.openai.usual, encode: request => openaiBody(request, null) };
export const claudeWebRulesEncoder: RequestEncoder = { id: anthropicMessagesEncoderV6.id, version: WEB_ENCODER.anthropic.withRules, encode: withRules(claudeBody) };
export const openaiWebRulesEncoder: RequestEncoder = { id: openaiResponsesEncoderV5.id, version: WEB_ENCODER.openai.withRules, encode: withRules(openaiBody) };
