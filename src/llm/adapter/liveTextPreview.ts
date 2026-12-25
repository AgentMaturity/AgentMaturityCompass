import { createHash, type Hash } from "node:crypto";
import type { StreamChunk } from "../streamChunk.js";
import { sha256Hex } from "../../utils/hash.js";
import { liveTextCommittedMeta, liveTextMismatchMeta, liveTextPauseMs, liveTextSettledMeta, type LiveTextBlockCommit,
  type LiveTextVerdict } from "../../session/liveTextCommitRule.js";
import type { RecordedSettlement } from "./streamRecorder.js";

export type LiveTextPreviewEvent = {
  readonly sessionId: string;
  readonly headerEventId: string;
  readonly trust: "provisional";
} & ({ readonly kind: "text"; readonly text: string }
  /** The AI began to think. Only for the terminal chat, and never with a word of what it thinks: that comes from the record. */
  | { readonly kind: "thinking" }
  /** `failed`: the request failed or was stopped, so another request's text may take the place of this text. */
  | { readonly kind: "end"; readonly truncated: boolean; readonly mismatch?: true; readonly failed?: true });

/**
 * Chat sets LIVE_FRAME_ENV=1 on its turn child, which then starts the live reply's header and end lines with LIVE_FRAME.
 * `clean` below strips that byte from every piece of model text, so a reply can never write a line chat reads as AMC's own.
 */
export const LIVE_FRAME_ENV = "AMC_CHAT_LIVE_FRAME";
export const LIVE_FRAME = "\x1e";

interface BlockDigest { readonly hash: Hash; bytes: number; carry: string }

/**
 * Presentation only. It never dispatches tools or supplies committed request history.
 * Record before display (HP-27): text is released in flushes, and each flush is preceded by a signed
 * `LIVE_TEXT_COMMITTED` row (see ../../session/liveTextCommitRule.ts). Text that no row committed is never shown.
 */
export class LiveTextPreview {
  private buffer = "";
  private delivered = 0;
  private stopped = false;
  private truncated = false;
  private mismatch = false;
  private failed = false;
  private readonly secret: string;
  private readonly ordinals = new Map<number, number>();
  private readonly digests = new Map<number, BlockDigest>();
  private readonly dirty = new Set<number>();
  private readonly committed = new Map<number, LiveTextBlockCommit>();
  private timer?: ReturnType<typeof setTimeout>;
  private pending = "";
  private nextFlushAt = -Infinity;
  constructor(private readonly input: { sessionId: string; headerEventId: string; secret: string | null;
    notify?: (event: LiveTextPreviewEvent) => void;
    /** Appends one signed audit row with this meta to the session and says its number there; throws when it cannot. */
    record: (meta: Record<string, unknown>) => { readonly seq: number }; now: () => number }) {
    this.secret = this.clean(input.secret ?? "");
  }

  push(chunk: StreamChunk): void {
    if (this.stopped || !this.input.notify) return;
    if (chunk.type === "block-start") {
      this.ordinals.set(chunk.index, this.ordinals.size);
      if (chunk.blockKind === "thinking" && process.env[LIVE_FRAME_ENV] === "1") this.notify({ kind: "thinking" });
      return;
    }
    if (chunk.type === "text-delta" && !this.truncated) {
      const ordinal = this.ordinals.get(chunk.index);
      if (ordinal === undefined) return;
      if (chunk.text === "") return; // nothing to sign, and it must not use up the first flush
      this.digest(ordinal, chunk.text);
      this.pending += chunk.text;
    }
    const closes = chunk.type === "finish" || (chunk.type === "block-end" && chunk.block.kind === "text");
    if (chunk.type !== "text-delta" && !closes) return;
    const now = this.input.now();
    if (closes || now >= this.nextFlushAt) this.flush(now);
    else if (this.pending) {
      if (this.timer) this.timer.refresh();
      else this.timer = setTimeout(() => this.flush(this.input.now()), 400);
    }
  }

  /** Close the commitments against what the stream recorder wrote. No row when nothing was committed. */
  settled(settlement: RecordedSettlement): void {
    clearTimeout(this.timer);
    this.failed = settlement.failed;
    if (this.committed.size === 0) return;
    const blocks = [...this.committed.values()].map(commit => {
      const assembled = settlement.assembly.blocks.find(block => block.ordinal === commit.ordinal);
      const block = assembled?.block;
      const text = block !== null && block !== undefined && (block.kind === "text" || block.kind === "thinking") ? block.text : assembled?.partial?.text ?? "";
      const bytes = Buffer.from(text);
      const ref = settlement.blocks.find(item => item.ordinal === commit.ordinal);
      const prefix = bytes.length >= commit.bytes && sha256Hex(bytes.subarray(0, commit.bytes)) === commit.sha256;
      return { commit, eventId: ref?.eventId ?? null, prefix, full: prefix && bytes.length === commit.bytes && ref?.status !== "dropped" };
    });
    // `complete` relies on the block row holding the assembled text unchanged; the verifier rechecks it against the row.
    // Only the isolated sampling session rewrites assistant text, and it has no live channel, so it writes no rows here.
    const verdict: LiveTextVerdict = blocks.some(block => !block.prefix) ? "mismatch"
      : !settlement.failed && blocks.every(block => block.full) ? "complete" : "prefix";
    try {
      this.input.record(liveTextSettledMeta({ headerEventId: this.input.headerEventId, outcomeEventId: settlement.outcomeEventId, verdict,
        blocks: blocks.map(block => ({ ...block.commit, eventId: block.eventId })) }));
    } catch { /* The commitments already precede every release; a missing settlement row is the crash bound, not a gap. */ }
    if (verdict !== "mismatch") return;
    this.mismatch = true;
    try {
      this.input.record(liveTextMismatchMeta({ headerEventId: this.input.headerEventId, outcomeEventId: settlement.outcomeEventId,
        ordinals: blocks.filter(block => !block.prefix).map(block => block.commit.ordinal) }));
    } catch { /* The settlement row above already carries the verdict; the person is still told at the end line. */ }
  }

