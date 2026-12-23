import { openaiResponsesEncoderV5 } from "../request/openaiResponsesEncoderV5.js";
import { continuationSchema, SEARCH_LIMIT } from "./webLimits.js";
import { canonicalize } from "../../utils/json.js";
import { anthropicMessagesEncoderV6 } from "../request/anthropicMessagesEncoderV6.js";
import type { RequestEncoder } from "../request/requestEncoder.js";
import { RequestEncodingError } from "../request/requestSpec.js";

function webBody(body: Record<string, unknown>): Buffer {
  const bytes = Buffer.from(canonicalize(body));
  if (bytes.length > 32 * 1024 * 1024) throw new RequestEncodingError("The question is too long. Start a new chat.");
  return bytes;
}

// Only a pause inside this answer carries the company's complete blocks. A later question carries plain history.
export const claudeWebEncoder: RequestEncoder = {
  id: anthropicMessagesEncoderV6.id, version: 8,
  encode(request) {
    if (request.tools?.length) throw new RequestEncodingError("A web chat cannot use workspace tools.");
    const { webContinuation, ...params } = request.params;
    const next = webContinuation === undefined ? null : continuationSchema.parse(webContinuation);
    const messages = [...request.messages];
    if (next) while (messages.at(-1)?.role === "assistant") messages.pop();
    const body = JSON.parse(anthropicMessagesEncoderV6.encode({ ...request, params, messages }).toString()) as { messages: unknown[] };
    if (next) body.messages.push({ role: "assistant", content: next.blocks });
    return webBody({ ...body, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: next?.remaining ?? SEARCH_LIMIT }] });
  }
};

export const openaiWebEncoder: RequestEncoder = {
  id: openaiResponsesEncoderV5.id, version: 7,
  encode(request) {
    if (request.tools?.length) throw new RequestEncodingError("A web chat cannot use workspace tools.");
    const body = JSON.parse(openaiResponsesEncoderV5.encode(request).toString()) as Record<string, unknown>;
    return webBody({ ...body, tools: [{ type: "web_search" }], include: ["web_search_call.action.sources"],
      store: false, max_tool_calls: SEARCH_LIMIT });
  }
};
