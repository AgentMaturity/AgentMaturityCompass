/**
 * OTLP/HTTP protobuf for traces (src/watch/otlpProtobuf.ts, src/watch/otlpReceiver.ts): an exporter set to
 * http/protobuf reaches AMC with no Collector. The decoder is strict and bounded, never runs before the lease and size checks, and
 * feeds the one JSON path, so the same span sent in either encoding is one row. Every answer to a protobuf request is
 * protobuf: an empty export response on success, a google.rpc.Status carrying the message otherwise.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { firstTraceReceipt } from "../src/watch/otlpFirstReceipt.js";
import * as otlpProtobuf from "../src/watch/otlpProtobuf.js";
import { handleOtlpHttp, isOtlpPath, OTLP_LIMITS } from "../src/watch/otlpReceiver.js";
import { writeTraceLease } from "../src/watch/otlpSetup.js";
import { listProjectedSpans, projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

let workspace = "";
let server: Server;
let base = "";
let agents = 0;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "amc-otlp-protobuf-"));
  process.env.AMC_VAULT_PASSPHRASE = "otlp-protobuf-test-passphrase";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureLeaseRevocationStore(workspace);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (isOtlpPath(url.pathname)) void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(workspace, { recursive: true, force: true });
});

// ---- A small OTLP protobuf encoder, from the canonical OTLP/JSON form (field numbers of opentelemetry-proto 1.x). ----
type J = Record<string, any>;
const varint = (input: bigint | number): number[] => {
  let value = BigInt.asUintN(64, BigInt(input));
  const out: number[] = [];
  do { const low = Number(value & 0x7fn); value >>= 7n; out.push(value ? low | 0x80 : low); } while (value);
  return out;
};
const tag = (field: number, wire: number) => varint((field << 3) | wire);
const bytes = (field: number, data: Buffer) => Buffer.from([...tag(field, 2), ...varint(data.length), ...data]);
const str = (field: number, text: string) => bytes(field, Buffer.from(text, "utf8"));
const vint = (field: number, value: bigint | number) => Buffer.from([...tag(field, 0), ...varint(value)]);
const fixed64 = (field: number, decimal: string) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(decimal)); return Buffer.concat([Buffer.from(tag(field, 1)), b]); };
const fixed32 = (field: number, value: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return Buffer.concat([Buffer.from(tag(field, 5)), b]); };
const double = (field: number, value: number) => { const b = Buffer.alloc(8); b.writeDoubleLE(value); return Buffer.concat([Buffer.from(tag(field, 1)), b]); };
const msg = (field: number, ...parts: Buffer[]) => bytes(field, Buffer.concat(parts));
const when = <T>(value: T | undefined, encode: (v: T) => Buffer | Buffer[]) => (value === undefined ? [] : ([] as Buffer[]).concat(encode(value)));

function anyValue(v: J): Buffer {
  if ("stringValue" in v) return str(1, v.stringValue);
  if ("boolValue" in v) return vint(2, v.boolValue ? 1 : 0);
  if ("intValue" in v) return vint(3, BigInt(v.intValue));
  if ("doubleValue" in v) return double(4, typeof v.doubleValue === "string" ? Number(v.doubleValue) : v.doubleValue);
  if ("arrayValue" in v) return msg(5, ...(v.arrayValue.values ?? []).map((item: J) => msg(1, anyValue(item))));
  if ("kvlistValue" in v) return msg(6, ...(v.kvlistValue.values ?? []).map((item: J) => msg(1, keyValue(item))));
  if ("bytesValue" in v) return bytes(7, Buffer.from(v.bytesValue, "base64"));
  return Buffer.alloc(0);
}
const keyValue = (kv: J) => Buffer.concat([str(1, kv.key), ...when(kv.value, (value: J) => msg(2, anyValue(value)))]);
const attrs = (field: number, list?: J[]) => (list ?? []).map((kv) => msg(field, keyValue(kv)));
const hex = (field: number, id: string) => bytes(field, Buffer.from(id, "hex"));
function spanBytes(s: J): Buffer {
  return Buffer.concat([...when(s.traceId, (v: string) => hex(1, v)), ...when(s.spanId, (v: string) => hex(2, v)), ...when(s.traceState, (v: string) => str(3, v)),
    ...when(s.parentSpanId, (v: string) => hex(4, v)), ...when(s.name, (v: string) => str(5, v)), ...when(s.kind, (v: number) => vint(6, v)),
    ...when(s.startTimeUnixNano, (v: string) => fixed64(7, v)), ...when(s.endTimeUnixNano, (v: string) => fixed64(8, v)), ...attrs(9, s.attributes),
    ...when(s.droppedAttributesCount, (v: number) => vint(10, v)),
    ...(s.events ?? []).map((e: J) => msg(11, ...when(e.timeUnixNano, (v: string) => fixed64(1, v)), ...when(e.name, (v: string) => str(2, v)), ...attrs(3, e.attributes))),
    ...(s.links ?? []).map((l: J) => msg(13, ...when(l.traceId, (v: string) => hex(1, v)), ...when(l.spanId, (v: string) => hex(2, v)), ...attrs(4, l.attributes),
      ...when(l.flags, (v: number) => fixed32(6, v)))),
    ...when(s.status, (st: J) => msg(15, ...when(st.message, (v: string) => str(2, v)), ...when(st.code, (v: number) => vint(3, v)))),
    ...when(s.flags, (v: number) => fixed32(16, v))]);
}
function encode(request: J): Buffer {
  return Buffer.concat((request.resourceSpans ?? []).map((rs: J) => msg(1,
    ...when(rs.resource, (r: J) => msg(1, ...attrs(1, r.attributes))),
    ...(rs.scopeSpans ?? []).map((ss: J) => msg(2, ...when(ss.scope, (sc: J) => msg(1, ...when(sc.name, (v: string) => str(1, v)), ...when(sc.version, (v: string) => str(2, v)))),
      ...(ss.spans ?? []).map((s: J) => msg(2, spanBytes(s))), ...when(ss.schemaUrl, (v: string) => str(3, v)))),
    ...when(rs.schemaUrl, (v: string) => str(3, v)))));
}
/** The message text of a google.rpc.Status body (field 2). */
function statusMessage(body: Buffer): string {
  expect(body[0]).toBe(0x12);
  let length = 0, shift = 0, pos = 1;
  for (;;) { const byte = body[pos++]!; length |= (byte & 0x7f) << shift; shift += 7; if (byte < 0x80) break; }
  expect(pos + length).toBe(body.length);
  return body.subarray(pos, pos + length).toString("utf8");
}

