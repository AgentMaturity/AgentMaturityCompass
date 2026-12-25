/**
 * The receiver's nesting limit (src/watch/otlpReceiver.ts OTLP_LIMITS.depth) admits an attribute that holds a flat list
 * in the attributes of resources, scopes, spans, span events, links, log records and metric data points (not exemplars),
 * and a flat key-value list everywhere but metric data points and exemplars. Deeper values are admitted only where they
 * stay within the limit, so it depends on where they sit (a list of lists on a span is admitted, on an event it is not);
 * a request past the limit is refused whole (413) with a sentence that says which shapes AMC reads. What a list holds is
 * never stored as text: the legacy row keeps its digest, the projection does not read it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { handleOtlpHttp, isOtlpPath } from "../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

let workspace = "";
let server: Server;
let base = "";
let agents = 0;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "amc-otlp-nesting-"));
  process.env.AMC_VAULT_PASSPHRASE = "otlp-nesting-test-passphrase";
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

/** A lease for a new agent each time, so one case never spends another's per-minute intake. */
function grant(routes: string): { token: string; agentId: string } {
  const agentId = `nesting-agent-${++agents}`;
  const { token } = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttl: "10m", scopes: "hook:observe",
    routes, models: "*", rpm: 1000, tpm: 1 });
  return { token, agentId };
}
const routeLease = () => grant("/hooks/otlp");
const projectLease = (project: string, ranks?: true) => grant("/hooks/otlp," + projectionLeaseRoute(project, { retrievalRanks: ranks }));

async function post(path: string, token: string, body: unknown) {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: { "x-amc-lease": token, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, text: await response.text() };
}

function rowsOf(agentId: string): Array<{ meta: Record<string, unknown>; body: string }> {
  const ledger = openLedger(workspace);
  try {
    return (ledger.db.prepare("SELECT meta_json, payload_inline FROM evidence_events WHERE json_extract(meta_json, '$.auditType') = 'OTLP_RECEIVED' AND json_extract(meta_json, '$.agentId') = ?")
      .all(agentId) as Array<{ meta_json: string; payload_inline: string }>).map((row) => ({ meta: JSON.parse(row.meta_json) as Record<string, unknown>, body: row.payload_inline }));
  } finally { ledger.close(); }
}

const MARKER = "listMemberMarkerThatMustNotBeStored";
const attr = (key: string, value: Record<string, unknown>) => ({ key, value });
const str = (value: string) => ({ stringValue: value });
const list = (...values: unknown[]) => ({ arrayValue: { values } });
const kvlist = (...values: unknown[]) => ({ kvlistValue: { values } });
const NESTING_413 = /^\{"code":413,"message":"The OTLP request has nesting deeper than 16; nothing was recorded\. An attribute value nests deeper than AMC reads/;

let spans = 0;
/** One span with its own ids, so every accepted case records exactly one new row. */
function traces(extra: { attributes?: unknown[]; events?: unknown[]; links?: unknown[] }) {
  const n = ++spans;
  const span = { traceId: n.toString(16).padStart(32, "0"), spanId: n.toString(16).padStart(16, "0"), name: "nesting.span", kind: 1,
    startTimeUnixNano: "1000000", endTimeUnixNano: "2000000", ...extra };
  return { resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] };
}
const metrics = (attributes?: unknown[]) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "gen_ai.client.token.usage", unit: "{token}",
  sum: { dataPoints: [{ asInt: "5", timeUnixNano: "1", ...(attributes ? { attributes } : {}) }] } }] }] }] });
const logs = (record: Record<string, unknown>) => ({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: "1", ...record }] }] }] });

const spanCases: Array<[string, Parameters<typeof traces>[0]]> = [
  ["a span attribute that is a list of strings", { attributes: [attr("gen_ai.response.finish_reasons", list(str("stop"), str(MARKER)))] }],
  ["a span attribute that is a key-value list", { attributes: [attr("app.request", kvlist(attr("route", str(MARKER))))] }],
  ["an event attribute that is a list", { events: [{ name: "event", timeUnixNano: "1", attributes: [attr("tags", list(str(MARKER)))] }] }],
  ["a link attribute that is a key-value list", { links: [{ traceId: "f".repeat(32), spanId: "e".repeat(16), attributes: [attr("origin", kvlist(attr("route", str(MARKER))))] }] }],
];

