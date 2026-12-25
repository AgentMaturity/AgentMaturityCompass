import { holdsPicture } from "./pictureTokens.js";
import { claudeSearchTool, openaiSearchTool, searchLimit, searchRules } from "../llm/web/webLimits.js";
import { aiWords } from "../llm/aiFailures.js";
import { reasoningItem } from "../session/openaiItemMeta.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { BudgetsConfig } from "./budgets.js";

export interface NativeBudgetDispatch { readonly url: string; readonly body: Buffer }
type Budget = BudgetsConfig["budgets"]["perAgent"][string];
const PARAMETERS = new Set(["max_tokens", "max_completion_tokens", "max_output_tokens", "temperature", "top_p", "top_k", "stop", "seed", "random_seed",
  "frequency_penalty", "presence_penalty", "logit_bias", "response_format", "user", "parallel_tool_calls", "tool_choice", "stream", "stream_options",
  // Thinking is billed as output and stays under the output limit, which the bound covers.
  "thinking", "output_config", "reasoning", "reasoning_effort", "reasoning_format"]);
const TEXT_PARTS: Readonly<Record<string, ReadonlySet<string>>> = {
  "openai-chat": new Set(["text"]),
  "openai-responses": new Set(["input_text", "output_text"]),
  "anthropic-messages": new Set(["text", "tool_use", "tool_result", "thinking", "redacted_thinking"])
};
function isCacheMarker(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === 1 && (value as Record<string, unknown>).type === "ephemeral";
}
function hasMedia(value: unknown, allowed?: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some(part => hasMedia(part, allowed));
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  if (allowed && row.type !== undefined && (typeof row.type !== "string" || !allowed.has(row.type))) return true;
  return Object.entries(row).some(([key, part]) => /(_url|file|source)$/i.test(key)
    || ["image", "audio", "video", "input_audio", "file_id", "file_data"].includes(key)
    || (allowed && key === "cache_control"
      ? allowed !== TEXT_PARTS["anthropic-messages"] || !isCacheMarker(part)
      : hasMedia(part, allowed)));
}
function textOnlyContent(value: unknown, encoderId: string): boolean {
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  const allowed = TEXT_PARTS[encoderId];
  return value.every(part => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return false;
    const row = part as Record<string, unknown>;
    if (typeof row.type !== "string" || !allowed?.has(row.type)) return false;
    if (row.type === "tool_result") return textOnlyContent(row.content, "openai-chat");
    if (row.type === "tool_use") return !!row.input && typeof row.input === "object" && !Array.isArray(row.input)
      && (row.content === undefined || textOnlyContent(row.content, "openai-chat"));
    // The thinking of Claude goes back beside its tool calls: as words with a signature, or as closed data.
    if (row.type === "thinking") return typeof row.thinking === "string" && typeof row.signature === "string";
    if (row.type === "redacted_thinking") return typeof row.data === "string";
    return typeof row.text === "string";
  }) && !hasMedia(value, allowed);
}
function textOnlyRequest(wire: Record<string, unknown>, encoderId: string): boolean {
  if (encoderId === "openai-responses" && wire.instructions !== undefined && typeof wire.instructions !== "string") return false;
  if (encoderId === "anthropic-messages" && wire.system !== undefined && !textOnlyContent(wire.system, encoderId)) return false;
  const messages = encoderId === "openai-responses" ? wire.input : wire.messages;
  if (encoderId === "openai-responses" && typeof messages === "string") return true;
  if (!Array.isArray(messages)) return false;
  return messages.every(message => {
    if (!message || typeof message !== "object" || Array.isArray(message)) return false;
    const row = message as Record<string, unknown>;
    if (encoderId === "openai-responses" && row.type === "reasoning") return reasoningItem(JSON.stringify(row)) !== null;
    if (encoderId === "openai-responses" && row.type === "function_call") return typeof row.arguments === "string" && row.content === undefined;
    if (encoderId === "openai-responses" && row.type === "function_call_output") return typeof row.output === "string" && row.content === undefined;
    if (row.type !== undefined && !(encoderId === "openai-responses" && row.type === "message")) return false;
    if (row.tool_calls !== undefined && (encoderId !== "openai-chat" || !Array.isArray(row.tool_calls)
      || row.tool_calls.some(call => !call || call.type !== "function" || typeof call.function?.arguments !== "string"))) return false;
    return (encoderId === "openai-chat" && row.role === "assistant" && row.content === null && Array.isArray(row.tool_calls))
      || textOnlyContent(row.content, encoderId);
  });
}

