/**
 * Watch: AMC's OTLP/HTTP JSON receiver (src/watch/otlpReceiver.ts). The lease is checked first and a failure says
 * nothing; limits apply before anything is stored; what is stored is self-reported, digested and the lease's own agent.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { claudeSessionSha256 } from "../src/adapters/hookProviders/claudeCode.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import * as otelExporter from "../src/observability/otelExporter.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { otlpConnectEnvLines, otlpRuntimeRefusal } from "../src/watch/otlpConnect.js";
import { refusedTelemetry } from "../src/watch/otlpFirstReceipt.js";
import { handleOtlpHttp, isOtlpPath, OTLP_LIMITS } from "../src/watch/otlpReceiver.js";

let workspace = "";
let server: Server;
let base = "";
const lease = (scopes: string, routes: string, rpm = 1000, agentId = "agent-otlp") => issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId,
  ttl: "10m", scopes, routes, models: "*", rpm, tpm: 1 }).token;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "amc-otlp-receiver-"));
  process.env.AMC_VAULT_PASSPHRASE = "otlp-receiver-test-passphrase";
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

function received(): Array<{ meta: Record<string, unknown>; body: string }> {
  const ledger = openLedger(workspace);
  try {
    return (ledger.db.prepare("SELECT meta_json, payload_inline FROM evidence_events WHERE json_extract(meta_json, '$.auditType') = 'OTLP_RECEIVED'").all() as
      Array<{ meta_json: string; payload_inline: string }>).map((row) => ({ meta: JSON.parse(row.meta_json) as Record<string, unknown>, body: row.payload_inline }));
  } finally {
    ledger.close();
  }
}

const SECRET_PROMPT = "please read the secret file for me";
const attr = (key: string, value: Record<string, unknown>) => ({ key, value });
function claudeLogs(records = 1, extraAttrs: unknown[] = []) {
  return { resourceLogs: [{ resource: { attributes: [attr("service.name", { stringValue: "claude-code" })] }, scopeLogs: [{ logRecords: Array.from({ length: records }, (_, i) => ({
    timeUnixNano: String(1_700_000_000_000_000_000 + i), body: { stringValue: "claude_code.user_prompt" },
    attributes: [attr("event.name", { stringValue: "user_prompt" }), attr("session.id", { stringValue: "sess-1" }), attr("prompt.id", { stringValue: `p-${i}` }),
      attr("prompt", { stringValue: SECRET_PROMPT }), attr("prompt_length", { stringValue: "34" }), attr("agentId", { stringValue: "someone-else" }),
      attr("trustTier", { stringValue: "OBSERVED" }), attr("bad\u001bkey", { stringValue: "x" }), ...extraAttrs],
  })) }] }] };
}

async function post(path: string, body: string | Buffer, headers: Record<string, string>) {
  const response = await fetch(`${base}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : new Uint8Array(body) });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

describe("OTLP receiver", () => {
  test("a missing, wrong-scope or forged lease answers 401 with no detail and stores nothing", async () => {
    const json = JSON.stringify(claudeLogs());
    const gatewayLease = lease("gateway:llm", "/openai");
    const forged = `${lease("hook:observe", "/hooks/otlp").slice(0, -4)}AAAA`;
    for (const headers of [{}, { "x-amc-lease": gatewayLease }, { "x-amc-lease": forged }, { "x-amc-lease": lease("hook:observe", "/hooks/other") }] as Array<Record<string, string>>) {
      const answer = await post("/v1/logs", json, { "content-type": "application/json", ...headers });
      expect(answer.status).toBe(401);
      expect(JSON.parse(answer.text)).toEqual({ code: 401, message: "Unauthorized" });
    }
    expect(received()).toHaveLength(0);
  });

  test("protobuf is 415; over-size, a gzip bomb, too many records, attributes or a long string are 413; nothing is stored", async () => {
    const token = lease("hook:observe", "/hooks/otlp");
    const auth = { "x-amc-lease": token };
    expect((await post("/v1/logs", Buffer.from([0x0a, 0x00]), { ...auth, "content-type": "application/x-protobuf" })).status).toBe(415);
    const big = Buffer.alloc(OTLP_LIMITS.bodyBytes + 10, 0x20);
    expect((await post("/v1/logs", big, { ...auth, "content-type": "application/json" })).status).toBe(413);
    const bomb = gzipSync(Buffer.from(`{"resourceLogs":[],"pad":"${"a".repeat(OTLP_LIMITS.bodyBytes * 4)}"}`));
    expect(bomb.length).toBeLessThan(OTLP_LIMITS.bodyBytes);
    expect((await post("/v1/logs", bomb, { ...auth, "content-type": "application/json", "content-encoding": "gzip" })).status).toBe(413);
    expect((await post("/v1/logs", JSON.stringify(claudeLogs(OTLP_LIMITS.records + 1)), { ...auth, "content-type": "application/json" })).status).toBe(413);
    const many = Array.from({ length: OTLP_LIMITS.attributesPerRecord }, (_, i) => attr(`k${i}`, { intValue: i }));
    expect((await post("/v1/logs", JSON.stringify(claudeLogs(1, many)), { ...auth, "content-type": "application/json" })).status).toBe(413);
    const long = [attr("long", { stringValue: "x".repeat(OTLP_LIMITS.stringBytes + 1) })];
    expect((await post("/v1/logs", JSON.stringify(claudeLogs(1, long)), { ...auth, "content-type": "application/json" })).status).toBe(413);
    expect(received()).toHaveLength(0);
  });

  test("rows are self-reported, the lease's own agent, digests only, joined on the hook session digest; gzip under the cap is read", async () => {
    const token = lease("hook:observe", "/hooks/otlp");
    const answer = await post("/v1/logs", gzipSync(JSON.stringify(claudeLogs(2))), { "x-amc-lease": token, "content-type": "application/json", "content-encoding": "gzip" });
    expect(answer.status).toBe(200);
    const rows = received();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.meta).toMatchObject({ trustTier: "SELF_REPORTED", claim: "self-reported", agentId: "agent-otlp", rawPayloadStored: false,
        sessionSha256: claudeSessionSha256("sess-1"), reportedBy: "claude-code", name: "claude_code.user_prompt" });
      expect(row.body).not.toContain(SECRET_PROMPT);
      expect(row.body).not.toContain("\u001b");
      const body = JSON.parse(row.body) as { attributes: Record<string, unknown>; unreadableKeys: number };
      expect(body.attributes.prompt).toMatchObject({ length: SECRET_PROMPT.length });
      expect(body.attributes.prompt_length).toBe(34);
      expect(body.unreadableKeys).toBe(1);
    }
    // The same export sent again (an exporter retry) is not recorded twice.
    expect((await post("/v1/logs", JSON.stringify(claudeLogs(2)), { "x-amc-lease": token, "content-type": "application/json" })).status).toBe(200);
    expect(received()).toHaveLength(2);
  });

  test("a name or allow-listed value that is not a plain token (spaces, free text) is stored as a digest, never in clear", async () => {
    const token = lease("hook:observe", "/hooks/otlp");
    const leak = "my api key is sk-ant-abcdef please";
    const logs = claudeLogs(1, [attr("model", { stringValue: leak }), attr("tool_name", { stringValue: "Bash" })]);
    const traces = { resourceSpans: [{ scopeSpans: [{ spans: [{ name: `chat ${leak}`, traceId: "ab12", spanId: "cd34", attributes: [] }] }] }] };
    const metrics = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "gen_ai.client.token.usage", unit: "{token}", sum: { dataPoints: [{ asInt: "5", timeUnixNano: "1" }] } }] }] }] };
    for (const [path, body] of [["/v1/logs", logs], ["/v1/traces", traces], ["/v1/metrics", metrics]] as const) {
      expect((await post(path, JSON.stringify(body), { "x-amc-lease": token, "content-type": "application/json" })).status).toBe(200);
    }
    const stored = received();
    expect(JSON.stringify(stored)).not.toContain("sk-ant-abcdef");
    const log = stored.map((row) => JSON.parse(row.body) as { signal: string; name: string; unit?: string; attributes: Record<string, unknown> });
    expect(log.find((row) => row.attributes.model !== undefined)?.attributes).toMatchObject({ model: { length: leak.length }, tool_name: "Bash" });
    expect(log.find((row) => row.signal === "traces")?.name).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(log.find((row) => row.signal === "metrics")).toMatchObject({ name: "gen_ai.client.token.usage", unit: "{token}" });
  });

  test("a full SQLite ledger rejects the whole export and replay commits one sealed batch", async () => {
    const token = lease("hook:observe", "/hooks/otlp");
    const headers = { "x-amc-lease": token, "content-type": "application/json" };
    const body = JSON.stringify(claudeLogs(24, [attr("model", { stringValue: "capacity-fixture" })]));
    const inspect = () => {
      const ledger = openLedger(workspace, { readonly: true });
      try {
        return ledger.db.prepare(`SELECT COUNT(*) AS records,
          COUNT(DISTINCT e.session_id) AS sessions,
          COUNT(CASE WHEN s.session_seal_sig IS NOT NULL THEN 1 END) AS sealed
          FROM evidence_events e JOIN sessions s ON e.session_id = s.session_id
          WHERE json_extract(e.payload_inline, '$.attributes.model') = 'capacity-fixture'`).get();
      } finally { ledger.close(); }
    };
    const configure = (maxPages?: number) => {
      const ledger = openLedger(workspace);
      try {
        const old = Number(ledger.db.pragma("max_page_count", { simple: true }));
        const pages = maxPages ?? Number(ledger.db.pragma("page_count", { simple: true })) + 3;
        expect(ledger.db.pragma(`max_page_count = ${pages}`, { simple: true })).toBe(pages);
        return old;
      } finally { ledger.close(); }
    };
    const previous = configure();
    try {
      const unavailable = await post("/v1/logs", body, headers);
      expect(unavailable.status).toBe(503);
      expect(unavailable.text).not.toContain(SECRET_PROMPT);
      expect(inspect()).toEqual({ records: 0, sessions: 0, sealed: 0 });
    } finally { configure(previous); }
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await post("/v1/logs", body, headers)).status).toBe(200);
      expect(inspect()).toEqual({ records: 24, sessions: 1, sealed: 24 });
    }
  });

  test("publishes exporter spans only after the receipt and session seal commit", async () => {
    const headers = { "x-amc-lease": lease("hook:observe", "/hooks/otlp"), "content-type": "application/json" };
    const body = JSON.stringify(claudeLogs(2, [attr("model", { stringValue: "seal-fixture" })]));
    const exportSpan = vi.spyOn(otelExporter, "queueEvidenceEventSpan");
    const written = () => exportSpan.mock.calls.filter(([row]) => row.id.startsWith("otlp_")).length;
    const ledger = openLedger(workspace);
    try {
      ledger.db.exec(`CREATE TRIGGER fixture_block_otlp_seal BEFORE UPDATE OF session_seal_sig ON sessions
        WHEN NEW.binary_path = 'amc-otlp-receiver' BEGIN SELECT RAISE(ABORT, 'fixture seal failure'); END`);
      expect((await post("/v1/logs", body, headers)).status).toBe(503);
      expect(written()).toBe(0);
      ledger.db.exec("DROP TRIGGER fixture_block_otlp_seal");
      expect((await post("/v1/logs", body, headers)).status).toBe(200);
      expect(written()).toBe(2);
      expect((await post("/v1/logs", body, headers)).status).toBe(200);
      expect(written()).toBe(2);
    } finally {
      exportSpan.mockRestore();
      ledger.db.exec("DROP TRIGGER IF EXISTS fixture_block_otlp_seal");
      ledger.close();
    }
  });

  test("a lease over its requests per minute is answered 429 with Retry-After", async () => {
    const agent = "agent-rate-limit";
    const token = lease("hook:observe", "/hooks/otlp", 1, agent);
    const body = JSON.stringify({ resourceSpans: [] });
    expect((await post("/v1/traces", body, { "x-amc-lease": token, "content-type": "application/json" })).status).toBe(200);
    const response = await fetch(`${base}/v1/traces`, { method: "POST", headers: { "x-amc-lease": token, "content-type": "application/json" }, body });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const answer = await response.json() as { message: string };
    expect(answer.message).toContain("Too many OTLP requests");
    expect(refusedTelemetry({ workspace, agent, since: 0 })).toEqual([
      { at: expect.any(String), status: 429, records: null, reason: answer.message }
    ]);
    expect(refusedTelemetry({ workspace, agent, since: Date.now() + 1 })).toEqual([]);
  });
});

describe("amc connect --print-env --runtime", () => {
  test("prints export lines only, with a lease limited to the OTLP route; Codex and unknown runtimes are refused", () => {
    const lines = otlpConnectEnvLines({ workspace, agentId: "agent-otlp", runtime: "claude-code" });
    expect(lines).toContain("export CLAUDE_CODE_ENABLE_TELEMETRY=1");
    expect(lines).toContain("export OTEL_EXPORTER_OTLP_PROTOCOL=http/json");
    expect(lines.every((line) => line.startsWith("export ") || line.startsWith("# "))).toBe(true);
    const token = /x-amc-lease=([^']+)/.exec(lines.join("\n"))![1]!;
    const payload = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as { scopes: string[]; routeAllowlist: string[] };
    expect(payload.scopes).toEqual(["hook:observe"]);
    expect(payload.routeAllowlist).toEqual(["/hooks/otlp"]);
    expect(otlpRuntimeRefusal("codex")).toMatch(/does not edit/);
    expect(otlpRuntimeRefusal("nope")).toMatch(/Unknown --runtime/);
  });
});

describe("strict, opt-in project trace projections", () => {
  const agentId = "agent-otlp";
  const traceId = "11111111111111111111111111111111";
  const parent = "0000000000000001";
  const child = "0000000000000002";
  const late = "0000000000000003";
  const sentinel = "secretTokenInASafeLookingIdentifier";
  const span = (spanId: string, parentSpanId?: string, code = 2) => ({
    traceId, spanId, parentSpanId, name: sentinel, kind: 3, startTimeUnixNano: "123000000", endTimeUnixNano: "125000000",
    attributes: [attr("openinference.span.kind", {stringValue: "TOOL"}), attr("model", {stringValue: sentinel}),
      attr(sentinel, {stringValue: sentinel}), attr("gen_ai.usage.input_tokens", {intValue: "0"})],
    events: [{name: sentinel}], links: [{attributes: [attr("password", {stringValue: sentinel})]}],
    status: {code, message: sentinel}
  });
  const send = (token: string, spans: ReturnType<typeof span>[]) => post("/v1/traces", JSON.stringify({
    resourceSpans: [{resource: {attributes: [attr("service.name", {stringValue: sentinel})]}, scopeSpans: [{spans}]}]
  }), {"x-amc-lease": token, "content-type": "application/json"});

  test("projects declared GenAI operations on new leases and keeps the original lease interpretation on retries", async () => {
    const { listProjectedSpans, projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const sdkAgent = "agent-operations";
    const enroll = (path: string) => lease("hook:observe", "/hooks/otlp," + path, 1000, sdkAgent);
    const values = [
      ["invoke_agent", "AGENT"], ["execute_tool", "TOOL"], ["chat", "LLM"], ["generate_content", "LLM"],
      ["text_completion", "LLM"], ["embeddings", "EMBEDDING"], ["chain", "CHAIN"], ["tool canary", "UNKNOWN"]
    ] as const;
    const batch = values.map(([op], index) => ({ ...span((index + 1).toString(16).padStart(16, "0"), index ? parent : undefined),
      attributes: [attr("gen_ai.operation.name", { stringValue: op })] }));
    const prior = enroll("/hooks/otlp/projects/previous/projection-v1");
    expect((await send(prior, batch)).status).toBe(200);
    expect((await send(prior, batch)).headers.get("x-amc-otlp-duplicates")).toBe(String(batch.length));
    const read = (projectId: string) => listProjectedSpans(workspace, { agentId: sdkAgent, projectId }).spans;
    expect(read("previous").map(row => row.kind)).toEqual(values.map(() => "UNKNOWN"));
    const token = enroll(projectionLeaseRoute("sdk"));
    expect((await send(token, batch)).status).toBe(200);
    const rows = read("sdk");
    expect(rows).toHaveLength(values.length);
    for (const [index, [,kind]] of values.entries()) {
      const row = rows.find(entry => entry.spanId === batch[index]!.spanId);
      expect(row).toMatchObject({ traceId, kind, trustTier: "SELF_REPORTED", parentState: index ? "present" : "root" });
      expect(row!.sessionId).toMatch(/^otlp-receiver-/);
    }
    expect(JSON.stringify(rows)).not.toContain("tool canary");
    expect((await send(token, batch)).headers.get("x-amc-otlp-duplicates")).toBe(String(batch.length));
  });

  test("does not guess from names, ambiguous operations or invalid OpenInference fields", async () => {
    const { listProjectedSpans, projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const token = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute("priority"), 1000, "agent-operations");
    const op = (value: string) => attr("gen_ai.operation.name", { stringValue: value });
    const explicit = (value: string) => attr("openinference.span.kind", { stringValue: value });
    const attrs = [[op("execute_tool"), explicit("CHAIN")], [explicit("NEW"), op("chat")],
      [op("invoke_agent"), op("chat")], [op("toString")], [], [op("chat"), explicit("TOOL"), explicit("LLM")]];
    const batch = attrs.map((attributes, i) => ({ ...span((i + 1).toString().padStart(16, "0")), name: "invoke_agent secret", attributes }));
    expect((await send(token, batch)).status).toBe(200);
    const rows = listProjectedSpans(workspace, { agentId: "agent-operations", projectId: "priority" }).spans;
    expect(batch.map(b => rows.find(row => row.spanId === b.spanId)?.kind)).toEqual(
      ["CHAIN", "UNKNOWN", "UNKNOWN", "UNKNOWN", "UNKNOWN", "UNKNOWN"]);
  });

  test("isolates equal IDs across projects and leases, freezes cursors and preserves source parentage and privacy", async () => {
    const { listProjectedSpans, resolveProjectedSpan, projectionLeaseRoute, TRACE_PROJECTION_POLICY_SHA256 } = await import("../src/watch/traceProjection.js");
    const enroll = (project: string) => lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(project));
    const a = enroll("alpha");
    const anotherA = enroll("alpha");
    const b = enroll("bravo");
    const scope = {agentId, projectId: "alpha"};
    const batch = [span(child, parent), span(late, parent, 1)];
    const replies = await Promise.all([send(a, batch), send(a, batch), send(anotherA, [batch[0]!]), send(b, [batch[0]!])]);
    expect(replies.map(reply => reply.status)).toEqual([200, 200, 200, 200]);
    expect(replies.reduce((sum, r) => sum + Number(r.headers.get("x-amc-otlp-recorded")), 0)).toBe(4);
    expect(replies.reduce((sum, r) => sum + Number(r.headers.get("x-amc-otlp-duplicates")), 0)).toBe(2);
    const all = listProjectedSpans(workspace, scope).spans;
    expect(all).toHaveLength(3);
    const owner = all.find(item => item.spanId === late)!;
    const bound = {...scope, leaseId: owner.leaseId};
    const page = listProjectedSpans(workspace, {...bound, limit: 1});
    expect(page.spans[0]).toMatchObject({spanId: child, kind: "TOOL", status: "error", observedMs: 123, endMs: 125,
      parentState: "unavailable", parentSpanId: parent, displayParentSpanId: null, transportKind: "client", inputTokens: 0, outputTokens: null, policySha256: TRACE_PROJECTION_POLICY_SHA256});
    expect(page.nextCursor).toBeTruthy();
    const edited = JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString("utf8"));
    edited.value.expires += 100;
    expect(() => listProjectedSpans(workspace, {...bound, limit: 1, cursor: Buffer.from(JSON.stringify(edited)).toString("base64url")})).toThrow(/cursor/);
    expect((await send(a, [span(parent, undefined, 1)])).status).toBe(200);
    vi.stubEnv("AMC_NO_SIGN", "1");
    try { expect(listProjectedSpans(workspace, {...bound, limit: 1}).nextCursor).toBeTruthy(); }
    finally { vi.unstubAllEnvs(); }
    const second = listProjectedSpans(workspace, {...bound, limit: 1, cursor: page.nextCursor!});
    expect(second.spans.map(item => [item.spanId, item.parentState])).toEqual([[late, "unavailable"]]);
    expect(second.nextCursor).toBeNull();
    expect(second.previousCursor).toBeTruthy();
    expect(listProjectedSpans(workspace, {...bound, limit: 1, cursor: second.previousCursor!}).spans).toEqual(page.spans);
    expect(listProjectedSpans(workspace, {...bound, status: "error", kind: "TOOL", fromMs: 123, untilMs: 124}).spans[0])
      .toMatchObject({parentState: "present", displayParentSpanId: parent});
    expect(listProjectedSpans(workspace, {...bound, fromMs: 0, untilMs: 123}).spans).toEqual([]);
    expect(() => listProjectedSpans(workspace, {...bound, limit: 1, projectId: "bravo", cursor: page.nextCursor!})).toThrow(/cursor/);
    const selected = resolveProjectedSpan(workspace, {...bound, eventId: owner.eventId})!;
    expect(() => resolveProjectedSpan(workspace, {...bound, eventId: owner.eventId}, 1)).toThrow("bounded Studio pilot");
    expect(selected.eventHash).toMatch(/^[0-9a-f]{64}$/);
    expect(selected.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(resolveProjectedSpan(workspace, {...bound, projectId: "bravo", eventId: owner.eventId})).toBeNull();
    expect(resolveProjectedSpan(workspace, {...bound, leaseId: "different", eventId: owner.eventId})).toBeNull();
    const ledger = openLedger(workspace, {readonly: true});
    try {
      const strictRows = ledger.db.prepare("SELECT * FROM evidence_events WHERE id GLOB 'otlp_proj_*'").all();
      // Count this agent independently of other SDK fixtures. Scan every row for accidental content.
      expect(strictRows.filter(row => JSON.parse((row as { meta_json: string }).meta_json).agentId === agentId)).toHaveLength(5);
      expect(JSON.stringify(strictRows)).not.toContain(sentinel);
      expect(JSON.stringify(listProjectedSpans(workspace, scope))).not.toContain(sentinel);
    } finally { ledger.close(); }
  });

  test("preserves scope on saved views, reopens from current receipts and renders content-free offline details", async () => {
    const { listTraceInvestigations, saveTraceInvestigation, openTraceInvestigation, investigationHtml } = await import("../src/watch/traceInvestigation.js");
    const { projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const scope = {agentId, projectId: "view-test"};
    const query = {...scope, kind: "TOOL" as const, limit: 10};
    const id = saveTraceInvestigation(workspace, "Failed tool lookups", query);
    expect(saveTraceInvestigation(workspace, "Failed tool lookups", query)).toBe(id);
    expect(listTraceInvestigations(workspace, scope)).toEqual([{id, name: "Failed tool lookups"}]);
    expect(listTraceInvestigations(workspace, {...scope, projectId: "no-such-view"})).toEqual([]);
    expect(() => openTraceInvestigation(workspace, {...scope, agentId: "other"}, id)).toThrow();
    const first = openTraceInvestigation(workspace, scope, id);
    expect(investigationHtml(first.view, first.page)).toContain("No matching spans");
    const token = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId));
    expect((await send(token, [span(parent), span(child, parent)])).status).toBe(200);
    const live = openTraceInvestigation(workspace, scope, id);
    const html = investigationHtml(live.view, live.page);
    expect(html).toContain("Spans in arrival order");
    expect(html).toContain('<a href="#span-' + live.page.spans[0]!.eventId + '">');
    expect(html).toContain(live.page.spans[1]!.eventHash);
    expect(html).not.toContain(sentinel);
    expect(html).not.toContain("<script");
  });

  test("keeps original IDs for cycles and conflicting parent revisions", async () => {
    const { projectionLeaseRoute, listProjectedSpans } = await import("../src/watch/traceProjection.js");
    const scope = {agentId, projectId: "cycle-test"};
    const token = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId));
    expect((await send(token, [span(parent, child), span(child, parent)])).status).toBe(200);
    expect(listProjectedSpans(workspace, scope).spans.map(s => s.parentState)).toEqual(["cycle", "cycle"]);
    expect((await send(token, [span(parent, undefined, 1)])).status).toBe(200);
    expect(listProjectedSpans(workspace, scope).spans.find(s => s.spanId === child)).toMatchObject({
      parentState: "ambiguous", parentSpanId: parent, displayParentSpanId: null
    });
  });

  test("rejects invalid project markers, malformed IDs and unqualified signals before storing", async () => {
    const { projectionLeaseRoute, listProjectedSpans } = await import("../src/watch/traceProjection.js");
    expect(() => projectionLeaseRoute("bad/id")).toThrow();
    const routes = "/hooks/otlp," + projectionLeaseRoute("strict-check");
    const ambiguous = lease("hook:observe", routes + "," + projectionLeaseRoute("other"));
    const token = lease("hook:observe", routes);
    expect((await send(ambiguous, [span(parent)])).status).toBe(403);
    expect((await send(token, [span(child), span("bad")])).status).toBe(400);
    expect((await post("/v1/logs", JSON.stringify(claudeLogs(1)), {"x-amc-lease": token, "content-type": "application/json"})).status).toBe(403);
    expect(listProjectedSpans(workspace, {agentId, projectId: "strict-check"}).spans).toEqual([]);
  });
  test("admits the issuer-bound deployment region before reading the body and preserves older records", async () => {
    const { projectionLeaseRoute, listProjectedSpans, TRACE_PROJECTION_POLICY_SHA256 } = await import("../src/watch/traceProjection.js");
    const { firstTraceReceipt } = await import("../src/watch/otlpFirstReceipt.js");
    const { writeTraceLease } = await import("../src/watch/otlpSetup.js");
    const { readFileSync } = await import("node:fs");
    const project = "regional-ingress";
    const scope = { workspace, agent: agentId, project };
    const east = "us-east-1", west = "us-west-2";
    const issue = (region?: string) => {
      const path = join(workspace, (region ?? "unbound") + ".lease");
      writeTraceLease({...scope, region}, path, false);
      return readFileSync(path, "utf8").trim();
    };
    const local = issue(), regional = issue(east), foreign = issue(west);
    const generic = lease("hook:observe", "/hooks/otlp");
    const raw = JSON.stringify({resourceSpans:[{resource:{attributes:[attr("cloud.region",{stringValue:west})]},
      scopeSpans:[{spans:[span(child)]}]}]});
    const submit = (token: string, content=raw) => post("/v1/traces", content, {
      "content-type":"application/json","x-amc-lease":token,"x-amc-region":east,"x-amc-otlp-receiver-region":east,
    });
    expect((await submit(local)).status).toBe(200);
    expect((await submit(regional,"invalid")).status).toBe(403);
    const since = 0, query = {...scope, trace:traceId, span:child, since};
    expect(firstTraceReceipt({...query, region:null})).not.toHaveProperty("routingRegion");
    const before = received().length;
    vi.stubEnv("AMC_OTLP_RECEIVER_REGION",east);
    try {
      for (const token of [generic,local,foreign]) expect((await submit(token,"invalid")).status).toBe(403);
      const badMarker = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(project) + "/regions/us//east");
      expect((await submit(badMarker)).status).toBe(403);
      expect(received()).toHaveLength(before);
      expect((await submit(regional)).status).toBe(200);
      expect((await submit(regional)).headers.get("x-amc-otlp-duplicates")).toBe("1");
      expect(received()).toHaveLength(before+1);
      const attested = firstTraceReceipt({...query,region:east});
      expect(attested).toMatchObject({routingRegion:east,integrity:"signed-row-and-sealed-session"});
      expect(firstTraceReceipt({...query,region:west})).toBeNull();
      const spans = listProjectedSpans(workspace,{agentId,projectId:project}).spans;
      expect(spans).toHaveLength(2);
      expect(spans.every(row => row.policySha256 === TRACE_PROJECTION_POLICY_SHA256)).toBe(true);
      expect(received().find(row => row.meta.routingRegion === east)?.body).not.toContain("routingRegion");
      vi.stubEnv("AMC_OTLP_RECEIVER_REGION"," ");
      expect((await submit(regional)).status).toBe(503);
      expect(received()).toHaveLength(before+1);
    } finally { vi.unstubAllEnvs(); }
  });

  test("keeps an archived span whose content is still there", async () => {
    const {projectionLeaseRoute,listProjectedSpans,resolveProjectedSpan} = await import("../src/watch/traceProjection.js");
    const {runRetention} = await import("../src/ops/retention/retentionEngine.js");
    const {loadOpsPolicy} = await import("../src/ops/policy.js");
    const scope = {agentId,projectId:"archive-check"};
    const old = Date.now() - (loadOpsPolicy(workspace).opsPolicy.retention.archivePayloadsAfterDays + 2) * 86_400_000;
    const clock = vi.spyOn(Date,"now").mockReturnValue(old);
    try { expect((await send(lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId)), [span(parent)])).status).toBe(200); }
    finally { clock.mockRestore(); }
    const before = listProjectedSpans(workspace,scope).spans;
    expect(before).toHaveLength(1);
    expect(runRetention({workspace,dryRun:false})).toMatchObject({prunedEventCount:0});
    expect(listProjectedSpans(workspace,scope).spans).toEqual(before);
    expect(resolveProjectedSpan(workspace,{...scope,leaseId:before[0]!.leaseId,eventId:before[0]!.eventId})).toMatchObject({eventId:before[0]!.eventId});
  });

  test("withdraws retained trace content from projection and saved view after the workspace retention workflow", async () => {
    const {projectionLeaseRoute,listProjectedSpans,resolveProjectedSpan} = await import("../src/watch/traceProjection.js");
    const {runRetention} = await import("../src/ops/retention/retentionEngine.js");
    const {loadOpsPolicy} = await import("../src/ops/policy.js");
    const {saveTraceInvestigation,openTraceInvestigation} = await import("../src/watch/traceInvestigation.js");
    const scope = {agentId,projectId:"retention-check"};
    const policy = loadOpsPolicy(workspace).opsPolicy.retention;
    const old = Date.now() - (policy.prunePayloadsAfterDays + 2) * 86_400_000;
    const clock = vi.spyOn(Date,"now").mockReturnValue(old);
    try {
      const token = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId));
      expect((await send(token, [span(parent)])).status).toBe(200);
    } finally { clock.mockRestore(); }
    const source = listProjectedSpans(workspace,scope).spans[0]!;
    const viewId = saveTraceInvestigation(workspace,"Retention readback",scope);
    expect(runRetention({workspace,dryRun:true}).archivedEventCount).toBeGreaterThan(0);
    expect(resolveProjectedSpan(workspace,{...scope,leaseId:source.leaseId,eventId:source.eventId})).toBeTruthy();
    const applied = runRetention({workspace,dryRun:false});
    expect(applied.prunedEventCount).toBeGreaterThan(0);
    expect(resolveProjectedSpan(workspace,{...scope,leaseId:source.leaseId,eventId:source.eventId})).toBeNull();
    expect(openTraceInvestigation(workspace,scope,viewId).page.spans).toEqual([]);
  });

  test("retains numeric retrieval ranks only under explicit issuer enrollment and binds updates to the receipt", async () => {
    const { listProjectedSpans, projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const { collectRetrievalRanks } = await import("../src/watch/retrievalRanks.js");
    const scope = { agentId, projectId: "ranks" };
    const issue = (ranks: boolean) => lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId, { retrievalRanks: ranks }));
    const base = issue(false), ranked = issue(true);
    const retriever = { ...span(child), attributes: [
      attr("openinference.span.kind", {stringValue: "RETRIEVER"}),
      attr("retrieval.documents.4.document.id", {stringValue: sentinel}),
      attr("retrieval.documents.0.document.content", {stringValue: sentinel}),
      attr("retrieval.documents.0.document.score", {doubleValue: 0}),
    ] };
    expect((await send(base, [retriever])).status).toBe(200);
    expect(listProjectedSpans(workspace, scope).spans[0]).not.toHaveProperty("retrieval");
    expect((await send(ranked, [retriever, retriever])).headers.get("x-amc-otlp-recorded")).toBe("1");
    const original = listProjectedSpans(workspace, scope).spans.find(row => row.retrieval)!;
    expect(original.retrieval).toMatchObject({truncated: false, documents:[{rank:1,score:0},{rank:5,score:null}]});
    retriever.attributes.push(attr("retrieval.documents.4.document.score", {doubleValue:-0.25}));
    expect((await send(ranked, [retriever])).headers.get("x-amc-otlp-recorded")).toBe("1");
    expect(listProjectedSpans(workspace, scope).spans.some(row => row.eventId !== original.eventId && row.retrieval?.documents[1]?.score === -0.25)).toBe(true);
    expect(JSON.stringify(received().filter(row => row.meta.projectId === scope.projectId))).not.toContain(sentinel);
    expect(collectRetrievalRanks(Array.from({length:35}, (_,i) => attr("retrieval.documents."+i+".document.metadata",{stringValue:sentinel})))).toMatchObject({truncated:true,documents:expect.any(Array)});
    const conflict = collectRetrievalRanks([...retriever.attributes, attr("retrieval.documents.0.document.score",{intValue:"-2"})]);
    expect(conflict.documents[0]).toEqual({rank:1,score:null});
  });

  test("rejects raw duplicate object members across a structured batch and preserves legacy acceptance", async () => {
    const { listProjectedSpans, projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const scope = { agentId, projectId: "ambiguous-wire" };
    const grant = (mode: true | "structured") => lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId, { retrievalRanks: mode }));
    const structured = grant("structured");
    const old = grant(true);
    const marker = attr("gen_ai.operation.name", { stringValue: "retrieval" });
    const documents = attr("gen_ai.retrieval.documents", {arrayValue:{values:[
      {kvlistValue:{values:[attr("score", { doubleValue: 0 })]}}
    ]}});
    const wire = (attributes: ReturnType<typeof attr>[]) => JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[
      span(parent), { ...span(child), attributes }
    ]}]}]});
    const submit = (body: string, token: string) => post("/v1/traces", body, {"x-amc-lease": token, "content-type": "application/json"});
    const score = wire([marker,documents]).replace('"doubleValue":0', '"doubleValue":1,"doubleValue":0');
    const kind = wire([marker]).replace('"stringValue":"retrieval"', '"stringValue":"chat","stringValue":"retrieval"');
    for (const raw of [score,kind]) {
      const response = await submit(raw, structured);
      expect(response.status).toBe(400);
      expect(JSON.parse(response.text)).toEqual({code:400,message:"Structured trace JSON must use unique object member names."});
    }
    expect(listProjectedSpans(workspace,scope).spans).toHaveLength(0);
    expect((await submit(kind,old)).status).toBe(200);
    expect(listProjectedSpans(workspace,scope).spans).toHaveLength(2);
  });

  test("qualifies explicit retrieval documents through new signed enrollment, source lookup and table rendering", async () => {
    const { listProjectedSpans, resolveProjectedSpan, projectionLeaseRoute } = await import("../src/watch/traceProjection.js");
    const { saveTraceInvestigation, openTraceInvestigation, investigationHtml } = await import("../src/watch/traceInvestigation.js");
    const { structuredRetrievalRankPolicy } = await import("../src/watch/retrievalRanks.js");
    const scope = { agentId, projectId: "structured-ranks" };
    const oldToken = lease("hook:observe", "/hooks/otlp," + projectionLeaseRoute(scope.projectId, { retrievalRanks: true }));
    const { writeTraceLease } = await import("../src/watch/otlpSetup.js");
    const leaseFile = join(workspace, "structured-retrieval.token");
    writeTraceLease({ workspace, agent: agentId, project: scope.projectId, retrievalRanks: "structured" }, leaseFile, false);
    const token = readFileSync(leaseFile, "utf8").trim();
    const marker = attr("gen_ai.operation.name", { stringValue: "retrieval" });
    const value = { arrayValue: { values: [
      { kvlistValue: { values: [attr("id",{stringValue:sentinel}), attr("score",{doubleValue:0})] } },
      { kvlistValue: { values: [attr("embeddings",{arrayValue:{values:[{doubleValue:0.9876543}]}})] } },
    ] } };
    const batch = { ...span(child), attributes: [marker, attr("gen_ai.retrieval.documents",value)] };
    expect((await send(oldToken,[batch])).status).toBe(413);
    const jsonSource = attr("gen_ai.retrieval.documents",{stringValue:JSON.stringify([{id:sentinel,score:0},{id:sentinel}])});
    expect((await send(oldToken,[{...batch,attributes:[marker,jsonSource]}])).status).toBe(200);
    expect((await send(token,[{...batch,attributes:[marker,attr("other",value)]}])).status).toBe(413);
    const deep = { deeper: Array.from({length:17}).reduce<unknown>(nested => ({ deeper: nested }), sentinel) };
    const tooDeep = { arrayValue: { values: [{ kvlistValue: { values: [attr("metadata", deep)] } }] } };
    expect((await send(token,[{...batch,attributes:[marker,attr("gen_ai.retrieval.documents",tooDeep)]}])).status).toBe(413);
    expect(listProjectedSpans(workspace,scope).spans[0]).not.toHaveProperty("retrieval");
    expect((await send(token,[batch,batch])).headers.get("x-amc-otlp-recorded")).toBe("1");
    const first = listProjectedSpans(workspace,scope).spans.find(row => row.retrieval)!;
    const expected = { policySha256:structuredRetrievalRankPolicy, truncated:false, documents:[{rank:1,score:0},{rank:2,score:null}] };
    expect(first).toMatchObject({kind:"RETRIEVER",retrieval:expected});
    expect(resolveProjectedSpan(workspace,{...scope,eventId:first.eventId,leaseId:first.leaseId})?.retrieval).toEqual(expected);
    const equivalent = {...batch,attributes:[marker,jsonSource]};
    expect((await send(token,[equivalent])).headers.get("x-amc-otlp-recorded")).toBe("0");
    const viewId = saveTraceInvestigation(workspace,"Ranked results",scope);
    const {view,page} = openTraceInvestigation(workspace,scope,viewId);
    const html = investigationHtml(view,page);
    expect(html).toContain('<th scope="row">1</th><td>0</td>');
    expect(html).toContain('<th scope="row">2</th><td>Unavailable</td>');
    const evidence = JSON.stringify(received().filter(row => row.meta.projectId === scope.projectId));
    for (const privateValue of [sentinel,"0.9876543","embeddings"]) {
      expect(evidence).not.toContain(privateValue);
      expect(html).not.toContain(privateValue);
    }
  });

});
