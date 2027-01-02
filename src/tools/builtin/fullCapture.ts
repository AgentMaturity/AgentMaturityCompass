/**
 * HL-20: the whole output of a shell call whose output passed the per-stream cap.
 *
 * The collectors keep a head and a tail of each stream and drop the middle. This sink is fed the same already-scrubbed
 * text (exact values removed by each stream's collector) as it arrives, one buffer per stream. A stream's first 64,000
 * bytes stay in memory: no stream can pass its cap before that. Past them its bytes go to an owner-only scratch file in
 * the session's spill folder that is unlinked as soon as it is opened, hashing as they go, up to the ceiling plus a
 * margin (captureRedaction.ts). Past that nothing more is written; the count goes on.
 *
 * Only when bytes were dropped does `keep` read the scratch back, check it against the running hash, and have it
 * redacted off the main thread under a deadline (captureRedaction.ts, in the search worker): each stream as its own
 * section, as the visible text redacts it. A deadline, an abort or a worker error keeps nothing. The result is stored as
 * a spill object behind a signed `tool/spill-commitment` row (subject `tool/full-capture`) while the session holds less
 * than MAX_SESSION_CAPTURE_BYTES of kept captures. Unredacted bytes live in the scratch file, in memory during `keep`
 * and in the worker's copy; buffers are zeroed after use and the worker is terminated.
 */
import { closeSync, readSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { openUnlinkedSessionScratch } from "../../session/spill/spillStore.js";
import { SPILL_FULL_CAPTURE_SUBJECT, type SpillCommitmentSubject } from "../../session/spill/spillInput.js";
import { extractSpillRef, type SpillRef } from "../../session/spill/spillTypes.js";
import type { EvidenceEvent } from "../../types.js";
import type { ToolExecution } from "../toolTypes.js";
import { ownWordsPattern } from "../../shield/redaction/ownWords.js";
import { CAPTURE_MARGIN_BYTES, MAX_FULL_CAPTURE_BYTES, utf8Head, type CaptureRedaction, type CaptureRedactionInput } from "./captureRedaction.js";
import { searchInWorker } from "./searchTools.js";

/** Kept captures one session may hold; past it nothing more is kept. */
export const MAX_SESSION_CAPTURE_BYTES = 64 * 1024 * 1024;
/** How long a capture's redaction may run in the worker before nothing is kept. */
export const CAPTURE_REDACTION_DEADLINE_MS = 5_000;
/** Held in memory before any scratch file exists: the per-stream cap, which a stream must pass before bytes drop. */
const IN_MEMORY_BYTES = 64_000;
const STREAM_BYTES = MAX_FULL_CAPTURE_BYTES + CAPTURE_MARGIN_BYTES;

/** The session writer's spill entry point (SessionService and its redacting proxy have it), and its rows. */
export interface FullCaptureWriter {
  retainOversizeInput(what: string, bytes: Buffer, cap: number, subject: SpillCommitmentSubject): { readonly ref: SpillRef };
  readEvents?(): readonly EvidenceEvent[];
}

type Kept = { readonly kept: true; readonly line: string } | { readonly kept: false; readonly reason: string };
type Redactor = (input: CaptureRedactionInput, signal?: AbortSignal) => Promise<CaptureRedaction>;

/** The closed reasons a store failure is named by; the error text itself never reaches the model. */
const STAGE_REASON: Readonly<Record<string, string>> = {
  prepare: "the encrypted store could not prepare it", commit: "commitment not recorded", persist: "object not published", "protected-data": "protected-data mode"
};

class StreamSink {
  private fd: number | null = null;
  private pending: Buffer[] = [];
  written = 0;
  total = 0;
  failure: string | null = null;
  private readonly hash = createHash("sha256");

  constructor(private readonly open: () => number) {}

  write(text: string): void {
    const bytes = Buffer.from(text, "utf8");
    this.total += bytes.length;
    if (this.failure !== null || this.written >= STREAM_BYTES) return;
    const part = utf8Head(bytes, STREAM_BYTES - this.written);
    this.written += part.length;
    this.hash.update(part);
    if (this.fd === null && this.written <= IN_MEMORY_BYTES) { this.pending.push(Buffer.from(part)); return; }
    try {
      if (this.fd === null) {
        this.fd = this.open();
        for (const held of this.pending) this.append(held);
        this.zeroPending();
      }
      this.append(part);
    } catch {
      this.failure = "the scratch file could not be written";
    }
  }

  /** The bytes written so far, checked against the running hash. */
  readBack(): Buffer {
    let bytes: Buffer;
    if (this.fd === null) bytes = Buffer.concat(this.pending);
    else {
      bytes = Buffer.alloc(this.written);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(this.fd, bytes, offset, bytes.length - offset, offset);
        if (count === 0) throw new Error("the scratch file could not be read");
        offset += count;
      }
    }
    if (createHash("sha256").update(bytes).digest("hex") !== this.hash.copy().digest("hex")) {
      bytes.fill(0);
      throw new Error("the scratch file changed");
    }
    return bytes;
  }

  close(): void {
    this.zeroPending();
    if (this.fd !== null) { closeSync(this.fd); this.fd = null; }
  }

  private append(bytes: Buffer): void {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(this.fd!, bytes, offset, bytes.length - offset);
  }

  private zeroPending(): void {
    for (const held of this.pending) held.fill(0);
    this.pending = [];
  }
}