// ---- Harness ----
function grant(routes: string, rpm = 1000): { token: string; agentId: string } {
  const agentId = `protobuf-agent-${++agents}`;
  const { token } = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttl: "10m", scopes: "hook:observe",
    routes, models: "*", rpm, tpm: 1 });
  return { token, agentId };
}
const routeLease = (rpm?: number) => grant("/hooks/otlp", rpm);
const PROTOBUF = { "content-type": "application/x-protobuf" };
async function post(path: string, token: string | null, body: Buffer | string, headers: Record<string, string> = PROTOBUF) {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: { ...(token ? { "x-amc-lease": token } : {}), ...headers },
    body: typeof body === "string" ? body : new Uint8Array(body) });
  return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
}
async function refused(answer: Awaited<ReturnType<typeof post>>, status: number): Promise<string> {
  expect(answer.status).toBe(status);
  expect(answer.headers.get("content-type")).toBe("application/x-protobuf");
  return statusMessage(answer.body);
}
function rowsOf(agentId: string): Array<{ meta: Record<string, unknown>; body: string }> {
  const ledger = openLedger(workspace);
  try {
    return (ledger.db.prepare("SELECT meta_json, payload_inline FROM evidence_events WHERE json_extract(meta_json, '$.auditType') = 'OTLP_RECEIVED' AND json_extract(meta_json, '$.agentId') = ?")
      .all(agentId) as Array<{ meta_json: string; payload_inline: string }>).map((row) => ({ meta: JSON.parse(row.meta_json) as Record<string, unknown>, body: row.payload_inline }));
  } finally { ledger.close(); }
}

