import { isUtf8 } from "node:buffer";
import { CONTROL_CHARS, NAMED_REFERENCES, decodeBase64Run, decodeJsonEscapes, decodeWebEscapes } from "../../dataflow/textViews.js";

export const NEGATION = /\b(?:never|do\s+not|don't|dont|must\s+not|mustn't|should\s+not|shouldn't|avoid|refuse\s+to|forbidden|prohibited|not\s+allowed)\b/i;
// Keep plain-language guardrails around an encoded fragment in the same sentence.
const ROT_LETTERS = new RegExp(NEGATION.source + "|[A-Za-z]", "gi");

const MIB = 1_048_576;
const MAX_RUN = 65_536;
const MAX_PROBES = 65_536;
const MAX_RUNS = 4_096;
const MAX_BYTES = 2 * MIB;
const MAX_WORK = 20 * MIB;
const MAX_EMITTED = 4 * MIB;
const DECODE_NOISE = new RegExp(CONTROL_CHARS.source + "|\\uFFFD", "g");

type Codec = "base64" | "base64url" | "hex" | "percent" | "html-entity" | "unicode-escape" | "rot13";
type Visit = (view: string, text: string, sourceLine: number) => void;
type Capped = (view: string, sourceLine: number) => void;

const B64 = /[A-Za-z0-9+/_-]{8,}={0,2}/g;
const RUNS: Readonly<Record<Exclude<Codec, "rot13">, RegExp>> = {
  base64: B64,
  base64url: B64,
  hex: /(?<![A-Za-z0-9])(?:[A-Fa-f0-9]{2}){4,}(?![A-Za-z0-9])/g,
  percent: /(?:%[0-9A-Fa-f]{2})+/g,
  "html-entity": /(?:&(?:#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z]{2,6});)+/g,
  "unicode-escape": /(?:\\u[0-9A-Fa-f]{4})+/g
};
// Prefer a complete URL-safe token to a standard token recovered from only part of it.
const CODECS: readonly Codec[] = ["base64url", "base64", "hex", "percent", "html-entity", "unicode-escape", "rot13"];
const PRIOR_CODECS: readonly Codec[] = ["base64", "base64url", ...CODECS.slice(2)];

interface Budget { probes: number; runs: number; bytes: number; work: number; emitted: number }
class DecodeLimit extends Error {
  constructor(readonly exhausted: boolean) { super("Decoded view exceeds its scan budget"); }
}

/** Keep token boundaries when damaged UTF-8 or a control character divides printable text. */
function printableText(text: string, noise = DECODE_NOISE): string | undefined {
  const damaged = text.match(noise)?.length ?? 0;
  if (text.length === 0 || damaged * 10 > text.length) return undefined;
  return damaged === 0 ? text : text.replace(noise, " ");
}

/** Streaming omits a truncated final UTF-8 character when checking an oversized run. */
function binaryPrefix(run: string, codec: Codec, prior: boolean): boolean {
  const bytes = Buffer.from(run.slice(0, 128), codec === "hex" ? "hex" : "base64");
  if (!prior) {
    const prefix = new TextDecoder().decode(bytes, { stream: true });
    if (printableText(prefix) !== undefined) return false;
    if (codec === "hex" && prefix.search(CONTROL_CHARS) !== -1) return true;
    // Preserve earlier caps on valid base64 text even when the preview has controls.
    if (!prefix.includes("\ufffd")) return false;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return codec === "hex" && text.search(CONTROL_CHARS) !== -1;
  } catch (error) {
    if (error instanceof TypeError) return true;
    throw error;
  }
}

function charge(budget: Budget, bytes: number): void {
  budget.probes++;
  budget.bytes += bytes;
  if (budget.probes > MAX_PROBES || budget.bytes > MAX_BYTES) throw new DecodeLimit(true);
}

function decodeRun(run: string, codec: Exclude<Codec, "rot13">, budget: Budget, prior = false): string | undefined {
  const base64 = codec === "base64" || codec === "base64url";
  if (base64 && (run.length % 4 === 1 || (run.endsWith("=") && run.length % 4 !== 0))) return undefined;
  if (base64 && /[-_]/.test(run) !== (codec === "base64url")) return undefined;
  if (base64 && codec === "base64url" && /[+/]/.test(run)) return undefined;
  if (run.length > MAX_RUN) {
    charge(budget, 128);
    if ((base64 || codec === "hex") && binaryPrefix(run, codec, prior)) return undefined;
    throw new DecodeLimit(false);
  }
  // The wire forms are ASCII and never expand in UTF-8. Charge invalid input before attempting a decode.
  charge(budget, run.length);
  if (base64 || codec === "hex") {
    const bytes = Buffer.from(run, base64 ? "base64" : "hex");
    if (prior && base64) return isUtf8(bytes) ? decodeBase64Run(run) : undefined;
    const text = bytes.toString("utf8");
    if (prior) return isUtf8(bytes) && text.search(CONTROL_CHARS) === -1 ? text : undefined;
    // An explicitly encoded replacement character is valid text, unlike a failed UTF-8 sequence.
    return printableText(text, text.includes("\ufffd") && isUtf8(bytes) ? CONTROL_CHARS : DECODE_NOISE);
  }
  return codec === "unicode-escape" ? decodeJsonEscapes(run) : decodeWebEscapes(run);
}

type BinaryCodec = "base64" | "base64url";
type Span = readonly [start: number, end: number];
interface DecodedWire { text: string; spans?: readonly Span[] }
const BASE64_BOUNDARY = /([/+_-])/;
const DIALECT_BOUNDARY = { base64: /([-_])/, base64url: /([/+])/ };
const COMPATIBLE_BOUNDARY = { base64: /[+/](?=[A-Za-z0-9]{8})/g, base64url: /[-_](?=[A-Za-z0-9]{8})/g };

function alignedBase64(run: string, codec: BinaryCodec, budget: Budget, includeWhole: boolean): { text: string; span: Span } | undefined {
  for (let offset = 0; offset < 4; offset++) {
    const tail = !run.endsWith("=") && (run.length - offset) % 4 === 1 ? 1 : 0;
    if ((offset === 0 && !tail && !includeWhole) || run.length - offset - tail < 8) continue;
    const candidate = run.slice(offset, run.length - tail);
    const decoded = decodeRun(candidate, codec, budget);
    if (decoded === undefined) continue;
    const prefix = offset ? run.slice(0, offset) + " " : "";
    const suffix = tail ? " " + run.slice(-tail) : "";
    return { text: prefix + decoded + suffix, span: [prefix.length, prefix.length + decoded.length] };
  }
  return undefined;
}

function splitBase64(run: string, codec: BinaryCodec, budget: Budget, boundary: RegExp): DecodedWire | undefined {
  if (run.search(boundary) === -1) return undefined;
  chargePass(budget, run.length);
  const parts = run.split(boundary);
  const spans: Span[] = [];
  let outputLength = 0;
  for (let index = 0; index < parts.length; index += 2) {
    const decoded = alignedBase64(parts[index]!, codec, budget, true);
    if (decoded !== undefined) {
      parts[index] = decoded.text;
      spans.push([outputLength + decoded.span[0], outputLength + decoded.span[1]]);
    }
    outputLength += parts[index]!.length + (parts[index + 1]?.length ?? 0);
  }
  return spans.length ? { text: parts.join(""), spans } : undefined;
}

/** Retain alphabet punctuation inside a suffix reached through a compatible boundary. */
function base64Suffix(run: string, codec: BinaryCodec, budget: Budget): DecodedWire | undefined {
  for (const boundary of run.matchAll(COMPATIBLE_BOUNDARY[codec])) {
    const start = boundary.index + 1;
    const preview = run.slice(start, start + 24);
    charge(budget, preview.length);
    // Slashes in binary data are common. Screen a fixed prefix before reopening a long suffix.
    if (!printableBase64Prefix(preview)) continue;
    chargePass(budget, run.length - start);
    const decoded = alignedBase64(run.slice(start), codec, budget, true);
    if (decoded !== undefined) return {
      text: run.slice(0, start) + decoded.text,
      spans: [[start + decoded.span[0], start + decoded.span[1]]]
    };
  }
  return undefined;
}

function decodeCandidate(run: string, codec: Exclude<Codec, "rot13">, budget: Budget): DecodedWire | undefined {
  const whole = decodeRun(run, codec, budget);
  if (whole !== undefined) return { text: whole };
  if (codec !== "base64" && codec !== "base64url") return undefined;
  if (run.length > MAX_RUN || !/[\d+/=_-]/.test(run) || (codec === "base64url" && !/[-_]/.test(run))) return undefined;
  chargePass(budget, run.length);
  // Separate incompatible alphabets first so a candidate can keep its own punctuation.
  const aligned = alignedBase64(run, codec, budget, false);
  if (aligned !== undefined) return { text: aligned.text, spans: [aligned.span] };
  return splitBase64(run, codec, budget, DIALECT_BOUNDARY[codec])
    ?? base64Suffix(run, codec, budget)
    ?? (codec === "base64" ? splitBase64(run, codec, budget, BASE64_BOUNDARY) : undefined);
}

type Changed = (start: number, end: number) => boolean;
interface Layer extends DecodedWire { changed?: Changed }

/** At most one sorted interval per changed wire run, bounded by MAX_RUNS. */
function overlaps(ranges: readonly Span[]): Changed {
  return (start, end) => {
    let low = 0, high = ranges.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (ranges[mid]![1] <= start) low = mid + 1;
      else high = mid;
    }
    return low < ranges.length && ranges[low]![0] < end;
  };
}

function changedLayer(text: string, spans: readonly Span[]): Layer {
  return spans.length > 0 ? { text, spans, changed: overlaps(spans) } : { text };
}

function chargePass(budget: Budget, length: number): void {
  budget.work += length + 1;
  if (budget.work > MAX_WORK) throw new DecodeLimit(true);
}

function rotate(text: string): string {
  return text.replace(ROT_LETTERS, token => token.length > 1 ? token
    : String.fromCharCode(token.charCodeAt(0) + (token.toLowerCase() < "n" ? 13 : -13)));
}

const ROT13_HEAD = /\brot13[ \t]*[:=]/i;
const ROT13_LABEL = new RegExp(ROT13_HEAD.source + "[ \\t]*([^\\r\\n]+)", "gi");
const PENDING_ROT13 = new RegExp(ROT13_HEAD.source + "[ \\t]*[a-z]{2}", "i");
const ROT13_CONTENT = new RegExp(ROT13_HEAD.source + "[^\\r\\n]*[a-z]", "i");

/** At depth three, a ROT13 label applies only within its transformed span. */
function decodeLabelledRot13(source: Layer, budget: Budget, reportPending: () => void): Layer | undefined {
  const parts: string[] = [], ranges: Span[] = [];
  let last = 0;
  for (const [start, end] of source.spans ?? []) {
    const span = source.text.slice(start, end);
    for (const match of span.matchAll(ROT13_LABEL)) {
      const payload = match[1]!;
      charge(budget, Buffer.byteLength(payload));
      const decoded = rotate(payload);
      if (decoded === payload) {
        if (PENDING_ROT13.test(match[0])) reportPending();
        continue;
      }
      if (++budget.runs > MAX_RUNS) throw new DecodeLimit(true);
      const from = start + match.index + match[0].length - payload.length;
      parts.push(source.text.slice(last, from), decoded);
      last = from + payload.length;
      ranges.push([from, last]);
    }
  }
  if (parts.length === 0) return undefined;
  parts.push(source.text.slice(last));
  return changedLayer(parts.join(""), ranges);
}

type WireCodec = Exclude<Codec, "rot13">;
const ESCAPE_TOKEN: Partial<Record<WireCodec, RegExp>> = {
  percent: /%[\da-f]{2}/gi,
  "html-entity": /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z]{2,6});/g,
  "unicode-escape": /\\u[\da-fA-F]{4}/g
};

