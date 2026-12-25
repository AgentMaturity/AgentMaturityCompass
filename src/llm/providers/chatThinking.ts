/**
 * The thinking and the words in one piece of a Chat Completions answer, in the order they came.
 *
 * OpenAI's own Chat Completions sends no thinking. The servers that speak the same language do, each in its own field
 * (read 2026-12-24, addresses in docs/NATIVE_PROVIDERS.md):
 * - `reasoning_content`: Fireworks, llama.cpp, Together, older vLLM.
 * - `reasoning`: Groq, OpenRouter, vLLM, Together. A server that fills both puts the same words into both.
 * - Mistral: `content` is a list, where `thinking` holds pieces of text and stands before the first `text`.
 */
import { LLM_FAILURE_CODE, LlmError } from "../llmFailure.js";

export interface ChatPiece { readonly kind: "thinking" | "text"; readonly text: string }

/** Never leaves a piece out: what AMC does not know ends the answer. Deterministic for this model, so it is not retried. */
function unknownPiece(): never {
  throw new LlmError("openai-chat stream: the AI sent something that AMC cannot read", LLM_FAILURE_CODE.INVALID_REQUEST);
}

const words = (value: unknown): string => value === undefined || value === null ? "" : typeof value === "string" ? value : unknownPiece();

function piecesOf(content: readonly unknown[]): ChatPiece[] {
  return content.flatMap((raw): ChatPiece[] => {
    const part = raw as { type?: unknown; text?: unknown; thinking?: unknown } | null;
    if (part?.type === "text") return [{ kind: "text", text: words(part.text) }];
    if (part?.type !== "thinking" || !Array.isArray(part.thinking)) return unknownPiece();
    return piecesOf(part.thinking).map(({ kind, text }) => kind === "text" ? { kind: "thinking", text } : unknownPiece());
  });
}

/** `delta` is one `choices[].delta` of the stream. Empty pieces, which servers send to keep the line open, are left out. */
export function chatPieces(delta: Readonly<Record<string, unknown>> | null): readonly ChatPiece[] {
  if (delta === null) return [];
  const thought = words(delta.reasoning_content) || words(delta.reasoning);
  const said = Array.isArray(delta.content) ? piecesOf(delta.content) : [{ kind: "text" as const, text: words(delta.content) }];
  return [{ kind: "thinking" as const, text: thought }, ...said].filter(({ text }) => text.length > 0);
}