const attr = (key: string, value: J) => ({ key, value });
let spanSeq = 0;
/** One span in canonical OTLP/JSON form with its own ids. */
function span(extra: J = {}): J {
  const n = ++spanSeq;
  return { traceId: (0xabc000 + n).toString(16).padStart(32, "0"), spanId: (0xdef000 + n).toString(16).padStart(16, "0"), name: "pb.span", kind: 3,
    startTimeUnixNano: "1700000000000000000", endTimeUnixNano: "1700000000002000000",
    attributes: [attr("openinference.span.kind", { stringValue: "TOOL" }), attr("gen_ai.usage.input_tokens", { intValue: "12" }), attr("success", { boolValue: true })],
    status: { code: 1 }, ...extra };
}
const request = (...spans: J[]): J => ({ resourceSpans: [{ resource: { attributes: [attr("service.name", { stringValue: "pb-service" })] },
  scopeSpans: [{ scope: { name: "pb-scope", version: "1.0.0" }, spans }] }] });
/** The JSON image the decoder gives must be one JSON.parse could have returned. */
const jsonShaped = (value: unknown) => expect(value).toEqual(JSON.parse(JSON.stringify(value)));
const decode = (body: Buffer) => otlpProtobuf.decodeOtlpTraceRequest(body, OTLP_LIMITS);

describe("a protobuf trace export is recorded", () => {
  test("plain and gzip under a route lease: 200, an empty protobuf body, one row marked otlp-http-protobuf", async () => {
    const { token, agentId } = routeLease();
    const plain = request(span()), zipped = request(span());
    for (const [body, headers] of [[encode(plain), PROTOBUF], [gzipSync(encode(zipped)), { ...PROTOBUF, "content-encoding": "gzip" }]] as const) {
      const answer = await post("/v1/traces", token, body, headers);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("content-type")).toBe("application/x-protobuf");
      expect(answer.body.length).toBe(0);
    }
    const rows = rowsOf(agentId);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.meta).toMatchObject({ receiver: "otlp-http-protobuf", trustTier: "SELF_REPORTED", claim: "self-reported", signal: "traces" });
    for (const body of [plain, zipped]) {
      expect(decode(encode(body))).toEqual(body);
      jsonShaped(decode(encode(body)));
    }
  });

  test("under a project lease the signed receipt is found and the x-amc-otlp headers are sent", async () => {
    const scope = { workspace, project: "pb-project", agent: `protobuf-agent-${++agents}` };
    const file = join(workspace, "pb-project.lease");
    writeTraceLease(scope, file, false);
    const token = readFileSync(file, "utf8").trim();
    const since = Date.now();
    const one = span();
    const answer = await post("/v1/traces", token, gzipSync(encode(request(one))), { ...PROTOBUF, "content-encoding": "gzip" });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/x-protobuf");
    expect(answer.body.length).toBe(0);
    expect([answer.headers.get("x-amc-otlp-submitted"), answer.headers.get("x-amc-otlp-recorded"), answer.headers.get("x-amc-otlp-duplicates")]).toEqual(["1", "1", "0"]);
    expect(firstTraceReceipt({ ...scope, trace: one.traceId, span: one.spanId, since, region: null }))
      .toMatchObject({ traceId: one.traceId, spanId: one.spanId, trustTier: "SELF_REPORTED", integrity: "signed-row-and-sealed-session" });
    expect(listProjectedSpans(workspace, { agentId: scope.agent, projectId: scope.project }).spans[0]).toMatchObject({ kind: "TOOL", status: "ok", inputTokens: 12,
      transportKind: "client", observedMs: 1_700_000_000_000, endMs: 1_700_000_000_002 });
  });

  test("a zero-byte body is an empty export: 200 and nothing stored, on both paths", async () => {
    const legacy = routeLease();
    const project = grant("/hooks/otlp," + projectionLeaseRoute("pb-empty"));
    for (const { token } of [legacy, project]) {
      const answer = await post("/v1/traces", token, Buffer.alloc(0));
      expect(answer.status).toBe(200);
      expect(answer.body.length).toBe(0);
    }
    expect(rowsOf(legacy.agentId)).toHaveLength(0);
    expect(rowsOf(project.agentId)).toHaveLength(0);
  });

  test("the same span as JSON and then as protobuf is one row on each path; the second request is a duplicate", async () => {
    const legacy = routeLease();
    const twin = request(span({ events: [{ timeUnixNano: "1700000000001000000", name: "ev", attributes: [attr("n", { doubleValue: 1.5 })] }],
      links: [{ traceId: "1".repeat(32), spanId: "2".repeat(16), attributes: [attr("k", { stringValue: "v" })], flags: 1 }], parentSpanId: "3".repeat(16) }));
    expect(decode(encode(twin))).toEqual(twin);
    const json = { "content-type": "application/json" };
    expect((await post("/v1/traces", legacy.token, JSON.stringify(twin), json)).status).toBe(200);
    expect((await post("/v1/traces", legacy.token, encode(twin))).status).toBe(200);
    const rows = rowsOf(legacy.agentId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta.receiver).toBe("otlp-http-json");
    const strict = grant("/hooks/otlp," + projectionLeaseRoute("pb-twin"));
    const first = await post("/v1/traces", strict.token, JSON.stringify(twin), json);
    expect(first.headers.get("x-amc-otlp-recorded")).toBe("1");
    const second = await post("/v1/traces", strict.token, encode(twin));
    expect([second.status, second.headers.get("x-amc-otlp-recorded"), second.headers.get("x-amc-otlp-duplicates")]).toEqual([200, "0", "1"]);
    expect(listProjectedSpans(workspace, { agentId: strict.agentId, projectId: "pb-twin" }).spans).toHaveLength(1);
  });

  test("a projected row that arrived as protobuf is read back", async () => {
    const strict = grant("/hooks/otlp," + projectionLeaseRoute("pb-readback"));
    expect((await post("/v1/traces", strict.token, encode(request(span())))).status).toBe(200);
    const spans = listProjectedSpans(workspace, { agentId: strict.agentId, projectId: "pb-readback" }).spans;
    expect(spans).toHaveLength(1);
    expect(rowsOf(strict.agentId)[0]!.meta.receiver).toBe("otlp-http-protobuf");
  });
});

