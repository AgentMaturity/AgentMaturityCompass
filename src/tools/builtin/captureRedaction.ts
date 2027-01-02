/**
 * HL-20: the redaction of a kept shell capture, run inside the search worker (grepWorker.ts, input kind `redact`) so it
 * never holds the main thread; the caller owns the deadline and the abort.
 *
 * Each stream is its own section, redacted on its own exactly as the model-visible text redacts that stream's text, so a
 * secret split by the other stream's writes is still contiguous here. When a stream had to be cut, its kept text is read
 * up to the cut plus CAPTURE_MARGIN_BYTES, redacted, then cut back at the last line break at or before the limit (or at
 * the limit minus the margin when no line break lies within the last 64 KiB), so the cut never leaves a secret's prefix.
 */
import { hideWords, REDACTION_PLACEHOLDER_PREFIX, secretRedactionFilter } from "../../shield/redaction/toolOutputRedaction.js";
import type { ToolExecution } from "../toolTypes.js";

/** The most one kept capture object holds, both sections and their headers together. */
export const MAX_FULL_CAPTURE_BYTES = 2 * 1024 * 1024;
/** Read past a cut and redacted with it, so a secret that straddles the cut is still recognised. */
export const CAPTURE_MARGIN_BYTES = 4096;
const LINE_BREAK_WINDOW = 64 * 1024;
export const STDOUT_HEADER = "[amc: stdout]\n";
export const STDERR_HEADER = "\n[amc: stderr]\n";
const HEADER_BYTES = Buffer.byteLength(STDOUT_HEADER) + Buffer.byteLength(STDERR_HEADER);
const WHOLE_PLACEHOLDER = new RegExp(`^\\${REDACTION_PLACEHOLDER_PREFIX}[a-z_]+\\]$`);

export interface CaptureRedactionInput {
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  /** Whether the stream's whole output is in `stdout`/`stderr` (false: the writer stopped at the ceiling plus margin). */
  readonly stdoutComplete: boolean;
  readonly stderrComplete: boolean;
  /** The model-visible stream text; when the filter replaces it whole, nothing is kept. */
  readonly visible: string;
  /** The person's own words as a pattern (ownWords.ts). */
  readonly ownWords?: string | null;
}

export type CaptureRedaction =
  | { readonly kept: true; readonly object: string; readonly cut: boolean }
  | { readonly kept: false; readonly reason: string };

/** The filter as the pipeline applies it; its counts are keyed to a throwaway object, never to the call. */
const redact = (text: string, own: string | null = null): string => text.length === 0 ? text : hideWords(secretRedactionFilter(text, {} as ToolExecution), own).text;

/** Complete UTF-8 characters within `limit` bytes. */
export function utf8Head(bytes: Uint8Array, limit: number): Buffer {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = Math.min(limit, buffer.length);
  while (end > 0 && end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end);
}

function section(raw: Uint8Array, complete: boolean, limit: number, own?: string | null): { text: string; cut: boolean; withheld: boolean } {
  const read = utf8Head(raw, limit + CAPTURE_MARGIN_BYTES);
  const whole = complete && read.length === raw.length;
  const redacted = redact(read.toString("utf8"), own);
  if (redacted.length > 0 && WHOLE_PLACEHOLDER.test(redacted)) return { text: "", cut: false, withheld: true };
  const bytes = Buffer.from(redacted, "utf8");
  if (whole && bytes.length <= limit) return { text: redacted, cut: false, withheld: false };
  const lastBreak = bytes.lastIndexOf(0x0a, Math.max(0, limit - 1));
  const end = lastBreak >= 0 && lastBreak >= limit - LINE_BREAK_WINDOW ? lastBreak + 1 : utf8Head(bytes, Math.max(0, limit - CAPTURE_MARGIN_BYTES)).length;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: true, withheld: false };
}

/** The stored object (two headed sections) or why nothing is kept. Pure: the worker runs it, tests call it directly. */
export function redactCaptureSections(input: CaptureRedactionInput, ceiling: number = MAX_FULL_CAPTURE_BYTES): CaptureRedaction {
  const visible = redact(input.visible, input.ownWords);
  if (visible.length > 0 && WHOLE_PLACEHOLDER.test(visible)) return { kept: false, reason: "the secret filter withheld it" };
  const room = ceiling - HEADER_BYTES;
  // stderr gets half the room, or more when stdout is small; stdout gets what stderr leaves.
  const err = section(input.stderr, input.stderrComplete, Math.max(Math.floor(room / 2), room - input.stdout.byteLength), input.ownWords);
  const out = section(input.stdout, input.stdoutComplete, room - Buffer.byteLength(err.text), input.ownWords);
  if (err.withheld || out.withheld) return { kept: false, reason: "the secret filter withheld it" };
  return { kept: true, object: `${STDOUT_HEADER}${out.text}${STDERR_HEADER}${err.text}`, cut: out.cut || err.cut };
}
