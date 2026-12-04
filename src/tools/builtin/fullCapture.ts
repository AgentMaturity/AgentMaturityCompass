/**
 * HL-20: the whole output of a shell call whose output passed the per-stream cap.
 *
 * The collectors keep a head and a tail of each stream and drop the middle. This sink is fed the same already-scrubbed
 * text (exact values removed by the collector) as it arrives, both streams in arrival order. The first 64,000 bytes
 * stay in memory: no stream can pass its cap before that. Past them the bytes go to an owner-only scratch file in the
 * session's spill folder that is unlinked as soon as it is opened, hashing as they go, up to MAX_FULL_CAPTURE_BYTES.
 * Past that ceiling nothing more is written; the count goes on.
 *
 * Only when bytes were dropped does `keep` read the scratch back, check it against the running hash, pass it through
 * the same secret filter the model-visible string passes, and store it as a spill object behind a signed
 * `tool/spill-commitment` row (subject `tool/full-capture`). The unredacted bytes exist only in the scratch file and
 * in memory during `keep`; buffers are zeroed after use.
 */
import { closeSync, readSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { openUnlinkedSessionScratch } from "../../session/spill/spillStore.js";
import { SPILL_FULL_CAPTURE_SUBJECT, type SpillCommitmentSubject } from "../../session/spill/spillInput.js";
import type { SpillRef } from "../../session/spill/spillTypes.js";
import { REDACTION_PLACEHOLDER_PREFIX, secretRedactionFilter } from "../../shield/redaction/toolOutputRedaction.js";
import type { ToolExecution } from "../toolTypes.js";

/** The most a full capture keeps of one call's output. */
export const MAX_FULL_CAPTURE_BYTES = 8 * 1024 * 1024;
/** Held in memory before any scratch file exists: the per-stream cap, which a stream must pass before bytes drop. */
const IN_MEMORY_BYTES = 64_000;
/** What the secret filter returns when it cannot verify a JSON result: nothing of the output is left to keep. */
const WITHHELD = `${REDACTION_PLACEHOLDER_PREFIX}output_withheld]`;

/** The session writer's spill entry point (SessionService and its redacting proxy have it). */
export interface FullCaptureWriter {
  retainOversizeInput(what: string, bytes: Buffer, cap: number, subject: SpillCommitmentSubject): { readonly ref: SpillRef };
}

type Kept = { readonly kept: true; readonly line: string } | { readonly kept: false; readonly reason: string };

/** The closed reasons a store failure is named by; the error text itself never reaches the model. */
const STAGE_REASON: Readonly<Record<string, string>> = {
  prepare: "the encrypted store could not prepare it", commit: "commitment not recorded", persist: "object not published", "protected-data": "protected-data mode"
};

/** Keep only complete UTF-8 characters within `limit` bytes. */
function utf8Head(bytes: Buffer, limit: number): Buffer {
  let end = Math.min(limit, bytes.length);
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

export class FullCapture {
  private fd: number | null = null;
  private pending: Buffer[] = [];
  private written = 0;
  private total = 0;
  private failure: string | null = null;
  private readonly hash = createHash("sha256");

  constructor(private readonly options: {
    readonly open: () => number;
    readonly retain: (bytes: Buffer) => SpillRef;
    readonly redact: (text: string) => string;
  }) {}

  /** Feed already-scrubbed text. Never throws: a failure is remembered and named by `keep`. */
  write(text: string): void {
    const bytes = Buffer.from(text, "utf8");
    this.total += bytes.length;
    if (this.failure !== null || this.written >= MAX_FULL_CAPTURE_BYTES) return;
    const part = utf8Head(bytes, MAX_FULL_CAPTURE_BYTES - this.written);
    this.written += part.length;
    this.hash.update(part);
    if (this.fd === null && this.written <= IN_MEMORY_BYTES) { this.pending.push(Buffer.from(part)); return; }
    try {
      if (this.fd === null) {
        this.fd = this.options.open();
        for (const held of this.pending) this.append(held);
        this.zeroPending();
      }
      this.append(part);
    } catch {
      this.failure = "the scratch file could not be written";
    }
  }

  /** Store the redacted capture; call only when bytes were dropped. */
  keep(): Kept {
    if (this.failure !== null) return { kept: false, reason: this.failure };
    if (this.total === 0) return { kept: false, reason: "the shell gave no output stream to keep" };
    let raw: Buffer;
    try { raw = this.readBack(); } catch { return { kept: false, reason: "the scratch file could not be read" }; }
    let stored: Buffer;
    try {
      if (createHash("sha256").update(raw).digest("hex") !== this.hash.copy().digest("hex")) return { kept: false, reason: "the scratch file changed" };
      const redacted = this.options.redact(raw.toString("utf8"));
      if (redacted === WITHHELD) return { kept: false, reason: "the secret filter withheld it" };
      // Redaction can lengthen text; the stored object stays within the ceiling.
      stored = Buffer.from(utf8Head(Buffer.from(redacted, "utf8"), MAX_FULL_CAPTURE_BYTES));
    } catch {
      return { kept: false, reason: "redaction failed" };
    } finally { raw.fill(0); }
    let ref: SpillRef;
    try { ref = this.options.retain(stored); } catch (error) {
      return { kept: false, reason: STAGE_REASON[String((error as { stage?: unknown }).stage)] ?? "the store refused it" };
    } finally { stored.fill(0); }
    if (ref.locator === null) return { kept: false, reason: "object not published" };
    const size = this.written < this.total ? `first ${this.written} of ${this.total} bytes kept` : `${ref.bytes} bytes`;
    return { kept: true, line: `[amc: full output kept, locator=${ref.locator}, ${size}; read with session.spill_read]` };
  }

  close(): void {
    this.zeroPending();
    if (this.fd !== null) { closeSync(this.fd); this.fd = null; }
  }

  private append(bytes: Buffer): void {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(this.fd!, bytes, offset, bytes.length - offset);
  }

  private readBack(): Buffer {
    if (this.fd === null) return Buffer.concat(this.pending);
    const bytes = Buffer.alloc(this.written);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(this.fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) throw new Error("scratch file truncated");
      offset += count;
    }
    return bytes;
  }

  private zeroPending(): void {
    for (const held of this.pending) held.fill(0);
    this.pending = [];
  }
}

/**
 * One capture per shell call, or null: no session writer, a simulated call, or a shell a background job owns (its
 * output already goes to the job's own bounded buffer, and the job settles outside the step that started it).
 */
export function fullCaptures(options: {
  readonly workspace: string;
  readonly sessionId: () => string;
  readonly writer: () => FullCaptureWriter | null;
  readonly skip?: (execution: ToolExecution) => boolean;
}): (execution: ToolExecution) => FullCapture | null {
  return execution => {
    const writer = options.writer();
    if (writer === null || execution.effectiveMode === "SIMULATE" || options.skip?.(execution) === true) return null;
    const sessionId = options.sessionId();
    return new FullCapture({
      open: () => openUnlinkedSessionScratch(options.workspace, sessionId),
      retain: bytes => writer.retainOversizeInput("A full shell capture", bytes, MAX_FULL_CAPTURE_BYTES,
        { subject: SPILL_FULL_CAPTURE_SUBJECT, callId: execution.callId }).ref,
      // A copy of the execution keys the filter's counts, so the call's own redaction counts stay the model-visible ones.
      redact: text => secretRedactionFilter(text, { ...execution })
    });
  };
}

/** The dropped-output notice, the cap stated, and why the full output was not kept when it was not. */
export function droppedNotice(dropped: number, cap: number, kept: Kept | null): string {
  return `[amc: ${dropped} bytes of output not shown; head and tail retained; the cap is ${cap} per stream${kept?.kept === false ? `; full output not kept (${kept.reason})` : ""}]`;
}

/** The locator line on the first and the last line of the tool string. */
export function withLocatorEdges(sections: string[], kept: Kept | null): void {
  if (kept?.kept !== true) return;
  sections.unshift(kept.line);
  sections.push(kept.line);
}