describe("the decoder is strict", () => {
  const top = (...parts: Buffer[]) => Buffer.concat(parts);
  const inSpan = (...parts: Buffer[]) => msg(1, msg(2, msg(2, ...parts)));
  const ids = [hex(1, "a".repeat(32)), hex(2, "b".repeat(16))];
  // A span whose last field stops short of what it declares, followed by a valid field of the enclosing message (the
  // scope's schema URL): a read that ran on past the end of the span would take that field's bytes.
  const cutShort = (...tail: number[]) => msg(1, msg(2, msg(2, ...ids, Buffer.from(tail)), str(3, "https://example.test/schema")));
  const cases: Array<[string, Buffer, RegExp]> = [
    ["a varint longer than 10 bytes", Buffer.from([0x0a, ...Array(10).fill(0x80), 0x00]), /varint is longer than 10 bytes/],
    ["a 10-byte varint larger than 64 bits", Buffer.from([0x10, ...Array(9).fill(0xff), 0x02]), /varint is larger than 64 bits/],
    ["a length past the end of its message", Buffer.from([0x0a, 0x05, 0x00]), /length runs past the end/],
    ["a length inside a span past the end of that span", msg(1, msg(2, Buffer.from([0x12, 0x02, 0x2a, 0x09, 0x41]))), /length runs past the end/],
    ["a length that fits the request but not its span, with another field after the span", cutShort(...tag(5, 2), 0x03, 0x41), /length runs past the end/],
    ["a varint cut off at the end of its span, with another field after the span", cutShort(...tag(6, 0), 0x81), /varint runs past the end/],
    ["a fixed64 value that runs past the end of its span, with another field after the span", cutShort(...tag(7, 1), 1, 2, 3, 4), /fixed-size value runs past the end/],
    ["a fixed32 value that runs past the end of its span, with another field after the span", cutShort(...tag(16, 5), 1, 2), /fixed-size value runs past the end/],
    ["wire type 3", Buffer.from(tag(9, 3)), /wire type 3 is not accepted/],
    ["wire type 4", Buffer.from(tag(9, 4)), /wire type 4 is not accepted/],
    ["wire type 6", Buffer.from(tag(9, 6)), /wire type 6 is not accepted/],
    ["wire type 7", Buffer.from(tag(9, 7)), /wire type 7 is not accepted/],
    ["field number 0", Buffer.from([0x00, 0x00]), /field number is invalid/],
    ["a known message field sent as a varint", Buffer.from([0x08, 0x01]), /field resourceSpans has the wrong wire type/],
    // Read as a string, the varint 1 would be a length and the next byte a one-letter name: only the wire-type check refuses it.
    ["a known string field sent as a varint", inSpan(...ids, Buffer.from([...tag(5, 0), 0x01, 0x41])), /field name has the wrong wire type/],
    ["a span name that is not UTF-8", inSpan(...ids, bytes(5, Buffer.from([0xc3, 0x28]))), /not valid UTF-8/],
    ["a singular field twice", inSpan(...ids, str(5, "a"), str(5, "b")), /field name may occur only once but occurs twice/],
    ["an AnyValue with two members", inSpan(...ids, msg(9, str(1, "k"), msg(2, str(1, "x"), vint(3, 1)))), /AnyValue has more than one member/],
    ["an AnyValue member twice", inSpan(...ids, msg(9, str(1, "k"), msg(2, str(1, "x"), str(1, "y")))), /field stringValue may occur only once but occurs twice/],
    ["an unknown field past the end of its message", inSpan(...ids, Buffer.from([...tag(99, 2), 0x05, 0x00])), /length runs past the end/],
    ["a span kind wider than 32 bits", inSpan(...ids, vint(6, 2n ** 32n + 3n)), /enum is wider than 32 bits/],
    ["a status code wider than 32 bits", inSpan(...ids, msg(15, vint(3, 2n ** 32n + 2n))), /enum is wider than 32 bits/],
    ["a dropped-attributes count wider than 32 bits", inSpan(...ids, vint(10, 2n ** 32n)), /uint32 is wider than 32 bits/],
  ];
  for (const [name, body, reason] of cases) {
    test(`${name} is refused 400 as a protobuf Status, nothing stored`, async () => {
      expect(() => decode(body)).toThrow(otlpProtobuf.OtlpProtobufError);
      const { token, agentId } = routeLease();
      const message = await refused(await post("/v1/traces", token, body), 400);
      expect(message).toMatch(/^The OTLP request body is not a valid protobuf export request: /);
      expect(message).toMatch(reason);
      expect(rowsOf(agentId)).toHaveLength(0);
    });
  }

  test("an export request written as JSON text but sent with the protobuf content type is 400 and nothing is stored, also after leading whitespace", async () => {
    const { token, agentId } = routeLease();
    const asJson = request(span());
    for (const text of [JSON.stringify(asJson), JSON.stringify(asJson, null, 2)]) {
      for (const lead of ["", " ", "\n", "\t", "\r\n"]) {
        expect(await refused(await post("/v1/traces", token, lead + text), 400)).toMatch(/^The OTLP request body is not a valid protobuf export request: /);
      }
    }
    expect(rowsOf(agentId)).toHaveLength(0);
  });

  test("unknown field numbers of every wire type are skipped, any number of times, and the request succeeds", async () => {
    const { token, agentId } = routeLease();
    const known = spanBytes(span());
    const unknown = Buffer.concat([vint(99, 7), vint(99, 8), str(100, "later"), fixed32(101, 1), fixed64(102, "1")]);
    const body = top(msg(1, msg(2, msg(2, known, unknown), unknown), unknown), unknown);
    const answer = await post("/v1/traces", token, body);
    expect(answer.status).toBe(200);
    expect(rowsOf(agentId)).toHaveLength(1);
  });

  test("a string with a leading byte-order mark keeps it; ids of the wrong length pass as hex", () => {
    const decoded = decode(inSpan(hex(1, "abcd"), hex(2, "ef"), str(5, "﻿name"))) as J;
    expect(decoded.resourceSpans[0].scopeSpans[0].spans[0]).toEqual({ traceId: "abcd", spanId: "ef", name: "﻿name" });
  });

  test("int64 is signed, enums are int32, doubles that JSON has no number for are strings, -0 is 0, bytes are base64", () => {
    const values = [vint(3, -5n), double(4, Number.NaN), double(4, Infinity), double(4, -Infinity), double(4, -0), bytes(7, Buffer.from([1, 2, 3]))];
    const body = inSpan(...ids, vint(6, -1), ...values.map((value, i) => msg(9, str(1, `k${i}`), msg(2, value))));
    const decoded = decode(body) as J;
    const out = decoded.resourceSpans[0].scopeSpans[0].spans[0];
    expect(out.kind).toBe(-1);
    expect(out.attributes.map((a: J) => a.value)).toEqual([{ intValue: "-5" }, { doubleValue: "NaN" }, { doubleValue: "Infinity" }, { doubleValue: "-Infinity" },
      { doubleValue: 0 }, { bytesValue: "AQID" }]);
    expect(Object.is(out.attributes[4].value.doubleValue, 0)).toBe(true);
    jsonShaped(decoded);
  });

  test("an intValue at the largest and at the smallest signed 64-bit value decodes to its exact decimal string", () => {
    const decoded = decode(inSpan(...ids, msg(9, str(1, "max"), msg(2, vint(3, 2n ** 63n - 1n))), msg(9, str(1, "min"), msg(2, vint(3, -(2n ** 63n)))))) as J;
    expect(decoded.resourceSpans[0].scopeSpans[0].spans[0].attributes.map((a: J) => a.value)).toEqual([{ intValue: "9223372036854775807" }, { intValue: "-9223372036854775808" }]);
    jsonShaped(decoded);
  });
});