export class FullCapture {
  private readonly out: StreamSink;
  private readonly err: StreamSink;

  constructor(private readonly options: {
    readonly open: () => number;
    readonly retain: (bytes: Buffer) => SpillRef;
    readonly redact: Redactor;
    /** Bytes of kept captures the session already holds, and its limit. */
    readonly sessionBytes?: () => number;
    readonly sessionLimit?: number;
  }) {
    this.out = new StreamSink(options.open);
    this.err = new StreamSink(options.open);
  }

  /** Feed already-scrubbed text of one stream. Never throws: a failure is remembered and named by `keep`. */
  write(stream: "stdout" | "stderr", text: string): void {
    (stream === "stdout" ? this.out : this.err).write(text);
  }

  /** Store the redacted capture; call only when bytes were dropped. `visible` is the model-visible stream text. */
  async keep(visible: string, signal?: AbortSignal): Promise<Kept> {
    const failure = this.out.failure ?? this.err.failure;
    if (failure !== null) return { kept: false, reason: failure };
    const total = this.out.total + this.err.total;
    if (total === 0) return { kept: false, reason: "the shell gave no output stream to keep" };
    let stdout: Buffer | null = null, stderr: Buffer | null = null;
    let redacted: CaptureRedaction;
    try {
      stdout = this.out.readBack();
      stderr = this.err.readBack();
      redacted = await this.options.redact({ stdout, stderr, stdoutComplete: this.out.written === this.out.total,
        stderrComplete: this.err.written === this.err.total, visible }, signal);
    } catch (error) {
      return { kept: false, reason: error instanceof Error && error.message.startsWith("the scratch file") ? error.message : "redaction failed" };
    } finally { stdout?.fill(0); stderr?.fill(0); }
    if (!redacted.kept) return redacted;
    const stored = Buffer.from(redacted.object, "utf8");
    try {
      const limit = this.options.sessionLimit ?? MAX_SESSION_CAPTURE_BYTES;
      if ((this.options.sessionBytes?.() ?? 0) + stored.length > limit) {
        return { kept: false, reason: `the session already keeps ${limit} bytes of full output` };
      }
      let ref: SpillRef;
      try { ref = this.options.retain(stored); } catch (error) {
        return { kept: false, reason: STAGE_REASON[String((error as { stage?: unknown }).stage)] ?? "the store refused it" };
      }
      if (ref.locator === null) return { kept: false, reason: "object not published" };
      // <N> is what the command wrote on both streams; "kept <M>" is the stored object's size when part was cut.
      const size = redacted.cut ? `${total} bytes, kept ${ref.bytes} bytes` : `${total} bytes`;
      return { kept: true, line: `[amc: full output kept, locator=${ref.locator}, ${size}; read with session.spill_read]` };
    } finally { stored.fill(0); }
  }

  close(): void {
    this.out.close();
    this.err.close();
  }
}

/** Redaction in the search worker under the deadline; the abort signal stops it. Exact values were removed upstream. */
const workerRedact: Redactor = async (input, signal) => {
  // Exact-size copies: a pooled Buffer's whole backing store would otherwise be cloned into the worker.
  const stdout = new Uint8Array(input.stdout), stderr = new Uint8Array(input.stderr);
  try {
    const result = await searchInWorker({ kind: "redact", input: { ...input, stdout, stderr }, args: { timeoutMs: CAPTURE_REDACTION_DEADLINE_MS } }, signal);
    if (result.ok) return JSON.parse(result.output) as CaptureRedaction;
    return { kept: false, reason: result.timedOut ? "redaction timed out" : signal?.aborted ? "redaction cancelled" : "redaction failed" };
  } finally { stdout.fill(0); stderr.fill(0); }
};

/** Bytes of kept captures in the session's signed commitments: the limit spans processes. */
function keptCaptureBytes(events: readonly EvidenceEvent[]): number {
  let bytes = 0;
  for (const row of events) {
    if (row.event_type !== "tool/spill-commitment" || !row.meta_json.includes(SPILL_FULL_CAPTURE_SUBJECT)) continue;
    const ref = extractSpillRef(row.meta_json);
    if ((JSON.parse(row.meta_json) as { subject?: unknown }).subject === SPILL_FULL_CAPTURE_SUBJECT && ref?.locator != null) bytes += ref.bytes;
  }
  return bytes;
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
  readonly redact?: Redactor;
  readonly sessionLimit?: number;
}): (execution: ToolExecution) => FullCapture | null {
  return execution => {
    const writer = options.writer();
    if (writer === null || execution.effectiveMode === "SIMULATE" || options.skip?.(execution) === true) return null;
    const sessionId = options.sessionId();
    return new FullCapture({
      open: () => openUnlinkedSessionScratch(options.workspace, sessionId),
      retain: bytes => writer.retainOversizeInput("A full shell capture", bytes, MAX_FULL_CAPTURE_BYTES,
        { subject: SPILL_FULL_CAPTURE_SUBJECT, callId: execution.callId }).ref,
      redact: options.redact ?? ((input, signal) => workerRedact({ ...input, ownWords: ownWordsPattern(options.workspace) }, signal)),
      sessionBytes: () => keptCaptureBytes(writer.readEvents?.() ?? []),
      ...(options.sessionLimit === undefined ? {} : { sessionLimit: options.sessionLimit })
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
