import type { StreamChunk } from "../streamChunk.js";

/** Stands at the end of thinking that was cut, for the person and for the AI that reads it again. */
const CUT = "\n[amc] The rest of this thinking was too long for the record.";
/** Room for the name of a call and for what the row of a refused call says around it. */
const AROUND_CALL = 1024;

/** The beginning of a text, at most this many bytes long, without half a character at its end. */
function beginning(text: string, bytes: number): string {
  const all = Buffer.from(text);
  return all.length <= bytes ? text : all.subarray(0, Math.max(0, bytes)).toString("utf8").replace(/\uFFFD$/, "");
}

/**
 * Keeps every block of an answer inside one signed event (sessionPayloadCap.ts). A longer block could not be recorded, and
 * then the whole answer would be lost. The cut happens in the stream, so the record, the live words and the caller hold the
 * same text. An answer or a call that was cut ends as `max_tokens`: the person can go on, and a cut call never runs.
 * Signed thinking of Claude, the closed item of OpenAI and the parts of Gemini stay as they are, because their companies
 * take them back only whole.
 */
export class StreamFit {
  private readonly kept = new Map<number, string>();
  private readonly used = new Map<number, number>();
  private readonly full = new Set<number>();
  private ended = false;

  constructor(private readonly cap: number) {}

  /** The chunk as it may go on, or null when nothing of it is left. */
  fit(chunk: StreamChunk): StreamChunk | null {
    switch (chunk.type) {
      case "text-delta":
      case "thinking-delta": {
        if (chunk.gemini !== undefined) return chunk;
        const text = this.take(chunk.index, chunk.text, chunk.type === "thinking-delta" ? CUT : "");
        if (text === null) return null;
        if (chunk.type === "text-delta" && this.full.has(chunk.index)) this.ended = true;
        return { ...chunk, text };
      }
      case "tool-call-delta": {
        if (chunk.gemini !== undefined) return chunk;
        const argumentsDelta = this.take(chunk.index, chunk.argumentsDelta, "");
        if (this.full.has(chunk.index)) this.ended = true;
        return argumentsDelta === null ? null : { ...chunk, argumentsDelta };
      }
      case "block-end": {
        const { index, block } = chunk;
        if (!this.full.has(index)) return chunk;
        if (block.kind === "tool_use") return { ...chunk, block: { ...block, arguments: beginning(block.arguments, (this.cap - AROUND_CALL) / 2) } };
        if ((block.kind !== "text" && block.kind !== "thinking") || (block.kind === "thinking" && (block.anthropic ?? block.openai) !== undefined)) return chunk;
        return { ...chunk, block: { ...block, text: this.kept.get(index) ?? "" } };
      }
      case "finish":
        return this.ended && (chunk.reason.kind === "stop" || chunk.reason.kind === "tool_calls") ? { ...chunk, reason: { kind: "max_tokens" } } : chunk;
      default:
        return chunk;
    }
  }

  /** What of this piece still fits, with `end` after the last one. null: the block is full already. */
  private take(index: number, piece: string, end: string): string | null {
    if (this.full.has(index)) return null;
    const used = this.used.get(index) ?? 0, room = this.cap - Buffer.byteLength(end) - used, size = Buffer.byteLength(piece);
    const text = size <= room ? piece : beginning(piece, room) + end;
    if (size > room) this.full.add(index);
    this.used.set(index, used + size);
    this.kept.set(index, (this.kept.get(index) ?? "") + text);
    return text;
  }
}