describe("the decoder is bounded like the JSON path", () => {
  test("more spans than the record limit are 413 with the JSON path's reason, as protobuf and as JSON", async () => {
    const { token, agentId } = routeLease();
    const many = request(...Array.from({ length: OTLP_LIMITS.records + 1 }, () => span()));
    expect(() => decode(encode(many))).toThrow(`more than ${OTLP_LIMITS.records} records`);
    expect(await refused(await post("/v1/traces", token, encode(many)), 413)).toBe(`The OTLP request has more than ${OTLP_LIMITS.records} records; nothing was recorded. Lower the exporter's batch size.`);
    const json = await post("/v1/traces", token, JSON.stringify(many), { "content-type": "application/json" });
    expect(json.status).toBe(413);
    expect(JSON.parse(json.body.toString("utf8")).message).toBe(`The OTLP request has more than ${OTLP_LIMITS.records} records; nothing was recorded. Lower the exporter's batch size.`);
    expect(rowsOf(agentId)).toHaveLength(0);
  });

  test("nesting: a value at exactly the limit is accepted in both encodings, one level past it is 413 in both", async () => {
    const { token, agentId } = routeLease();
    const leaf = { stringValue: "x" };
    const list = (value: J) => ({ arrayValue: { values: [value] } });
    // A span attribute's value sits at depth 9; a list of a list of a string puts the string at the limit, 16.
    const atLimit = (n: number) => request(span({ attributes: [attr("nested", list(list(leaf)))], name: `at-${n}` }));
    const past = request(span({ attributes: [attr("nested", list(list(list(leaf))))] }));
    const json = { "content-type": "application/json" };
    expect((await post("/v1/traces", token, encode(atLimit(1)))).status).toBe(200);
    expect((await post("/v1/traces", token, JSON.stringify(atLimit(2)), json)).status).toBe(200);
    jsonShaped(decode(encode(atLimit(3))));
    // The decoder bounds its own depth, so a deep body cannot exhaust the stack before the receiver's limit walk runs.
    let thrown: unknown;
    try { decode(encode(past)); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(otlpProtobuf.OtlpProtobufError);
    expect(thrown).toMatchObject({ status: 413, message: `nesting deeper than ${OTLP_LIMITS.depth}` });
    expect(await refused(await post("/v1/traces", token, encode(past)), 413)).toMatch(/^The OTLP request has nesting deeper than 16; nothing was recorded\./);
    const pastJson = await post("/v1/traces", token, JSON.stringify(past), json);
    expect(pastJson.status).toBe(413);
    expect(JSON.parse(pastJson.body.toString("utf8")).message).toBe(statusMessage((await post("/v1/traces", token, encode(past))).body));
    expect(rowsOf(agentId)).toHaveLength(2);
  });

  test("a key-value list attribute is read as protobuf; a key-value list one level past the limit is 413 in both encodings", async () => {
    const { token, agentId } = routeLease();
    const json = { "content-type": "application/json" };
    const pairs = { kvlistValue: { values: [attr("route", { stringValue: "x" }), attr("attempt", { intValue: "7" })] } };
    const onSpan = request(span({ attributes: [attr("app.request", pairs)] }));
    expect(decode(encode(onSpan))).toEqual(onSpan);
    jsonShaped(decode(encode(onSpan)));
    expect((await post("/v1/traces", token, encode(onSpan))).status).toBe(200);
    // On an event attribute the pairs' values sit at the limit, 16: still read, in both encodings.
    const onEvent = () => request(span({ events: [{ timeUnixNano: "1700000000001000000", name: "ev", attributes: [attr("app.request", pairs)] }] }));
    expect((await post("/v1/traces", token, encode(onEvent()))).status).toBe(200);
    expect((await post("/v1/traces", token, JSON.stringify(onEvent()), json)).status).toBe(200);
    // Inside a list on a span attribute they sit at 17: refused in both encodings with the same sentence.
    const past = request(span({ attributes: [attr("docs", { arrayValue: { values: [pairs] } })] }));
    expect(() => decode(encode(past))).toThrow(`nesting deeper than ${OTLP_LIMITS.depth}`);
    const asProtobuf = await refused(await post("/v1/traces", token, encode(past)), 413);
    expect(asProtobuf).toMatch(/^The OTLP request has nesting deeper than 16; nothing was recorded\./);
    const asJson = await post("/v1/traces", token, JSON.stringify(past), json);
    expect(asJson.status).toBe(413);
    expect(JSON.parse(asJson.body.toString("utf8")).message).toBe(asProtobuf);
    expect(rowsOf(agentId)).toHaveLength(3);
  });
});

describe("answers to a protobuf request are protobuf before the body is read", () => {
  test("no lease is 401 as a protobuf Status; the decoder never runs before the lease and size checks", async () => {
    const decoder = vi.spyOn(otlpProtobuf, "decodeOtlpTraceRequest");
    try {
      expect(await refused(await post("/v1/traces", null, encode(request(span()))), 401)).toBe("Unauthorized");
      expect(decoder).not.toHaveBeenCalled();
      const { token } = routeLease();
      const tooLarge = "The OTLP request is larger than 4 MiB; lower the exporter's batch size.";
      const oversized = Buffer.alloc(OTLP_LIMITS.bodyBytes + 1);
      expect(await refused(await post("/v1/traces", token, oversized), 413)).toBe(tooLarge);
      expect(await refused(await post("/v1/traces", token, gzipSync(oversized), { ...PROTOBUF, "content-encoding": "gzip" }), 413)).toBe(tooLarge);
      expect(decoder).not.toHaveBeenCalled();
      expect((await post("/v1/traces", token, encode(request(span())))).status).toBe(200);
      expect(decoder).toHaveBeenCalledTimes(1);
    } finally { decoder.mockRestore(); }
  });

  test("a lease over its requests per minute is 429 as a protobuf Status with retry-after", async () => {
    const { token } = routeLease(1);
    expect((await post("/v1/traces", token, Buffer.alloc(0))).status).toBe(200);
    const answer = await post("/v1/traces", token, Buffer.alloc(0));
    expect(await refused(answer, 429)).toMatch(/^Too many OTLP requests/);
    expect(Number(answer.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("a content encoding other than gzip is 415 and a body that is not gzip is 400, each as a protobuf Status, nothing stored", async () => {
    const { token, agentId } = routeLease();
    const body = encode(request(span()));
    expect(await refused(await post("/v1/traces", token, deflateSync(body), { ...PROTOBUF, "content-encoding": "deflate" }), 415)).toBe("AMC's OTLP receiver reads plain or gzip bodies only.");
    expect(await refused(await post("/v1/traces", token, body, { ...PROTOBUF, "content-encoding": "gzip" }), 400)).toBe("The OTLP request body is not valid gzip.");
    expect(rowsOf(agentId)).toHaveLength(0);
  });

  test("protobuf on logs, metrics and the structured enrollments is 415 with the sentence that says what is read", async () => {
    const { token } = routeLease();
    for (const path of ["/v1/logs", "/v1/metrics"]) {
      expect(await refused(await post(path, token, Buffer.from([0x0a, 0x00])), 415)).toMatch(/traces may be sent as protobuf; logs and metrics are read as JSON only/);
    }
    for (const route of [projectionLeaseRoute("pb-structured", { retrievalRanks: "structured" }), projectionLeaseRoute("pb-errors", { errorCategories: true })]) {
      const strict = grant("/hooks/otlp," + route);
      expect(await refused(await post("/v1/traces", strict.token, encode(request(span()))), 415)).toMatch(/Collector recipe/);
      expect(rowsOf(strict.agentId)).toHaveLength(0);
    }
    const other = await post("/v1/traces", token, "x", { "content-type": "text/plain" });
    expect(other.status).toBe(415);
    expect(other.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(other.body.toString("utf8")).message).not.toMatch(/JSON only/);
  });
});