describe("attributes that hold a list are read, not refused", () => {
  for (const [name, extra] of spanCases) {
    test(`/v1/traces: ${name} is recorded once under a route lease and under a project lease`, async () => {
      const legacy = routeLease();
      expect(await post("/v1/traces", legacy.token, traces(extra))).toEqual({ status: 200, text: "{}" });
      expect(rowsOf(legacy.agentId)).toHaveLength(1);
      const project = `nesting-${spans}`;
      const strict = projectLease(project);
      expect((await post("/v1/traces", strict.token, traces(extra))).status).toBe(200);
      expect(listProjectedSpans(workspace, { agentId: strict.agentId, projectId: project }).spans).toHaveLength(1);
    });
  }

  test("/v1/metrics: a data point with a string attribute and one with a list attribute are recorded", async () => {
    const { token, agentId } = routeLease();
    expect(await post("/v1/metrics", token, metrics([attr("gen_ai.token.type", str("input"))]))).toEqual({ status: 200, text: "{}" });
    expect(await post("/v1/metrics", token, metrics([attr("tags", list(str(MARKER), str("b")))]))).toEqual({ status: 200, text: "{}" });
    expect(rowsOf(agentId)).toHaveLength(2);
  });

  test("/v1/logs: a record with a list attribute is recorded", async () => {
    const { token, agentId } = routeLease();
    expect(await post("/v1/logs", token, logs({ attributes: [attr("tags", list(str(MARKER)))] }))).toEqual({ status: 200, text: "{}" });
    expect(rowsOf(agentId)).toHaveLength(1);
  });

  test("a string inside a list is stored nowhere: the legacy row keeps a digest for that key, the projection does not read it", async () => {
    const extra = { attributes: [attr("gen_ai.response.finish_reasons", list(str("stop"), str(MARKER)))] };
    const legacy = routeLease();
    expect((await post("/v1/traces", legacy.token, traces(extra))).status).toBe(200);
    const [stored] = rowsOf(legacy.agentId);
    expect(JSON.stringify(stored)).not.toContain(MARKER);
    const body = JSON.parse(stored!.body) as { attributes: Record<string, unknown> };
    expect(body.attributes["gen_ai.response.finish_reasons"]).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), length: expect.any(Number) });
    const project = "nesting-privacy";
    const strict = projectLease(project);
    expect((await post("/v1/traces", strict.token, traces(extra))).status).toBe(200);
    expect(JSON.stringify(rowsOf(strict.agentId))).not.toContain(MARKER);
    const projected = listProjectedSpans(workspace, { agentId: strict.agentId, projectId: project }).spans;
    expect(projected).toHaveLength(1);
    expect(JSON.stringify(projected)).not.toContain(MARKER);
  });
});

