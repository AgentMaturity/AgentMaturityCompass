/**
 * HP-53: the opaque provider fields of one Anthropic thinking block, recorded in the signed meta of its `assistant/block`
 * row beside the thinking text (the row's payload). A `thinking` block keeps its `signature`; a `redacted_thinking` block
 * keeps its `data` and has empty text. AMC never fabricates, alters or cryptographically checks either value: it sends
 * them back exactly as received, and Anthropic checks them.
 */
export interface AnthropicThinkingMeta {
  readonly version: 1;
  readonly signature?: string;
  readonly redactedData?: string;
}
/** As recorded: the `request/header` row whose response held the block. */
export interface RecordedAnthropicThinking extends AnthropicThinkingMeta { readonly headerEventId: string }

/** Same bound as a recorded Gemini part: an opaque provider field above it is not recorded. */
const MAX_OPAQUE_BYTES = 1024 * 1024;
const KEYS = new Set(["version", "signature", "redactedData", "headerEventId"]);

function opaque(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= MAX_OPAQUE_BYTES
    && !/[\u0000-\u001f\u007f]/.test(value);
}

/**
 * The recorded fields, or null when they are malformed: exactly one of `signature` or `redactedData`, a redacted block
 * with empty text, a header id, and no other key. Null means the block is recorded without them and cannot be replayed.
 */
export function readRecordedAnthropicThinking(value: unknown, text: string): RecordedAnthropicThinking | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const meta = value as Record<string, unknown>;
  if (meta.version !== 1 || Object.keys(meta).some(key => !KEYS.has(key)) || !opaque(meta.headerEventId)) return null;
  const signed = meta.signature !== undefined, redacted = meta.redactedData !== undefined;
  if (signed === redacted) return null;
  if (signed && !opaque(meta.signature)) return null;
  if (redacted && (!opaque(meta.redactedData) || text !== "")) return null;
  return Object.freeze({ version: 1, ...(signed ? { signature: meta.signature as string } : { redactedData: meta.redactedData as string }),
    headerEventId: meta.headerEventId as string });
}

/** The meta a thinking row records (HP-53): `{anthropic}` when well formed; nothing otherwise, so such a block is never replayed. */
export function anthropicThinkingRowMeta(block: { readonly blockKind: string; readonly content: string | Buffer; readonly anthropic?: unknown }):
  { readonly anthropic?: RecordedAnthropicThinking } {
  if (block.anthropic === undefined || block.blockKind !== "thinking") return {};
  const anthropic = readRecordedAnthropicThinking(block.anthropic, typeof block.content === "string" ? block.content : block.content.toString("utf8"));
  return anthropic === null ? {} : { anthropic };
}
