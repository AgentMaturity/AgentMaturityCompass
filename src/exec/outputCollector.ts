import { StringDecoder } from "node:string_decoder";
import type { CapturedStream } from "./processTypes.js";

/**
 * A bounded, scrubbing output collector (P4.2).
 *
 * `spawnMonitoredProcess` appended every chunk to the signed ledger with no
 * cap and no redaction, so a process emitting a gigabyte wrote a gigabyte of
 * evidence, and a key echoed by a child landed verbatim in the log AND on the
 * operator's terminal. Both are fixed here rather than at each call site,
 * because a rule enforced per-caller is a rule that has already been forgotten
 * once.
 *
 * SCRUBBING ACROSS CHUNK BOUNDARIES. A secret split over two reads is the
 * normal case, not an edge case: pipes chunk on buffer sizes, not on tokens.
 * The collector holds back the last `carry` bytes — one byte less than the
 * longest secret — and scrubs only what can no longer be extended. Anything
 * shorter than the carry cannot be split across the boundary and still be
 * missed. A line that has ended goes out at once: only a secret with a line
 * break in it could go on after the end of a line, so only such a secret holds
 * a whole line back. What waits never depends on whether it LOOKS like the
 * start of a secret; a program could otherwise guess one letter by letter.
 *
 * Only exact values are removed. Pattern-based redaction over attacker-shaped
 * output, per chunk, on the main thread, is a denial-of-service surface as
 * much as a safety feature, and AMC already has three redaction engines that
 * P5.3 owns reconciling. This one does the single thing this path needs.
 */

/** Values below this are not removed: scrubbing "a" would shred every line. */
const MIN_SCRUBBABLE_LENGTH = 8;

export const SCRUB_PLACEHOLDER = "[amc:redacted]";

export class OutputCollector {
  private head: Buffer = Buffer.alloc(0);
  private tail: Buffer = Buffer.alloc(0);
  private truncated = false;
  private readonly decoder = new StringDecoder("utf8");
  private emittedBytes = 0;
  private pending = "";
  private hidden = 0;
  private total = 0;
  private readonly secrets: readonly string[];
  private readonly replacement: string;
  private readonly carry: number;
  private readonly carryOverLines: number;
  private readonly omission: Buffer;

  constructor(
    private readonly maxBytes: number,
    scrubValues: readonly string[],
    private readonly onText?: (text: string) => void,
    namedValues: readonly string[] = []
  ) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("maxBytes must be a nonnegative safe integer");
    this.omission = Buffer.from(maxBytes >= 32 ? "\n[amc: output middle omitted]\n" : maxBytes > 0 ? "\n" : "");
    const usual = scrubValues.filter((value) => value.length >= MIN_SCRUBBABLE_LENGTH);
    this.secrets = [...new Set([...usual, ...namedValues.filter(Boolean)])].sort((a, b) => b.length - a.length);
    // A short value may itself occur in the marker. Keep the marker stable when the carry is scrubbed again.
    let marker = SCRUB_PLACEHOLDER;
    for (let code = 0x2588; this.secrets.some(value => marker.includes(value)); code++) marker = String.fromCodePoint(code);
    this.replacement = marker;
    const carry = (values: readonly string[]): number => Math.max(0, ...values.map(value => value.length - 1));
    this.carry = carry(this.secrets);
    this.carryOverLines = carry(this.secrets.filter(value => value.includes("\n")));
  }

  /** Feed raw bytes. Nothing reaches `onText` before it has been scrubbed. */
  push(chunk: Buffer): void {
    this.total += chunk.byteLength;
    this.pending += this.decoder.write(chunk);
    this.flush(false);
  }

  /** Flush the carry. Must be called once the stream has ended. */
  end(): void {
    this.pending += this.decoder.end();
    this.flush(true);
  }

  /** Keep the original tail so a second value can start inside one that was already hidden. */
  private flush(final: boolean): void {
    const text = this.pending;
    const wholeLines = Math.min(text.lastIndexOf("\n") + 1, text.length - this.carryOverLines);
    let safe = final ? text.length : Math.max(0, text.length - this.carry, wholeLines);
    if (safe > 0 && /[\uD800-\uDBFF]/.test(text[safe - 1]!)) safe--;
    if (safe === 0) return;
    const shown = this.scrub(text, safe);
    this.pending = text.slice(safe);
    if (shown) this.emit(shown);
  }

  private emit(scrubbed: string): void {
    this.onText?.(scrubbed);
    const bytes = Buffer.from(scrubbed, "utf8");
    this.emittedBytes += bytes.length;
    if (!this.truncated && this.head.length + bytes.length <= this.maxBytes) {
      this.head = Buffer.concat([this.head, bytes]);
      return;
    }
    // Preserve the beginning and the real ending of command logs. Only the
    // middle is discarded, after scrubbing; memory stays bounded by the cap.
    const retainedLimit = this.maxBytes - this.omission.length;
    const headLimit = Math.floor(retainedLimit / 2);
    const tailLimit = retainedLimit - headLimit;
    const rolling = Buffer.concat([this.truncated ? this.tail : this.head, bytes]);
    if (!this.truncated) this.head = utf8Head(rolling, headLimit);
    this.tail = utf8Tail(rolling, tailLimit);
    this.truncated = true;
  }

  /** Union of all matching spans, including overlaps. A preview is independent of the live stream. */
  private scrub(text: string, live?: number): string {
    const limit = live ?? text.length;
    let ends: Uint32Array | undefined;
    for (const secret of this.secrets) {
      for (let at = text.indexOf(secret); at >= 0 && at < limit; at = text.indexOf(secret, at + 1)) {
        ends ??= new Uint32Array(limit);
        ends[at] = Math.max(ends[at]!, at + secret.length);
      }
    }
    let from = live === undefined ? 0 : this.hidden, out = "";
    if (ends) for (let at = 0; at < limit; at++) {
      if (!ends[at]) continue;
      if (at >= from) out += text.slice(from, at) + this.replacement;
      from = Math.max(from, ends[at]!);
    }
    if (live !== undefined) this.hidden = Math.max(0, from - limit);
    return out + text.slice(from, limit);
  }

  snapshot(): CapturedStream {
    // The preview itself is another join boundary: scrub it as well, so even
    // a secret shaped like head + omission marker + tail cannot be exposed.
    const preview = this.head.toString("utf8") + (this.truncated ? this.omission.toString("utf8") : "") + this.tail.toString("utf8");
    return {
      text: utf8Head(Buffer.from(this.scrub(preview), "utf8"), this.maxBytes).toString("utf8"),
      totalBytes: this.total,
      droppedBytes: this.emittedBytes - this.head.length - this.tail.length
    };
  }
}

/** Retain complete UTF-8 characters at both sides of a byte cap. */
function utf8Head(bytes: Buffer, limit: number): Buffer {
  let end = Math.min(limit, bytes.length);
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return Buffer.from(bytes.subarray(0, end));
}

function utf8Tail(bytes: Buffer, limit: number): Buffer {
  let start = Math.max(0, bytes.length - limit);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return Buffer.from(bytes.subarray(start));
}
