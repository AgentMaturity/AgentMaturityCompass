/**
 * OTLP/HTTP protobuf for traces: the bytes of an `ExportTraceServiceRequest` (opentelemetry-proto 1.x,
 * `opentelemetry/proto/collector/trace/v1/trace_service.proto`) decoded into the object the OTLP/JSON mapping gives, so
 * the receiver's one JSON path (limits, rows, projection) reads both encodings. Mapping: lowerCamelCase names, trace and
 * span ids as lowercase hex, 64-bit integers as decimal strings, enums as integers, other bytes as base64, a NaN or
 * infinite double as the string the JSON mapping uses, and a field that was not on the wire left out.
 *
 * Strict, because the bytes come from a source that reports about itself and no value may win silently: a malformed
 * varint, a length past the end of its message, a group or reserved wire type, a known field with the wrong wire type,
 * a string that is not UTF-8, a singular field sent twice and an AnyValue with two members are refused (400). A field
 * number this decoder does not know is skipped by its wire type, so a newer SDK still ingests. Depth (counted as the
 * receiver's limit walk counts the JSON image) and span count are bounded while decoding, so a small body cannot build
 * an unbounded object before the receiver's limits run (413). No dependency: AMC carries no protobuf library.
 */

/** Why a protobuf body was refused: 400 for malformed bytes, 413 for a limit, with the receiver's own reason text. */
export class OtlpProtobufError extends Error {
  constructor(readonly status: 400 | 413, message: string) {
    super(message);
  }
}

type Scalar = "string" | "hex" | "base64" | "enum" | "uint32" | "int64" | "bool" | "fixed64" | "fixed32" | "double";
interface MessageType { fields: Readonly<Record<number, Field>>; record?: true; oneof?: true }
interface Field { name: string; type: Scalar | (() => MessageType); repeated?: true }

const field = (name: string, type: Field["type"], repeated?: true): Field => (repeated ? { name, type, repeated } : { name, type });
const ANY_VALUE: MessageType = { oneof: true, fields: { 1: field("stringValue", "string"), 2: field("boolValue", "bool"), 3: field("intValue", "int64"),
  4: field("doubleValue", "double"), 5: field("arrayValue", () => ARRAY_VALUE), 6: field("kvlistValue", () => KEY_VALUE_LIST), 7: field("bytesValue", "base64") } };
const KEY_VALUE: MessageType = { fields: { 1: field("key", "string"), 2: field("value", () => ANY_VALUE) } };
const ARRAY_VALUE: MessageType = { fields: { 1: field("values", () => ANY_VALUE, true) } };
const KEY_VALUE_LIST: MessageType = { fields: { 1: field("values", () => KEY_VALUE, true) } };
const attributes = (n: number): Record<number, Field> => ({ [n]: field("attributes", () => KEY_VALUE, true), [n + 1]: field("droppedAttributesCount", "uint32") });
const RESOURCE: MessageType = { fields: { ...attributes(1) } };
const SCOPE: MessageType = { fields: { 1: field("name", "string"), 2: field("version", "string"), ...attributes(3) } };
const STATUS: MessageType = { fields: { 2: field("message", "string"), 3: field("code", "enum") } };
const EVENT: MessageType = { fields: { 1: field("timeUnixNano", "fixed64"), 2: field("name", "string"), ...attributes(3) } };
const LINK: MessageType = { fields: { 1: field("traceId", "hex"), 2: field("spanId", "hex"), 3: field("traceState", "string"), ...attributes(4),
  6: field("flags", "fixed32") } };
const SPAN: MessageType = { record: true, fields: { 1: field("traceId", "hex"), 2: field("spanId", "hex"), 3: field("traceState", "string"),
  4: field("parentSpanId", "hex"), 5: field("name", "string"), 6: field("kind", "enum"), 7: field("startTimeUnixNano", "fixed64"),
  8: field("endTimeUnixNano", "fixed64"), ...attributes(9), 11: field("events", () => EVENT, true), 12: field("droppedEventsCount", "uint32"),
  13: field("links", () => LINK, true), 14: field("droppedLinksCount", "uint32"), 15: field("status", () => STATUS), 16: field("flags", "fixed32") } };
const SCOPE_SPANS: MessageType = { fields: { 1: field("scope", () => SCOPE), 2: field("spans", () => SPAN, true), 3: field("schemaUrl", "string") } };
const RESOURCE_SPANS: MessageType = { fields: { 1: field("resource", () => RESOURCE), 2: field("scopeSpans", () => SCOPE_SPANS, true), 3: field("schemaUrl", "string") } };
const EXPORT_TRACE_REQUEST: MessageType = { fields: { 1: field("resourceSpans", () => RESOURCE_SPANS, true) } };

const VARINT = 0, FIXED64 = 1, LENGTH = 2, FIXED32 = 5;
const WIRE: Readonly<Record<Scalar, number>> = { string: LENGTH, hex: LENGTH, base64: LENGTH, enum: VARINT, uint32: VARINT, int64: VARINT, bool: VARINT,
  fixed64: FIXED64, double: FIXED64, fixed32: FIXED32 };
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const malformed = (why: string) => new OtlpProtobufError(400, why);

interface Limits { readonly depth: number; readonly records: number }
interface Reader { readonly bytes: Buffer; readonly limits: Limits; records: number }

/** One varint at `pos`: at most 10 bytes and 64 bits, within `end`. */
function varint(bytes: Buffer, pos: number, end: number): [bigint, number] {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    if (pos >= end) throw malformed("a varint runs past the end of its message");
    const byte = bytes[pos++]!;
    if (i === 9 && byte >= 0x80) throw malformed("a varint is longer than 10 bytes");
    if (i === 9 && byte > 1) throw malformed("a varint is larger than 64 bits");
    value |= BigInt(byte & 0x7f) << BigInt(7 * i);
    if (byte < 0x80) return [value, pos];
  }
  throw malformed("a varint is longer than 10 bytes");
}

