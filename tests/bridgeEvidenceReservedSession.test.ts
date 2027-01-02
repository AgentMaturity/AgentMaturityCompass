import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { Ledger, openLedger } from "../src/ledger/ledger.js";
import { effectiveTrustTier, evidenceProducer, readerTrustFor } from "../src/claims/evidenceProvenance.js";
import { parseEvidenceEvent } from "../src/diagnostic/gates.js";
import { issueLeaseToken } from "../src/leases/leaseSigner.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

/**
 * HP-18: `/bridge/evidence` and `/bridge/telemetry` take their session ID from the lease holder. A row the agent writes into a memory review
 * session would hold every reviewed memory item for good (the ledger is append-only), so those IDs are refused.
 */
let root: string;
let url: string;
let lease: string;
let close: () => Promise<void>;
let workspace: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amc-bridge-reserved-"));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "bridge-reserved-session-fixture");
  workspace = join(root, "workspace");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  lease = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttlMs: 30 * 60_000, scopes: ["gateway:llm"], routeAllowlist: ["/"],
    modelAllowlist: ["*"], maxRequestsPerMinute: 60, maxTokensPerMinute: 100_000, maxCostUsdPerDay: null }).token;
  const runtime = await startBridgeServer({ workspace, host: "127.0.0.1", port: 0, gatewayBaseUrl: "http://127.0.0.1:1", maxRequestBytes: 4096 });
  close = runtime.close;
  const address = runtime.server.address();
  if (!address || typeof address === "string") throw new Error("bridge did not bind");
  url = `http://127.0.0.1:${address.port}/bridge/evidence`;
});
afterAll(async () => { await close?.(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const post = async (route: "evidence" | "telemetry", sessionId: string, token = lease, complete?: unknown) => {
  const body = route === "evidence" ? { event_type: "note", session_id: sessionId, payload: {}, complete }
    : { sessionId, eventType: "agent_process_exited", payload: { auditType: "REASONING_MEMORY_REVIEW", decision: "accept" } };
  const response = await fetch(url.replace("/evidence", `/${route}`), { method: "POST", headers: { "content-type": "application/json", "x-amc-lease": token },
    body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};
const sessionsNamed = (sessionId: string) => {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return [ledger.db.prepare("SELECT count(*) AS n FROM sessions WHERE session_id = ?").get(sessionId),
      ledger.db.prepare("SELECT count(*) AS n FROM evidence_events WHERE session_id = ?").get(sessionId)];
  } finally { ledger.close(); }
};

test.each([["evidence", "memory-review-x"], ["evidence", "memory-baseline-x"], ["telemetry", "memory-review-y"], ["telemetry", "memory-baseline-y"]] as const)(
  "refuses a lease holder's %s in the reserved session %s and writes nothing", async (route, sessionId) => {
    const result = await post(route, sessionId);
    expect(result.status).toBe(400);
    expect(String(result.body.error)).toContain(`MEMORY_REVIEW_SESSION_RESERVED: only a person's memory review writes session ${sessionId}`);
    expect(sessionsNamed(sessionId)).toEqual([{ n: 0 }, { n: 0 }]);
  });

test.each(["evidence", "telemetry"] as const)("still takes %s in an ordinary session", async (route) => {
  expect((await post(route, `agent-session-${route}`)).status).toBe(200);
  expect(sessionsNamed(`agent-session-${route}`)).toEqual([{ n: 1 }, { n: 1 }]);
});

test.each(["telemetry", "evidence"] as const)("a signed %s receipt keeps the sender's account self-reported", async route => {
  const sessionId = `declared-${route}`;
  const { status, body } = await post(route, sessionId);
  expect(status).toBe(200);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const event = ledger.getAllEvents().find(row => row.id === body.eventId)!;
    expect(event.writer_sig).toBeTruthy();
    expect(event.writer_sig).not.toBe("unsigned");
    expect(event.event_type).toBe(route === "telemetry" ? "agent_process_exited" : "artifact");
    expect(JSON.parse(event.meta_json)).toMatchObject({ source: "bridge-report", trustTier: "SELF_REPORTED", agentId: "default" });
    expect(evidenceProducer(event)).toBe("external-report");
    expect(parseEvidenceEvent(event).trustTier).toBe("SELF_REPORTED");
  } finally { ledger.close(); }
});

test.each(["telemetry", "evidence"] as const)("a %s report cannot add to or seal a supervisor session", async route => {
  const sessionId = `supervisor-${route}`;
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({sessionId, runtime: "any", binaryPath: "amc-supervisor", binarySha256: "1".repeat(64)});
    expect((await post(route, sessionId)).status).toBe(400);
    expect(sessionsNamed(sessionId)).toEqual([{n: 1}, {n: 0}]);
    expect(ledger.getSessionById(sessionId)?.ended_ts).toBeNull();
  } finally { ledger.close(); }
});

test("only the original lease may extend an open report and a closed one stays closed", async () => {
  const id = "sender-declaration";
  const other = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttlMs: 30 * 60_000,
    scopes: ["gateway:llm"], routeAllowlist: ["/"], modelAllowlist: ["*"], maxRequestsPerMinute: 60,
    maxTokensPerMinute: 100_000, maxCostUsdPerDay: null }).token;
  expect((await post("evidence", id)).status).toBe(200);
  expect((await post("evidence", id, other, true)).status).toBe(400);
  expect((await post("telemetry", id, other)).status).toBe(400);
  expect((await post("telemetry", id)).status).toBe(200);
  expect((await post("evidence", id)).status).toBe(400);
  expect(sessionsNamed(id)).toEqual([{n: 1}, {n: 2}]);
});