/** No price is inferred here. The signed policy attests a ceiling for every request within these byte/output limits. */
export function nativeUsdReservation(budget: Budget, headerJson: string, dispatch: NativeBudgetDispatch | undefined, now: number) {
  const header = parseRequestHeaderMeta(headerJson);
  if (!header || !dispatch || sha256Hex(dispatch.body) !== header.requestDigest) throw new Error("USD reservation requires the exact signed request bytes");
  const bounds = budget.nativeUsdBounds?.filter(bound => bound.providerId === header.providerId && bound.model === header.model
    && bound.encoderId === header.encoderId && bound.encoderVersion === header.encoderVersion && bound.endpoint === dispatch.url) ?? [];
  if (!bounds.length && budget.nativeUsdBounds?.some(bound => bound.providerId === header.providerId && bound.model === header.model
    && bound.encoderId === header.encoderId && bound.encoderVersion < header.encoderVersion && bound.endpoint === dispatch.url))
    throw new Error(aiWords({ code: "OLD_SPENDING_LIMIT" }, false));
  if (bounds.length !== 1) throw new Error("USD request bound is missing or ambiguous; indicative catalog prices are not upper bounds");
  const bound = bounds[0]!;
  if (Date.parse(bound.expiresAt) <= now || dispatch.body.length > bound.maxRequestBytes) throw new Error("USD request bound is expired or its byte ceiling is exceeded");
  const body: unknown = JSON.parse(dispatch.body.toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("USD request body is invalid");
  const wire = body as Record<string, unknown>;
  // A bound on this specific web encoder covers the text, including the search results.
  // Check and set aside only its fixed hosted fields. The admission transaction adds the per-search charge.
  const limit = searchLimit(header);
  if (limit) {
    const claude = header.encoderId === "anthropic-messages", rules = searchRules(header);
    const expected = [claude ? claudeSearchTool(limit, rules) : openaiSearchTool(rules)];
    if (canonicalize(wire.tools) !== canonicalize(expected) || (!claude && (wire.max_tool_calls !== limit || wire.store !== false
      || canonicalize(wire.include) !== '["web_search_call.action.sources"]'))) throw new Error("USD request bound requires the exact web search settings");
    delete wire.tools;
    if (!claude) { delete wire.include; delete wire.max_tool_calls; }
    else if (header.params.webContinuation !== undefined) {
      const blocks = (header.params.webContinuation as { blocks: unknown[] }).blocks;
      if (!Array.isArray(wire.messages) || canonicalize(wire.messages.at(-1)) !== canonicalize({ role: "assistant", content: blocks })
        || hasMedia(blocks)) throw new Error("USD request bound requires the original web answer");
      wire.messages = wire.messages.slice(0, -1);
    }
  }
  const outputKey = header.encoderId === "openai-chat" ? (wire.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens")
    : header.encoderId === "openai-responses" ? "max_output_tokens" : header.encoderId === "anthropic-messages" ? "max_tokens" : null;
  const structural = header.encoderId === "openai-chat" ? ["model", "messages", "tools"]
    : header.encoderId === "openai-responses" ? ["model", "input", "instructions", "tools", "store"] : ["model", "messages", "system", "tools"];
  if (outputKey === null || wire.model !== header.model || Object.keys(header.params).some(key => !PARAMETERS.has(key) && !(limit && (key === "webRules" || key === "webContinuation" && header.encoderId === "anthropic-messages")))
    || Object.keys(wire).some(key => !PARAMETERS.has(key) && !structural.includes(key))) throw new Error("USD request bound does not cover this encoder or billing parameter");
  const output = wire[outputKey];
  if (typeof output !== "number" || !Number.isSafeInteger(output) || output <= 0 || output > bound.maxOutputTokens
    || (wire.max_tokens !== undefined && wire.max_completion_tokens !== undefined)) throw new Error("USD request bound requires an explicit covered output limit");
  if (holdsPicture(wire)) throw new Error(aiWords({ code: "PICTURE_LIMIT" }, false));
  // Reject hosted tools and media rather than silently applying a standard text tariff.
  if (hasMedia(wire) || !textOnlyRequest(wire, header.encoderId) || (Array.isArray(wire.tools) && wire.tools.some(value => {
    const tool = value as Record<string, unknown> | null;
    return !tool || (header.encoderId !== "anthropic-messages" && tool.type !== "function") || (header.encoderId === "anthropic-messages" && (tool.type !== undefined || (tool.cache_control !== undefined && !isCacheMarker(tool.cache_control))));
  }))) throw new Error("USD request bound does not cover media or hosted tools");
  return { reservedCostUsd: bound.maxCostUsd, usdBoundDigest: sha256Hex(canonicalize(bound)), usdBoundSource: bound.source,
    usdBoundExpiresAt: bound.expiresAt, usdBoundBasis: "auditor-attested-request-ceiling" as const };
}
