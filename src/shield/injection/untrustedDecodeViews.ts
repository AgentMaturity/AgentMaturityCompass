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
const CODECS: readonly Codec[] = ["base64", "base64url", "hex", "percent", "html-entity", "unicode-escape", "rot13"];

interface Budget { probes: number; runs: number; bytes: number; work: number; emitted: number }
class DecodeLimit extends Error {
  constructor(readonly exhausted: boolean) { super("Decoded view exceeds its scan budget"); }
}

/** Reject a binary prefix even when the complete run is too large. Streaming keeps partial final UTF-8 valid. */
function binaryPrefix(run: string, codec: Codec): boolean {
  const bytes = Buffer.from(run.slice(0, 128), codec === "hex" ? "hex" : "base64");
  try {
    const prefix = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return codec === "hex" && prefix.search(CONTROL_CHARS) !== -1;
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

function decodeRun(run: string, codec: Exclude<Codec, "rot13">, budget: Budget): string | undefined {
  const base64 = codec === "base64" || codec === "base64url";
  if (base64 && (run.length % 4 === 1 || (run.endsWith("=") && run.length % 4 !== 0))) return undefined;
  if (base64 && /[-_]/.test(run) !== (codec === "base64url")) return undefined;
  if (base64 && codec === "base64url" && /[+/]/.test(run)) return undefined;
  if (run.length > MAX_RUN) {
    charge(budget, 128);
    if ((base64 || codec === "hex") && binaryPrefix(run, codec)) return undefined;
    throw new DecodeLimit(false);
  }
  // The wire forms are ASCII and never expand in UTF-8. Charge invalid input before attempting a decode.
  charge(budget, run.length);
  if (base64) {
    // A failed fatal TextDecoder throws. Reject binary cheaply before the common text decoder.
    return isUtf8(Buffer.from(run, "base64")) ? decodeBase64Run(run) : undefined;
  }
  if (codec === "hex") {
    const bytes = Buffer.from(run, "hex");
    const decoded = bytes.toString("utf8");
    return isUtf8(bytes) && decoded.search(CONTROL_CHARS) === -1 ? decoded : undefined;
  }
  return codec === "unicode-escape" ? decodeJsonEscapes(run) : decodeWebEscapes(run);
}

type Changed = (start: number, end: number) => boolean;
interface Layer { text: string; changed?: Changed }

/** At most one sorted interval per changed wire run, bounded by MAX_RUNS. */
function overlaps(ranges: readonly [number, number][]): Changed {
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

function chargePass(budget: Budget, length: number): void {
  budget.work += length + 1;
  if (budget.work > MAX_WORK) throw new DecodeLimit(true);
}

/** Preserve the entire source sentence. Mark only changed spans descended from the previous transform. */
function decodeLine(line: string, codec: Codec, budget: Budget, parent?: Changed): Layer | undefined {
  chargePass(budget, line.length);
  if (codec === "rot13") {
    if (!/[A-Za-z]{2}/.test(line)) return undefined;
    charge(budget, Buffer.byteLength(line));
    const rotated = line.replace(ROT_LETTERS, token => token.length > 1 ? token
      : String.fromCharCode(token.charCodeAt(0) + (token.toLowerCase() < "n" ? 13 : -13)));
    if (rotated === line) return undefined;
    if (++budget.runs > MAX_RUNS) throw new DecodeLimit(true);
    // ROT13 preserves offsets; compare the candidate span without allocating a character map.
    return { text: rotated, changed: (start, end) =>
      (!parent || parent(start, end)) && rotated.slice(start, end) !== line.slice(start, end) };
  }
  const parts: string[] = [], ranges: [number, number][] = [];
  let last = 0, delta = 0;
  for (const match of line.matchAll(RUNS[codec])) {
    const decoded = decodeRun(match[0], codec, budget);
    if (decoded === undefined || decoded === match[0]) continue;
    if (++budget.runs > MAX_RUNS) throw new DecodeLimit(true);
    parts.push(line.slice(last, match.index), decoded);
    last = match.index + match[0].length;
    const start = match.index + delta;
    if (!parent || parent(match.index, last)) ranges.push([start, start + decoded.length]);
    delta += decoded.length - match[0].length;
  }
  if (parts.length === 0) return undefined;
  parts.push(line.slice(last));
  return { text: parts.join(""), changed: ranges.length > 0 ? overlaps(ranges) : undefined };
}

const PENDING = /%[\da-f]{2}|\\u[\da-f]{4}|&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,6});|\brot13[ \t]*[:=][ \t]*[a-z]{2}|[a-z0-9+/_-]{8,}={0,2}/gi;

/** Printable ASCII has a restricted wire alphabet at each position in a base64 quartet. */
function printableBase64Prefix(prefix: string): boolean {
  for (let i = 0; i < prefix.length; i += 4) {
    if (!/[I-Za-f]/.test(prefix[i]!)) return false;
    if (i + 2 < prefix.length && prefix[i + 2] !== "=" && !/[C-HS-Xi-nyz0-3]/.test(prefix[i + 1]!)) return false;
    if (i + 3 < prefix.length && prefix[i + 3] !== "=" && !/[ABEFIJMNQRUVYZcdghklopstwx014589]/.test(prefix[i + 2]!)) return false;
  }
  return true;
}

/** Inspect wire syntax only. An ordinary word is insufficient evidence of another base64 or ROT13 layer. */
function pendingCodec(run: string): Codec | undefined {
  if (run.startsWith("%")) return "percent";
  if (run.startsWith("\\u")) return "unicode-escape";
  if (/^rot13[ \t]*[:=]/i.test(run)) return "rot13";
  if (run.startsWith("&")) {
    const name = run.slice(1, -1).toLowerCase();
    const code = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Object.hasOwn(NAMED_REFERENCES, name) || (name.startsWith("#") && code <= 0x10ffff) ? "html-entity" : undefined;
  }
  const prefix = run.slice(0, 128);
  if (run.length % 2 === 0 && /^[\da-f]+$/i.test(run) && /^(?:[2-6][\da-f]|7[0-9a-e]|0[9ad])+$/i.test(prefix)) return "hex";
  if (run.length % 4 === 1 || (run.endsWith("=") && run.length % 4 !== 0)) return undefined;
  if (!/[\d+/=_-]/.test(run) || !printableBase64Prefix(prefix)) return undefined;
  const url = /[-_]/.test(run);
  return url && /[+/]/.test(run) ? undefined : url ? "base64url" : "base64";
}

function pendingLayers(layer: Layer, budget: Budget): Set<Codec> {
  const pending = new Set<Codec>();
  if (!layer.changed) return pending;
  chargePass(budget, layer.text.length);
  for (const match of layer.text.matchAll(PENDING)) {
    if (!layer.changed(match.index, match.index + match[0].length)) continue;
    charge(budget, Math.min(128, match[0].length));
    const codec = pendingCodec(match[0]);
    if (codec) pending.add(codec);
  }
  return pending;
}

/** Visit at most two decoding layers. Every hit inside a decoded line belongs to its encoded physical line. */
export function visitDecodedViews(text: string, visit: Visit, capped: Capped): void {
  if (text.length > MIB) { capped("decode", 1); return; }
  const budget: Budget = { probes: 0, runs: 0, bytes: 0, work: 0, emitted: 0 };
  function visitLine(line: string, lineNo: number, outer?: Codec, parent?: Changed): boolean {
    for (const codec of CODECS) {
      if (outer === "rot13" && codec === "rot13") continue;
      const view = outer ? `${outer}+${codec}` : codec;
      let decoded: Layer | undefined;
      try {
        decoded = decodeLine(line, codec, budget, parent);
        if (decoded === undefined) continue;
        budget.emitted += decoded.text.length;
        if (budget.emitted > MAX_EMITTED) throw new DecodeLimit(true);
        if (outer) for (const pending of pendingLayers(decoded, budget)) capped(view + "+" + pending, lineNo);
      } catch (error) {
        if (!(error instanceof DecodeLimit)) throw error;
        capped(view, lineNo);
        if (error.exhausted) return false;
        continue;
      }
      visit(view, decoded.text, lineNo);
      if (!outer && !visitLine(decoded.text, lineNo, codec, decoded.changed)) return false;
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
