import { aiWords } from "../aiFailures.js";
import { openaiChatEncoderV6 } from "./openaiChatEncoderV6.js";
import type { RequestEncoder } from "./requestEncoder.js";
import { RequestEncodingError, type EncodableMessage, type EncodableRequest } from "./requestSpec.js";

// Count in half tokens. The engine has 8,192 tokens including the answer and its chat template.
const limit = 6900 * 2;
function size(text: string): number {
  return 32 + 2 * Buffer.byteLength(text) - text.replace(/[^\x00-\x7F]/g, "").length;
}

// Before a chat starts only the question is known. AMC's own instructions and its note on time and folder need room too.
const ownWords = 1200;

export function deviceQuestionProblem(text: string, system?: string): string | null {
  if (text.includes("<|") || system?.includes("<|")) return aiWords({ code: "DEVICE_MARK" }, false);
  if (size(text) + (system === undefined ? ownWords : size(system)) > limit) return aiWords({ code: "DEVICE_LENGTH" }, false);
  return null;
}

function textOf(message: EncodableMessage): string {
  return message.parts.map(part => {
    if (part.kind !== "text") throw new RequestEncodingError("The small AI only reads text.");
    return part.text;
  }).filter(Boolean).join(message.role === "user" ? "\n\n" : "");
}

function leftOut(request: EncodableRequest): number {
  const messages = request.messages;
  const last = messages.at(-1);
  if (!request.system || last?.role !== "user" || request.tools?.length)
    throw new RequestEncodingError("The small AI needs instructions and a question without tools.");
  const question = textOf(last);
  const issue = deviceQuestionProblem(question, request.system);
  if (issue) throw new RequestEncodingError(issue);
  let remaining = limit - size(question) - size(request.system);
  let first = messages.length - 1;
  while (first >= 2) {
    const user = messages[first - 2]!, assistant = messages[first - 1]!;
    if (user.role !== "user" || assistant.role !== "assistant") break;
    const q = textOf(user), a = textOf(assistant);
    if (!q || !a || q.includes("<|") || a.includes("<|")) break;
    remaining -= size(q) + size(a);
    if (remaining < 0) break;
    first -= 2;
  }
  return first;
}

export const onDeviceChatEncoder: RequestEncoder = {
  id: "ondevice-chat", version: 1, leftOut,
  encode(request) {
    return openaiChatEncoderV6.encode({ ...request, messages: request.messages.slice(leftOut(request)) });
  }
};
