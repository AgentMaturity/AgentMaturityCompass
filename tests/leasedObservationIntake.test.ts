/**
 * Watch review (BLOCKER): every leased route that records observations (Claude Code and Codex session hooks, OTLP) passes
 * the same hook audit latch and an intake cap (src/bridge/leasedObservation.ts): the hooks the one of tool observations,
 * telemetry its own. Over a cap the answer is 429 and nothing of the request is stored but a signed row that says so;
 * while latched every route answers 503; a failed write for a registered session latches the workspace, as
 * recordHookAudit's does.
 */
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { admitObservation, intakeBackpressure, REFUSED_TELEMETRY_KIND } from "../src/bridge/claudeCodeObservations.js";
import { handleCodexObserveHttp, CODEX_OBSERVE_PATH } from "../src/bridge/codexObserveHttp.js";
import { hookAuditLatchState } from "../src/bridge/hookAuditLatch.js";
import { OBSERVATION_LIMITS, TELEMETRY_LIMITS } from "../src/bridge/hookIntake.js";
import { handleSessionHookHttp, recordSessionEvent, SESSION_HOOK_PATH } from "../src/bridge/sessionObservations.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../src/ledger/ledger.js";
import { listenWithTimeouts } from "../src/studio/serverTimeouts.js";
import { refusedTelemetry } from "../src/watch/otlpFirstReceipt.js";
import { handleOtlpHttp, isOtlpPath, OTLP_LIMITS } from "../src/watch/otlpReceiver.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { agentId, claudeWorkspace, recorded } from "./helpers/claudeCodeHookFixtures.js";
import { removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

let server: Server;
let base = "";
let workspace = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (isOtlpPath(url.pathname)) void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
    else if (url.pathname === SESSION_HOOK_PATH) void handleSessionHookHttp({ workspace, req, res, url });
    else if (url.pathname === CODEX_OBSERVE_PATH) void handleCodexObserveHttp({ workspace, req, res, url });
    else { res.writeHead(404); res.end(); }
  });
  await listenWithTimeouts(server, 0, "127.0.0.1", { requestTimeout: 120_000 });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise((done) => server.close(done)); });
afterEach(() => removeFixtureWorkspaces());

const freshWorkspace = () => {
  workspace = claudeWorkspace();
  ensureLeaseRevocationStore(workspace);
  return issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttl: "10m", scopes: "hook:observe",
    routes: "/hooks", models: "*", rpm: 1000, tpm: 1 }).token;
};
const otlpLogs = (records: number) => JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: records }, (_, i) => ({
  timeUnixNano: `${1_700_000_000_000 + i}000000`, body: { stringValue: "claude_code.user_prompt" }, attributes: [{ key: "event.name", value: { stringValue: "user_prompt" } }],
})) }] }] });
const post = async (path: string, token: string, body: string, headers: Record<string, string> = {}) => {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: { "x-amc-lease": token, "content-type": "application/json", ...headers }, body });
  return { status: response.status, text: await response.text() };
};
const countRows = (auditType: string) => {
  const ledger = openLedger(workspace);
  try {
    return (ledger.db.prepare("SELECT COUNT(*) AS n FROM evidence_events WHERE json_extract(meta_json, '$.auditType') = ?").get(auditType) as { n: number }).n;
  } finally {
    ledger.close();
  }
};
const sessionEvent = (session: string) => JSON.stringify({ hook_event_name: "Stop", session_id: session, stop_hook_active: false });
const codexEvent = JSON.stringify({ hook_event_name: "SessionStart", session_id: "codex-s", source: "startup" });