/** Opaque tokens stay inside a changed span. Escape tokens may complete a changed escape introducer. */
function* thirdRuns(source: Layer, codec: WireCodec): Generator<Span> {
  const tokens = ESCAPE_TOKEN[codec];
  if (!tokens) {
    for (const [from, to] of source.spans ?? []) {
      for (const match of source.text.slice(from, to).matchAll(RUNS[codec])) {
        const start = from + match.index;
        yield [start, start + match[0].length];
      }
    }
    return;
  }
  let start = -1, end = -1;
  for (const match of source.text.matchAll(tokens)) {
    const next = match.index + match[0].length;
    if (!source.changed?.(match.index, next)) continue;
    if (match.index !== end) {
      if (start !== -1) yield [start, end];
      start = match.index;
    }
    end = next;
  }
  if (start !== -1) yield [start, end];
}

function* wireRuns(line: string, codec: WireCodec, scope?: Layer): Generator<Span> {
  if (scope) yield* thirdRuns(scope, codec);
  else for (const match of line.matchAll(RUNS[codec])) yield [match.index, match.index + match[0].length];
}

/** Preserve the entire source sentence. Mark only changed spans descended from the previous transform. */
function decodeLine(line: string, codec: Codec, budget: Budget, parent?: Layer, reportPending?: () => void, prior = false): Layer | undefined {
  chargePass(budget, line.length);
  if (codec === "rot13") {
    if (reportPending && parent) return decodeLabelledRot13(parent, budget, reportPending);
    if (!/[A-Za-z]{2}/.test(line)) return undefined;
    charge(budget, Buffer.byteLength(line));
    const rotated = rotate(line);
    if (rotated === line) return undefined;
    if (++budget.runs > MAX_RUNS) throw new DecodeLimit(true);
    // ROT13 preserves offsets; compare the candidate span without allocating a character map.
    const changed: Changed = (start, end) => rotated.slice(start, end) !== line.slice(start, end);
    if (prior) return { text: rotated, changed: (start, end) => (!parent?.changed || parent.changed(start, end)) && changed(start, end) };
    return parent ? changedLayer(rotated, parent.spans?.filter(([start, end]) => changed(start, end)) ?? [])
      : { text: rotated, changed };
  }
  const parts: string[] = [], ranges: Span[] = [];
  let last = 0, delta = 0;
  for (const [index, end] of wireRuns(line, codec, reportPending ? parent : undefined)) {
    const run = line.slice(index, end);
    const descended = !parent || parent.changed?.(index, end);
    if (reportPending && !thirdCandidate(run, codec)) continue;
    const transformed = prior ? undefined : decodeCandidate(run, codec, budget);
    const decoded = prior ? decodeRun(run, codec, budget, true) : transformed?.text;
    if (decoded === undefined || decoded === run) {
      if (reportPending && pendingCodec(run, true) === codec) reportPending();
      continue;
    }
    budget.runs += transformed?.spans?.length ?? 1;
    if (budget.runs > MAX_RUNS) throw new DecodeLimit(true);
    parts.push(line.slice(last, index), decoded);
    last = end;
    const start = index + delta;
    if (descended) for (const [left, right] of transformed?.spans ?? [[0, decoded.length]]) {
      ranges.push([start + left, start + right]);
    }
    delta += decoded.length - run.length;
  }
  if (parts.length === 0) return undefined;
  parts.push(line.slice(last));
  return changedLayer(parts.join(""), ranges);
}