test("only the reporting lease can finish a declaration and only with a boolean", async () => {
  const id = "report-finished";
  const unprivileged = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttlMs: 30 * 60_000,
    scopes: ["toolhub:intent"], routeAllowlist: ["/"], modelAllowlist: ["*"], maxRequestsPerMinute: 60,
    maxTokensPerMinute: 100_000, maxCostUsdPerDay: null }).token;
  expect((await post("evidence", id, unprivileged, true)).status).toBe(403);
  for (const invalid of [null, 1, "false"]) {
    expect((await post("evidence", id, lease, invalid)).status).toBe(400);
  }
  expect(sessionsNamed(id)).toEqual([{ n: 0 }, { n: 0 }]);
  expect((await post("evidence", id, lease, false)).status).toBe(200);
  expect((await post("evidence", id, lease, true)).status).toBe(200);
  expect((await post("evidence", id)).status).toBe(400);
  expect(sessionsNamed(id)).toEqual([{ n: 1 }, { n: 2 }]);
});

test("recognizes the old bridge report shapes without rewriting a signature or demoting the adapter", () => {
  const reader = readerTrustFor(workspace);
  const old = { trustTier: "OBSERVED", agentId: "default" };
  for (const meta of [old, { ...old, correlationId: null, runId: "run", provider: null }]) {
    const row = { runtime: "any", event_type: "agent_process_started", meta_json: JSON.stringify(meta) } as const;
    expect(effectiveTrustTier(row, reader)).toBe("SELF_REPORTED");
    expect(evidenceProducer(row)).toBe("external-report");
    expect(effectiveTrustTier({ ...row, meta_json: JSON.stringify({ ...meta, adapterId: "generic-cli" }) }, reader)).toBe("OBSERVED");
    expect(effectiveTrustTier({ ...row, event_type: "llm_request" }, reader)).toBe("OBSERVED");
  }
});


test("a sample label cannot count as an observation", () => {
  const row = { meta_json: JSON.stringify({ source: "sample", trustTier: "OBSERVED" }) };
  expect(evidenceProducer(row)).toBe("synthetic");
  expect(effectiveTrustTier(row, readerTrustFor(workspace))).toBeNull();
});

test("the TypeScript SDK closes a one-event report without trusting a redirect", async () => {
  const { sendBridgeTelemetry } = await import("../src/sdk/amcTelemetry.js");
  const sessionId = "typescript-sdk-report";
  const bridgeUrl = new URL(url).origin;
  await sendBridgeTelemetry({ bridgeUrl, token: lease,
    event: { sessionId, eventType: "agent_stdout", complete: true, payload: "sample" },
    fetchImpl: async (input, options) => {
      expect(options?.redirect).toBe("error");
      return fetch(input, options);
    }
  });
  expect(sessionsNamed(sessionId)).toEqual([{ n: 1 }, { n: 1 }]);
  expect((await post("telemetry", sessionId)).status).toBe(400);
});

test("a failed first append cannot leave an empty session", async () => {
  const spy = vi.spyOn(Ledger.prototype, "appendEvidence").mockImplementationOnce(() => { throw Error("fixture write refusal"); });
  try {
    expect((await post("evidence", "failed-report")).status).toBe(400);
    expect(spy).toHaveBeenCalledOnce();
    expect(sessionsNamed("failed-report")).toEqual([{ n: 0 }, { n: 0 }]);
  } finally { spy.mockRestore(); }
});