describe("intake caps on the session and OTLP routes", () => {
  /** Counts all but `left` records of the agent's telemetry minute, without sending them. */
  const fillMinute = (left: number) => admitObservation({ workspace, agentId, leaseId: "lease_fill", sessionId: "otlp", provider: "otlp", now: Date.now(),
    count: TELEMETRY_LIMITS.session! - left });
  /** What AMC wrote about refused telemetry, oldest first. */
  const refusals = () => {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      return (ledger.db.prepare("SELECT id, meta_json FROM evidence_events WHERE json_extract(meta_json, '$.kind') IN (?, 'amc.otlp-intake-summary/v1') ORDER BY rowid")
        .all(REFUSED_TELEMETRY_KIND) as Array<{ id: string; meta_json: string }>).map(({ id, meta_json }) => {
        expect(verifyEvidenceEventIntegrity({ ledger, eventId: id, requireReceipt: true, requireSealedSession: true }).ok).toBe(true);
        return JSON.parse(meta_json) as Record<string, unknown>;
      });
    } finally { ledger.close(); }
  };

  test("OTLP: the batch that OpenTelemetry's exporters send by default (512 records) is recorded whole", async () => {
    const token = freshWorkspace();
    expect((await post("/v1/logs", token, otlpLogs(512))).status).toBe(200);
    expect(countRows("OTLP_RECEIVED")).toBe(512);
    expect(refusals()).toEqual([]);
  });

  test("OTLP: a request that does not fit into the agent's minute is refused whole, counted whole in a signed row, and uses nothing of the minute", async () => {
    const token = freshWorkspace();
    fillMinute(30);
    const response = await fetch(`${base}/v1/logs`, { method: "POST", headers: { "x-amc-lease": token, "content-type": "application/json" }, body: otlpLogs(31) });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await response.text()).toContain("nothing of this request was recorded");
    expect(countRows("OTLP_RECEIVED")).toBe(0);
    expect(refusals()).toEqual([expect.objectContaining({ kind: "amc.otlp-intake-summary/v1", cap: "session", count: 31, agentId })]);

    // The 30 records left are still free, for metric data points under another lease of the same agent too.
    const other = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttl: "10m", scopes: "hook:observe",
      routes: "/hooks", models: "*", rpm: 1000, tpm: 1 }).token;
    const metrics = JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "claude_code.token.usage", unit: "tokens", sum: { dataPoints:
      Array.from({ length: 30 }, (_, i) => ({ asInt: String(i), timeUnixNano: `${1_700_000_000_000 + i}000000`, attributes: [{ key: "type", value: { stringValue: "input" } }] })) } }] }] }] });
    expect((await post("/v1/metrics", other, metrics)).status).toBe(200);
    expect(countRows("OTLP_RECEIVED")).toBe(30);
    // Spans share the count: the minute is full now.
    const span = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "a".repeat(32), spanId: "b".repeat(16), name: "shared.count", kind: 1,
      startTimeUnixNano: "1000000", endTimeUnixNano: "2000000" }] }] }] });
    expect((await post("/v1/traces", token, span)).status).toBe(429);
    expect(countRows("OTLP_RECEIVED")).toBe(30);
    // Another agent's telemetry has its own minute.
    const stranger = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "another-agent", ttl: "10m", scopes: "hook:observe",
      routes: "/hooks", models: "*", rpm: 1000, tpm: 1 }).token;
    expect((await post("/v1/logs", stranger, otlpLogs(5))).status).toBe(200);
  });

  test("OTLP: telemetry over its limit refuses no hook observation and denies no call", async () => {
    const token = freshWorkspace(), sessionId = String(recorded("SessionStart-startup", workspace).session_id), now = Date.now();
    // Every agent together fills the workspace's telemetry minute: hooks counted on the same workspace counter before.
    for (let agent = 0; agent * TELEMETRY_LIMITS.session! < TELEMETRY_LIMITS.workspace!; agent += 1) {
      admitObservation({ workspace, agentId: `busy-${agent}`, leaseId: "lease_busy", sessionId: "otlp", provider: "otlp", now, count: TELEMETRY_LIMITS.session! });
    }
    expect((await post("/v1/logs", token, otlpLogs(1))).status).toBe(429);
    expect(refusals()).toEqual([expect.objectContaining({ cap: "workspace", count: 1 })]);
    expect(admitObservation({ workspace, agentId, leaseId: "lease_hook", sessionId, provider: "claude-code", now })).toEqual({ registered: true });
    expect(intakeBackpressure({ workspace, agentId, leaseId: "lease_hook", sessionId, now })).toBeNull();
  });

  test("OTLP: a request refused for its size or form leaves one signed row with the answer and, where AMC counted them, its records", async () => {
    const token = freshWorkspace();
    const sent: Array<[string, string, Record<string, string>, number, number | null, string]> = [
      ["/v1/logs", otlpLogs(OTLP_LIMITS.records + 1), {}, 413, OTLP_LIMITS.records + 1, "more than 512 records"],
      ["/v1/logs", " ".repeat(OTLP_LIMITS.bodyBytes + 1), {}, 413, null, "larger than 4 MiB"],
      ["/v1/logs", "{", {}, 400, null, "is not JSON"],
      ["/v1/logs", otlpLogs(1).replace("resourceLogs", "resource_logs"), {}, 400, null, "has no resourceLogs list"],
      ["/v1/logs", "x", { "content-type": "application/x-protobuf" }, 415, null, "logs and metrics are read as JSON only"]
    ];
    for (const [path, body, headers, status, , words] of sent) {
      const answer = await post(path, token, body, headers);
      expect(answer.status).toBe(status);
      expect(answer.text).toContain(words);
    }
    const rows = refusals();
    expect(rows.map(({ kind, status, records }) => ({ kind, status, records }))).toEqual(sent.map(([, , , status, records]) => ({ kind: REFUSED_TELEMETRY_KIND, status, records })));
    for (const [index, row] of rows.entries()) {
      expect(row).toMatchObject({ agentId, refusedTelemetrySchemaVersion: 1 });
      expect(row.reason).toContain(sent[index]![5]);
    }
    expect(countRows("OTLP_RECEIVED")).toBe(0);
    // An empty export and one with no lease lose nothing AMC could name, so neither leaves a row.
    expect((await post("/v1/logs", token, "{}")).status).toBe(200);
    expect((await post("/v1/logs", "invalid", otlpLogs(1))).status).toBe(401);
    expect(refusals()).toHaveLength(sent.length);
    expect(refusedTelemetry({ workspace, agent: agentId, since: 0 })).toHaveLength(sent.length);
    expect(refusedTelemetry({ workspace, agent: agentId, since: 0 })[0]).toMatchObject({ status: 415, records: null });
    expect(refusedTelemetry({ workspace, agent: "another-agent", since: 0 })).toEqual([]);
  });

  test("session events past the session cap answer 429 on the Claude Code and Codex routes and are not recorded", async () => {
    const token = freshWorkspace();
    for (const provider of ["claude-code", "codex"] as const) {
      // The cap is the one tool observations of an unregistered session share; fill it as they would.
      admitObservation({ workspace, agentId, leaseId: "lease_cap", sessionId: "unknown", provider, now: Date.now(), count: OBSERVATION_LIMITS.session! });
      expect(() => recordSessionEvent({ workspace, agentId, provider, leaseId: "lease_cap", rawInput: "{}" })).toThrowError(expect.objectContaining({ statusCode: 429 }));
    }
    expect((await post(SESSION_HOOK_PATH, token, sessionEvent("s-any"))).status).toBe(429);
    expect((await post(CODEX_OBSERVE_PATH, token, codexEvent)).status).toBe(429);
    expect(countRows("HOOK_SESSION_EVENT")).toBe(0);
  });
});