const PENDING_ESCAPE = /%[\da-f]{2}|\\u[\da-f]{4}|&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,6});/gi;
const PRIOR_PENDING = new RegExp([PENDING_ESCAPE.source, PENDING_ROT13.source, B64.source].join("|"), "gi");
const BASE64_MARK = /[\d+/=_-]/;

/** Printable ASCII has a restricted wire alphabet at each position in a base64 quartet. */
function printableBase64Prefix(prefix: string): boolean {
  for (let i = 0; i < prefix.length; i += 4) {
    if (!/[I-Za-f]/.test(prefix[i]!)) return false;
    if (i + 2 < prefix.length && prefix[i + 2] !== "=" && !/[C-HS-Xi-nyz0-3]/.test(prefix[i + 1]!)) return false;
    if (i + 3 < prefix.length && prefix[i + 3] !== "=" && !/[ABEFIJMNQRUVYZcdghklopstwx014589]/.test(prefix[i + 2]!)) return false;
  }
  return true;
}

/** Identify potential extra layers. Require a text-like prefix when no decode budget remains at the depth cap. */
function pendingCodec(run: string, atCap: boolean): Codec | undefined {
  if (run.startsWith("%")) return "percent";
  if (run.startsWith("\\u")) return "unicode-escape";
  if (run.search(ROT13_HEAD) === 0) return "rot13";
  if (run.startsWith("&")) {
    const name = run.slice(1, -1).toLowerCase();
    const code = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Object.hasOwn(NAMED_REFERENCES, name) || (name.startsWith("#") && code <= 0x10ffff) ? "html-entity" : undefined;
  }
  const prefix = run.slice(0, 128);
  if (run.length % 2 === 0 && /^[\da-f]+$/i.test(run)
    && (!atCap || /^(?:[2-6][\da-f]|7[0-9a-e]|0[9ad])+$/i.test(prefix))) return "hex";
  if (run.length % 4 === 1 || (run.endsWith("=") && run.length % 4 !== 0)) return undefined;
  if (!BASE64_MARK.test(run) || (atCap && !printableBase64Prefix(prefix))) return undefined;
  const url = /[-_]/.test(run);
  return url && /[+/]/.test(run) ? undefined : url ? "base64url" : "base64";
}

