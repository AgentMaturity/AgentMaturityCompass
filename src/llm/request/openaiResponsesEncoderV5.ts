import { reasoningItem } from "../../session/openaiItemMeta.js";
import { canonicalize } from "../../utils/json.js";
import { assertRequestCapabilities, OPENAI_RESPONSES_REASONING_CAPABILITIES } from "../adapter/providerCapabilities.js";
import { openaiResponsesEncoderV3 } from "./openaiResponsesEncoderV3.js";
import type { RequestEncoder } from "./requestEncoder.js";
import { RequestEncodingError } from "./requestSpec.js";

/** Version 3 emits one input per part, except a user message with images is one input.
 * Let it check all the original tools, images and parameters, then restore the signed
 * assistant items at their exact positions. No placeholders reach the transport. */
export const openaiResponsesEncoderV5: RequestEncoder = {
  id: openaiResponsesEncoderV3.id, version: 5,
  encode(request) {
    assertRequestCapabilities(OPENAI_RESPONSES_REASONING_CAPABILITIES, request);
    const replacements = new Map<number, Record<string, unknown>>();
    let cursor = 0;
    const messages = request.messages.map(message => {
      if (message.parts.some(part => part.kind === "image")) { cursor++; return message; }
      return { ...message, parts: message.parts.map(part => {
        const index = cursor++;
        if (part.kind !== "thinking" && (part.kind !== "text" || !part.openai)) return part;
        const meta = part.openai;
        // The label belongs to the model that wrote the answer. Another model gets the words alone.
        if (part.kind === "text" && message.role === "assistant" && meta && meta.model !== request.model) return { kind: "text" as const, text: part.text };
        if (!meta || meta.model !== request.model || meta.version !== 1 || message.role !== "assistant")
          throw new RequestEncodingError("This answer lacks a recorded OpenAI item from the same model.");
        if (part.kind === "thinking") {
          const item = "item" in meta && part.text === "" ? reasoningItem(meta.item) : null;
          if (!item) throw new RequestEncodingError("This OpenAI thinking item cannot be sent back.");
          replacements.set(index, item);
        } else {
          if (!("phase" in meta) || (meta.phase !== "commentary" && meta.phase !== "final_answer"))
            throw new RequestEncodingError("Unknown OpenAI message phase.");
          replacements.set(index, { role: "assistant", content: part.text, phase: meta.phase });
        }
        return { kind: "text" as const, text: "" };
      }) };
    });
    // Version 3 knows no thinking. The check above let `reasoning` through, so it goes back where it stood. Before that
    // every request with it was refused, so no recorded one changes.
    const { reasoning, ...params } = request.params;
    const bytes = openaiResponsesEncoderV3.encode({ ...request, params, messages });
    if (!replacements.size && reasoning === undefined) return bytes;
    const body = JSON.parse(bytes.toString()) as { input: Record<string, unknown>[]; reasoning?: unknown };
    if (reasoning !== undefined) body.reasoning = reasoning;
    for (const [index, item] of replacements) body.input[index] = item;
    const encoded = Buffer.from(canonicalize(body));
    if (encoded.length > 32 * 1024 * 1024) throw new RequestEncodingError("OpenAI request exceeds the local size limit.");
    return encoded;
  }
};