describe("a value nested past the limit is still refused", () => {
  test("a list of lists on an event, a key-value list on a metric data point, a list of key-value lists on a span and a list on an exemplar are 413", async () => {
    const legacy = routeLease();
    const deepEvent = traces({ events: [{ name: "event", attributes: [attr("matrix", list(list(str("x"))))] }] });
    const documents = traces({ attributes: [attr("docs", list(kvlist(attr("score", { doubleValue: 0.5 }))))] });
    const exemplar = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "latency", histogram: { dataPoints: [{ count: "1", timeUnixNano: "1",
      exemplars: [{ timeUnixNano: "1", asDouble: 1, filteredAttributes: [attr("tags", list(str("x")))] }] }] } }] }] }] };
    for (const [path, body] of [["/v1/traces", deepEvent], ["/v1/metrics", metrics([attr("request", kvlist(attr("route", str("x"))))])], ["/v1/traces", documents],
      ["/v1/metrics", exemplar]] as const) {
      const answer = await post(path, legacy.token, body);
      expect(answer.status).toBe(413);
      expect(answer.text).toMatch(NESTING_413);
    }
    expect(rowsOf(legacy.agentId)).toHaveLength(0);
    // The sentence names what is always read, including that a metric data point does not read a key-value list.
    expect(JSON.parse((await post("/v1/metrics", legacy.token, metrics([attr("request", kvlist(attr("route", str("x"))))]))).text).message).toBe(
      "The OTLP request has nesting deeper than 16; nothing was recorded. An attribute value nests deeper than AMC reads where it sits: AMC always reads "
      + "scalars, lists of scalars (not on exemplars) and key-value lists of scalars (not on metric data points or exemplars), and reads a value nested "
      + "more deeply only where it stays within that limit.");
    // A list inside a key-value list on a span is past the limit too.
    expect((await post("/v1/traces", legacy.token, traces({ attributes: [attr("app", kvlist(attr("tags", list(str("x")))))] }))).status).toBe(413);
    // The shape of native retrieval documents, scalars only, under the older ranks enrollment.
    const project = "nesting-older-ranks";
    const older = projectLease(project, true);
    const retrieval = traces({ attributes: [attr("gen_ai.operation.name", str("retrieval")),
      attr("gen_ai.retrieval.documents", list(kvlist(attr("score", { doubleValue: 0.5 }))))] });
    const answer = await post("/v1/traces", older.token, retrieval);
    expect(answer.status).toBe(413);
    expect(answer.text).toMatch(NESTING_413);
    expect(listProjectedSpans(workspace, { agentId: older.agentId, projectId: project }).spans).toHaveLength(0);
  });

  test("positive controls: scalar attributes on a span, an event and a link, an empty list, a data point with none, a key-value log body", async () => {
    const { token, agentId } = routeLease();
    const scalar = traces({ attributes: [attr("a", str("x")), attr("empty", list())], events: [{ name: "e", attributes: [attr("b", str("y"))] }],
      links: [{ traceId: "f".repeat(32), spanId: "e".repeat(16), attributes: [attr("c", { intValue: "1" })] }] });
    expect((await post("/v1/traces", token, scalar)).status).toBe(200);
    expect((await post("/v1/metrics", token, metrics())).status).toBe(200);
    expect((await post("/v1/logs", token, logs({ body: kvlist(attr("k", str("v"))) }))).status).toBe(200);
    expect(rowsOf(agentId)).toHaveLength(3);
  });

  // Each shape the documentation names, with the level of its deepest value: counted as the receiver counts, the
  // request is level 0 and each object and each list adds one. A request is read exactly when that level is at most 16.
  const deepest = (value: unknown): number => (value !== null && typeof value === "object" ? 1 + Math.max(-1, ...Object.values(value).map(deepest)) : 0);
  const x = str("x");
  const onResource = (value: Record<string, unknown>) => ({ resourceSpans: [{ resource: { attributes: [attr("k", value)] }, scopeSpans: traces({}).resourceSpans[0]!.scopeSpans }] });
  const onScope = (value: Record<string, unknown>) => ({ resourceSpans: [{ scopeSpans: [{ scope: { name: "s", attributes: [attr("k", value)] }, spans: traces({}).resourceSpans[0]!.scopeSpans[0]!.spans }] }] });
  const onSpan = (value: Record<string, unknown>) => traces({ attributes: [attr("k", value)] });
  const onEvent = (value: Record<string, unknown>) => traces({ events: [{ name: "event", attributes: [attr("k", value)] }] });
  const onLink = (value: Record<string, unknown>) => traces({ links: [{ traceId: "f".repeat(32), spanId: "e".repeat(16), attributes: [attr("k", value)] }] });
  const onExemplar = (value: Record<string, unknown>) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "latency", histogram: { dataPoints: [{ count: "1", timeUnixNano: "1",
    exemplars: [{ timeUnixNano: "1", asDouble: 1, filteredAttributes: [attr("k", value)] }] }] } }] }] }] });
  const levels: Array<[string, string, () => unknown, number]> = [
    ["a scalar on a span", "/v1/traces", () => onSpan(x), 10],
    ["a list of scalars on a span", "/v1/traces", () => onSpan(list(x)), 13],
    ["a key-value list of scalars on a span", "/v1/traces", () => onSpan(kvlist(attr("a", x))), 14],
    ["a list of lists of scalars on a span", "/v1/traces", () => onSpan(list(list(x))), 16],
    ["a list of key-value lists on a span", "/v1/traces", () => onSpan(list(kvlist(attr("a", x)))), 17],
    ["a list inside a key-value list on a span", "/v1/traces", () => onSpan(kvlist(attr("a", list(x)))), 17],
    ["a scalar on a log record", "/v1/logs", () => logs({ attributes: [attr("k", x)] }), 10],
    ["a list of scalars on a log record", "/v1/logs", () => logs({ attributes: [attr("k", list(x))] }), 13],
    ["a key-value list of scalars on a log record", "/v1/logs", () => logs({ attributes: [attr("k", kvlist(attr("a", x)))] }), 14],
    ["a list of lists of scalars on a log record", "/v1/logs", () => logs({ attributes: [attr("k", list(list(x)))] }), 16],
    ["a list of key-value lists on a log record", "/v1/logs", () => logs({ attributes: [attr("k", list(kvlist(attr("a", x))))] }), 17],
    ["a list inside a key-value list on a log record", "/v1/logs", () => logs({ attributes: [attr("k", kvlist(attr("a", list(x))))] }), 17],
    ["a list of scalars on a span event", "/v1/traces", () => onEvent(list(x)), 15],
    ["a key-value list of scalars on a span event", "/v1/traces", () => onEvent(kvlist(attr("a", x))), 16],
    ["a list of lists on a span event", "/v1/traces", () => onEvent(list(list(x))), 18],
    ["a list of scalars on a link", "/v1/traces", () => onLink(list(x)), 15],
    ["a key-value list of scalars on a link", "/v1/traces", () => onLink(kvlist(attr("a", x))), 16],
    ["a list of lists on a link", "/v1/traces", () => onLink(list(list(x))), 18],
    ["a scalar on a metric data point", "/v1/metrics", () => metrics([attr("k", x)]), 13],
    ["a list of scalars on a metric data point", "/v1/metrics", () => metrics([attr("k", list(x))]), 16],
    ["a key-value list on a metric data point", "/v1/metrics", () => metrics([attr("k", kvlist(attr("a", x)))]), 17],
    ["a list of scalars on an exemplar", "/v1/metrics", () => onExemplar(list(x)), 18],
    ["a list of scalars on a resource", "/v1/traces", () => onResource(list(x)), 10],
    ["a list of key-value lists on a resource", "/v1/traces", () => onResource(list(kvlist(attr("a", x)))), 14],
    ["a list of scalars on a scope", "/v1/traces", () => onScope(list(x)), 12],
    ["a key-value list of scalars on a scope", "/v1/traces", () => onScope(kvlist(attr("a", x))), 13],
    ["a list of key-value lists in a log body", "/v1/logs", () => logs({ body: list(kvlist(attr("a", x))) }), 15],
  ];
  for (const [name, path, build, level] of levels) {
    test(`${name} reaches level ${level} and is ${level <= 16 ? "read" : "refused with 413"}`, async () => {
      const body = build();
      expect(deepest(body)).toBe(level);
      const { token, agentId } = routeLease();
      const answer = await post(path, token, body);
      if (level <= 16) expect(answer).toEqual({ status: 200, text: "{}" });
      else expect(answer.text).toMatch(NESTING_413);
      expect(rowsOf(agentId)).toHaveLength(level <= 16 ? 1 : 0);
    });
  }

  test("how deep a value may nest depends on where it sits: shallower places read some two-level values", async () => {
    const { token, agentId } = routeLease();
    // A list of lists on a span stays within the limit; the same value on an event does not (pinned above).
    expect((await post("/v1/traces", token, traces({ attributes: [attr("matrix", list(list(str(MARKER))))] }))).status).toBe(200);
    // A resource attribute and a scope attribute sit shallower than a span's: a key-value list is read there, and a
    // list of key-value lists on a resource.
    const documents = list(kvlist(attr("score", str(MARKER))));
    const shallow = { resourceSpans: [{ resource: { attributes: [attr("docs", documents)] },
      scopeSpans: [{ scope: { name: "s", attributes: [attr("app", kvlist(attr("route", str(MARKER))))] }, spans: traces({}).resourceSpans[0]!.scopeSpans[0]!.spans }] }] };
    expect((await post("/v1/traces", token, shallow)).status).toBe(200);
    // A log body sits shallower still: a list of key-value lists is read there.
    expect((await post("/v1/logs", token, logs({ body: documents }))).status).toBe(200);
    const stored = rowsOf(agentId);
    expect(stored).toHaveLength(3);
    expect(JSON.stringify(stored)).not.toContain(MARKER);
  });
});