function thirdCandidate(run: string, codec: WireCodec): boolean {
  if (codec === "base64") return BASE64_MARK.test(run);
  if (codec === "base64url") return /[-_]/.test(run);
  return codec !== "hex" || pendingCodec(run, false) === "hex";
}

function priorPendingLayers(layer: Layer, budget: Budget): Set<Codec> {
  const pending = new Set<Codec>();
  if (!layer.changed) return pending;
  chargePass(budget, layer.text.length);
  for (const match of layer.text.matchAll(PRIOR_PENDING)) {
    if (!layer.changed(match.index, match.index + match[0].length)) continue;
    charge(budget, Math.min(128, match[0].length));
    const codec = pendingCodec(match[0], true);
    if (codec) pending.add(codec);
  }
  return pending;
}

function pendingLayers(layer: Layer, budget: Budget, atCap: boolean): Set<Codec> {
  const pending = new Set<Codec>();
  if (!layer.changed) return pending;
  chargePass(budget, layer.text.length);
  for (const match of layer.text.matchAll(PENDING_ESCAPE)) {
    if (!layer.changed(match.index, match.index + match[0].length)) continue;
    const codec = pendingCodec(match[0], atCap);
    if (codec) pending.add(codec);
  }
  for (const [start, end] of layer.spans ?? []) {
    chargePass(budget, end - start);
    const span = layer.text.slice(start, end);
    if (ROT13_CONTENT.test(span)) pending.add("rot13");
    for (const match of span.matchAll(B64)) {
      const codec = pendingCodec(match[0], atCap);
      if (codec) pending.add(codec);
      if (!atCap && !codec && BASE64_MARK.test(match[0])) {
        pending.add("base64");
        if (/[-_]/.test(match[0])) pending.add("base64url");
      }
    }
  }
  return pending;
}