describe("the hook audit latch on the session and OTLP routes", () => {
  test("a failed session-event write for a registered session latches the workspace; then every route answers 503", async () => {
    const token = freshWorkspace();
    const registered = String(recorded("SessionStart-startup", workspace).session_id);
    const ledger = openLedger(workspace);
    ledger.db.exec("CREATE TRIGGER test_failing_writer BEFORE INSERT ON evidence_events BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END");
    ledger.close();
    expect(() => recordSessionEvent({ workspace, agentId, provider: "claude-code", leaseId: "lease_latch", rawInput: sessionEvent(registered) }))
      .toThrowError(expect.objectContaining({ statusCode: 503 }));
    const repair = openLedger(workspace);
    repair.db.exec("DROP TRIGGER test_failing_writer");
    repair.close();
    expect(hookAuditLatchState(workspace).latched).toBe(true);
    for (const [path, body] of [["/v1/logs", otlpLogs(1)], [SESSION_HOOK_PATH, sessionEvent(registered)], [CODEX_OBSERVE_PATH, codexEvent]] as const) {
      const answer = await post(path, token, body);
      expect(answer.status).toBe(503);
      expect(answer.text).toContain("latched");
    }
    expect(countRows("OTLP_RECEIVED") + countRows("HOOK_SESSION_EVENT")).toBe(0);
  });

  test("a failed write for a session with no registration is refused but does not latch, as for tool observations", () => {
    freshWorkspace();
    const ledger = openLedger(workspace);
    ledger.db.exec("CREATE TRIGGER test_failing_writer BEFORE INSERT ON evidence_events BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END");
    ledger.close();
    expect(() => recordSessionEvent({ workspace, agentId, provider: "codex", leaseId: "lease_latch", rawInput: codexEvent }))
      .toThrowError(expect.objectContaining({ statusCode: 503 }));
    expect(hookAuditLatchState(workspace).latched).toBe(false);
  });
});
