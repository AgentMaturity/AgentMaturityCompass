import { ANTHROPIC_MESSAGES_ENCODER_ID } from "./anthropicMessagesEncoder.js";
import { encodeAnthropicImageWire } from "./anthropicMessagesEncoderV4.js";
import { RequestEncodingError } from "./requestSpec.js";
import type { RequestEncoder } from "./requestEncoder.js";

/**
 * `anthropic-messages@6` (HP-53, D-01): v4's exact wire, plus signed thinking replay. A thinking part that carries its
 * recorded Anthropic signature is sent back as `{type: "thinking", thinking, signature}`, and one that carries redacted
 * data as `{type: "redacted_thinking", data}`, both unchanged and in their original position. Which thinking parts reach
 * here is decided by request assembly under history rule 2: only the current turn's (src/session/historyRule.ts).
 * Without any such part the bytes equal v4's. A thinking part with no recorded signature, or from another model, is
 * refused as v4 refuses every thinking part: nothing is invented or dropped silently.
 * Behaviour with Anthropic's live API (always-on thinking models with tools) is not verified.
 */
export const anthropicMessagesEncoderV6: RequestEncoder = {
  id: ANTHROPIC_MESSAGES_ENCODER_ID,
  version: 6,
  encode: request => encodeAnthropicImageWire(request, (part, encoded) => {
    const signed = part.anthropic;
    if (signed === undefined) {
      throw new RequestEncodingError("This session holds an Anthropic thinking block with no recorded provider signature, so it cannot be sent back; no request was sent.");
    }
    if (signed.model !== encoded.model) {
      throw new RequestEncodingError(`This turn holds thinking from Claude model ${signed.model}; it is never sent to model ${encoded.model}.`);
    }
    return signed.redactedData !== undefined
      ? { type: "redacted_thinking", data: signed.redactedData }
      : { type: "thinking", thinking: part.text, signature: signed.signature };
  })
};