/** The [start, end) of a length-delimited value whose length varint is at `pos`. */
function span(bytes: Buffer, pos: number, end: number): [number, number] {
  const [length, start] = varint(bytes, pos, end);
  if (length > BigInt(end - start)) throw malformed("a length runs past the end of its message");
  return [start, start + Number(length)];
}

/** The position after a value of wire type `wire` at `pos`; refuses groups and the reserved wire types. */
function skip(bytes: Buffer, wire: number, pos: number, end: number): number {
  if (wire === VARINT) return varint(bytes, pos, end)[1];
  if (wire === LENGTH) return span(bytes, pos, end)[1];
  const size = wire === FIXED64 ? 8 : wire === FIXED32 ? 4 : 0;
  if (size === 0) throw malformed(`wire type ${wire} is not accepted`);
  if (pos + size > end) throw malformed("a fixed-size value runs past the end of its message");
  return pos + size;
}

function scalar(reader: Reader, type: Scalar, pos: number, end: number): [unknown, number] {
  const { bytes } = reader;
  if (WIRE[type] === LENGTH) {
    const [start, stop] = span(bytes, pos, end);
    const raw = bytes.subarray(start, stop);
    if (type === "hex") return [raw.toString("hex"), stop];
    if (type === "base64") return [raw.toString("base64"), stop];
    try { return [utf8.decode(raw), stop]; } catch { throw malformed("a string is not valid UTF-8"); }
  }
  if (WIRE[type] === VARINT) {
    const [value, next] = varint(bytes, pos, end);
    // A negative enum arrives sign-extended to 64 bits; anything else wider than 32 bits would be truncated to another value.
    if (type === "enum" && BigInt.asIntN(32, value) !== BigInt.asIntN(64, value)) throw malformed("an enum is wider than 32 bits");
    if (type === "uint32" && value > 0xffffffffn) throw malformed("a uint32 is wider than 32 bits");
    const out = type === "int64" ? BigInt.asIntN(64, value).toString() : type === "bool" ? value !== 0n
      : type === "enum" ? Number(BigInt.asIntN(32, value)) : Number(BigInt.asUintN(32, value));
    return [out, next];
  }
  const next = skip(bytes, WIRE[type], pos, end);
  if (type === "fixed32") return [bytes.readUInt32LE(pos), next];
  if (type === "fixed64") return [bytes.readBigUInt64LE(pos).toString(), next];
  const double = bytes.readDoubleLE(pos);
  // The JSON mapping's strings for the values JSON has no number for; -0 is given as 0, which JSON cannot tell apart.
  return [Number.isNaN(double) ? "NaN" : double === Infinity ? "Infinity" : double === -Infinity ? "-Infinity" : double === 0 ? 0 : double, next];
}

const tooDeep = (limits: Limits) => new OtlpProtobufError(413, `nesting deeper than ${limits.depth}`);

/** The JSON image of one message in [start, end), whose object sits at `depth` (the request is 0; each object and array adds one). */
function message(reader: Reader, type: MessageType, start: number, end: number, depth: number): Record<string, unknown> {
  const { bytes, limits } = reader;
  if (type.record && ++reader.records > limits.records) throw new OtlpProtobufError(413, `more than ${limits.records} records`);
  const out: Record<string, unknown> = {};
  let pos = start;
  while (pos < end) {
    const [tag, afterTag] = varint(bytes, pos, end);
    const number = tag >> 3n, wire = Number(tag & 7n);
    if (number === 0n || number > 536_870_911n) throw malformed("a field number is invalid");
    const known = type.fields[Number(number)];
    if (!known) {
      pos = skip(bytes, wire, afterTag, end);
      continue;
    }
    const nested = typeof known.type === "function" ? known.type() : null;
    if (wire !== (nested ? LENGTH : WIRE[known.type as Scalar])) throw malformed(`field ${known.name} has the wrong wire type`);
    const valueDepth = depth + (known.repeated ? 2 : 1);
    if (valueDepth > limits.depth) throw tooDeep(limits);
    let value: unknown;
    if (nested) {
      const [from, to] = span(bytes, afterTag, end);
      value = message(reader, nested, from, to, valueDepth);
      pos = to;
    } else {
      [value, pos] = scalar(reader, known.type as Scalar, afterTag, end);
    }
    if (known.repeated) {
      // Appended in place: copying the list on every item would be quadratic in a body of many small values.
      const items = (out[known.name] ??= []) as unknown[];
      items.push(value);
    } else if (Object.hasOwn(out, known.name)) {
      throw malformed(`field ${known.name} may occur only once but occurs twice`);
    } else {
      out[known.name] = value;
    }
  }
  if (type.oneof && Object.keys(out).length > 1) throw malformed("an AnyValue has more than one member");
  return out;
}

/** The OTLP/JSON image of an ExportTraceServiceRequest's bytes; throws OtlpProtobufError (400 malformed, 413 over a limit). */
export function decodeOtlpTraceRequest(bytes: Buffer, limits: Limits): Record<string, unknown> {
  return message({ bytes, limits, records: 0 }, EXPORT_TRACE_REQUEST, 0, bytes.length, 0);
}

/** A google.rpc.Status carrying only `message` (field 2): OTLP clients must not rely on its code, so none is sent. */
export function encodeRpcStatus(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const length: number[] = [];
  for (let n = body.length; ; n >>>= 7) {
    if (n < 0x80) { length.push(n); break; }
    length.push((n & 0x7f) | 0x80);
  }
  return Buffer.concat([Buffer.from([0x12, ...length]), body]);
}