  /** Running digest of the raw provider text of one block; a trailing high surrogate waits for its pair. */
  private digest(ordinal: number, text: string): void {
    const state = this.digests.get(ordinal) ?? { hash: createHash("sha256"), bytes: 0, carry: "" };
    this.digests.set(ordinal, state);
    let joined = state.carry + text;
    state.carry = "";
    if (/[\uD800-\uDBFF]$/.test(joined)) { state.carry = joined.slice(-1); joined = joined.slice(0, -1); }
    const bytes = Buffer.from(joined);
    state.hash.update(bytes);
    state.bytes += bytes.length;
    this.dirty.add(ordinal);
  }

  /** Write the commitment, then release the text it covers in one piece. A refused write releases nothing more. */
  private flush(now: number): void {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.pending === "") return;
    const blocks = [...this.dirty].map(ordinal => {
      const state = this.digests.get(ordinal)!;
      return { ordinal, bytes: state.bytes, sha256: state.hash.copy().digest("hex") };
    });
    const text = this.pending;
    this.pending = ""; this.dirty.clear();
    try { this.nextFlushAt = now + liveTextPauseMs(this.input.record(liveTextCommittedMeta(this.input.headerEventId, blocks)).seq); }
    catch { this.truncated = true; return; }
    for (const block of blocks) this.committed.set(block.ordinal, block);
    this.release(text);
  }

  private release(text: string): void {
    if (this.truncated) return;
    // Hold back an ending that may still become the credential, across chunk and block boundaries.
    // Reasoning, arguments and tool payloads never enter the presentation channel.
    // Scrub the displayed representation, so removing a control character
    // cannot join two apparently harmless fragments into a credential.
    this.buffer += this.clean(text);
    const secret = this.secret;
    if (secret) this.buffer = this.buffer.split(secret).join("<redacted>".includes(secret) ? "" : "<redacted>");
    let safeLength = this.buffer.length - this.unfinishedSecret();
    if (safeLength > 0 && /[\uD800-\uDBFF]/.test(this.buffer[safeLength - 1]!)) safeLength--;
    this.emit(this.buffer.slice(0, safeLength));
    this.buffer = this.buffer.slice(safeLength);
  }

  /** The length of the longest ending of the buffer that begins the credential; 0 when none does. */
  private unfinishedSecret(): number {
    let length = Math.max(0, Math.min(this.secret.length - 1, this.buffer.length));
    while (length > 0 && !this.buffer.endsWith(this.secret.slice(0, length))) length -= 1;
    return length;
  }

  finish(): void {
    if (this.stopped) return;
    // Text received after the last flush has no commitment, so it is not shown; the end line then says truncated.
    clearTimeout(this.timer);
    const uncommitted = this.pending !== "";
    this.pending = "";
    if (this.secret) this.buffer = this.buffer.split(this.secret).join("<redacted>".includes(this.secret) ? "" : "<redacted>");
    this.emit(this.buffer); this.buffer = ""; this.stopped = true;
    this.notify({ kind: "end", truncated: this.truncated || uncommitted, ...(this.mismatch ? { mismatch: true as const } : {}),
      ...(this.failed ? { failed: true as const } : {}) });
  }

  private emit(text: string): void {
    if (!text || this.truncated) return;
    if (this.delivered >= 1024 * 1024) { this.truncated = true; return; }
    // Terminal control sequences are not model output the terminal may execute.
    const bytes = Buffer.from(text);
    const remaining = 1024 * 1024 - this.delivered;
    if (bytes.length > remaining) this.truncated = true;
    let cut = Math.min(bytes.length, remaining);
    while (cut > 0 && cut < bytes.length && (bytes[cut]! & 0xc0) === 0x80) cut--;
    const bounded = bytes.subarray(0, cut).toString("utf8");
    this.delivered += cut;
    if (bounded) this.notify({ kind: "text", text: bounded });
  }

  private clean(text: string): string { return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""); }

  private notify(event: { kind: "text"; text: string } | { kind: "thinking" } | { kind: "end"; truncated: boolean; mismatch?: true; failed?: true }): void {
    try { this.input.notify?.({ ...event, sessionId: this.input.sessionId, headerEventId: this.input.headerEventId, trust: "provisional" }); }
    catch { /* A failed presentation sink cannot change execution or its signed outcome. */ }
  }
}