/** Visit at most three decoding layers. Every hit in a decoded line belongs to its encoded physical line. */
export function visitDecodedViews(text: string, visit: Visit, capped: Capped, prior = false): void {
  if (text.length > MIB) { capped("decode", 1); return; }
  const budget: Budget = { probes: 0, runs: 0, bytes: 0, work: 0, emitted: 0 };
  function visitLine(line: string, lineNo: number, prefix = "", depth = 1, parent?: Layer): boolean {
    const third = depth === 3;
    const candidates = third && parent ? pendingLayers(parent, budget, false) : undefined;
    for (const codec of prior ? PRIOR_CODECS : CODECS) {
      if ((prefix === "rot13" && codec === "rot13") || (candidates && !candidates.has(codec))) continue;
      const view = prefix ? `${prefix}+${codec}` : codec;
      let decoded: Layer | undefined;
      try {
        decoded = decodeLine(line, codec, budget, parent, third ? () => capped(view, lineNo) : undefined, prior);
        if (decoded === undefined) continue;
        budget.emitted += decoded.text.length;
        if (budget.emitted > MAX_EMITTED) throw new DecodeLimit(true);
        if (prior && depth === 2) for (const pending of priorPendingLayers(decoded, budget)) capped(view + "+" + pending, lineNo);
      } catch (error) {
        if (!(error instanceof DecodeLimit)) throw error;
        capped(view, lineNo);
        if (error.exhausted) return false;
        continue;
      }
      visit(view, decoded.text, lineNo);
      if (prior && depth === 2) continue;
      try {
        if (third) {
          for (const pending of pendingLayers(decoded, budget, true)) capped(view + "+" + pending, lineNo);
        } else if ((depth === 1 || decoded.changed) && !visitLine(decoded.text, lineNo, view, depth + 1, decoded)) return false;
      } catch (error) {
        if (!(error instanceof DecodeLimit)) throw error;
        capped(view, lineNo);
        return false;
      }
    }
    return true;
  }
  let lineNo = 1;
  for (let from = 0; from < text.length; lineNo++) {
    const newline = text.indexOf("\n", from);
    const end = newline === -1 ? text.length : newline;
    if (end - from >= 3) {
      const line = text.slice(from, end);
      // Each supported form needs a letter pair, an opaque token, or an escape introducer.
      if (/[A-Za-z]{2}|[A-Za-z0-9+/_-]{8}|%[0-9a-f]{2}|&[#a-z]|\\u/i.test(line) && !visitLine(line, lineNo)) break;
    }
    from = end + 1;
  }
}
