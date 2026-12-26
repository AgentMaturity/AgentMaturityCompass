import Database from "better-sqlite3";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as agentRunReport from "../src/agent/runReport.js";
import { createMonitoringReport, readMonitoringReport, renderMonitoringReportHtml, verifyMonitoringReport } from "../src/lifecycle/monitoringReport.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runDriftCheck, runDriftCheckForAuthority } from "../src/drift/driftDetector.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { activateKillSwitch, releaseKillSwitch } from "../src/runtime/killSwitch.js";
import { approvalRequestBindingDigest, createApprovalRequestRecord, recordApprovalDecision } from "../src/approvals/approvalChainStore.js";
import { callStops, reportPath } from "./helpers/stopRoutes.js";
import type { Incident } from "../src/incidents/incidentTypes.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import { legacyLedgerRowKeys } from "../src/keys/operationalLedgerReader.js";
import { computeIncidentHash, createIncidentStore, verifyIncidentSignature } from "../src/incidents/incidentStore.js";
import { manifestDigest, type AgentVersionManifest } from "../src/lifecycle/versionManifest.js";
import { SessionService } from "../src/session/sessionService.js";
import { recordHighWater, workspaceScope } from "../src/keys/highWater.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const dirs: string[] = [];
const hostile = `</pre><script>alert(1)</script><img src="https://example.invalid/x" onerror="alert(2)">`;
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "amc-monitoring-")));
  const workspace = temp(), amcHome = temp();
  dirs.push(workspace, amcHome);
  vi.stubEnv("AMC_HOME", amcHome);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace); // the operator pins the monitor key recorded at creation
  return { workspace, agentId: "default", since: Date.now() - 1_000, until: Date.now() + 60_000 };
}

function open(workspace: string, agentId = "default", stamp?: Record<string, unknown>) {
  const session = new SessionService(workspace);
  if (stamp) session.stampEveryRow(stamp);
  session.open({ agentId, harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "a".repeat(64) });
  return session;
}

function turn(session: SessionService) {
  session.startTurn({ trigger: "user" });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
}

function denial(session: SessionService, guard = "signed allow-list") {
  return session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
    auditType: "TOOL_CALL_DENIED", trustTier: "OBSERVED", agentId: "default", denialGuard: guard, actionClass: "WRITE_HIGH"
  } });
}

it("counts sealed sessions and only in-scope verified denial rows", async () => {
  const params = fixture();
  const session = open(params.workspace), other = open(params.workspace, "other");
  const refused = open(params.workspace);
  refused.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "AGENT_UPDATE_POLICY_DECISION", agentId: params.agentId,
    manifest: null, versionDigest: null, lastApprovedVersionDigest: null, approvedAt: null, outcome: null, decision: "refuse",
    policySha256: null, approvalId: null, suiteResultSha256: null, missing: "Policy is unreadable." } });
  refused.close({ reason: "error" });
  denial(session);
  denial(other, "wrong agent session");
  turn(session);
  session.close({ reason: "completed" });
  other.close({ reason: "completed" });
  const batch = vi.spyOn(agentRunReport, "verifyAgentRuns");
  const artifact = await createMonitoringReport(params).finally(() => {
    try { expect(batch).not.toHaveBeenCalled(); }
    finally { batch.mockRestore(); }
  });
  expect(artifact.report.sessions.verified).toBe(2);
  expect(artifact.report.sessions.ran).toBe(1);
  expect(artifact.report.denials).toEqual([{ guard: "agent-update-policy", actionClass: "session-start", count: 1 },
    { guard: "signed allow-list", actionClass: "WRITE_HIGH", count: 1 }]);
});

it("uses the session index to identify native sessions in the report window", async () => {
  const params = fixture();
  const session = open(params.workspace);
  session.close({ reason: "completed" });
  const prepare = vi.spyOn(Database.prototype, "prepare");
  let inventory: string | undefined;
  try {
    await createMonitoringReport(params);
    inventory = prepare.mock.calls.map(([sql]) => sql).find(sql => sql.includes("AS opening") && sql.includes("AS period"));
  } finally { prepare.mockRestore(); }
  expect(inventory).toBeDefined();
  const ledger = openLedger(params.workspace);
  try {
    const plan = ledger.db.prepare(`EXPLAIN QUERY PLAN ${inventory!}`).all(params.since, params.until, 50_001) as { detail: string }[];
    expect(plan.map(row => row.detail).join("\n")).toMatch(/SEARCH opening (?:EXISTS )?USING INDEX idx_events_session_ts \(session_id=\?\)/);
  } finally { ledger.close(); }
});

it("refuses more than 50,000 native sessions before signing a partial report", async () => {
  const params = fixture();
  const ids = Array.from({ length: 50_001 }, (_, id) => ({ id: `limit-test-${id}` }));
  const original = Database.prototype.prepare;
  const prepare = vi.spyOn(Database.prototype, "prepare").mockImplementation(function (this: Database.Database, sql) {
    const statement = original.call(this, sql);
    if (sql.includes("AS opening") && sql.includes("AS period")) vi.spyOn(statement, "all").mockReturnValue(ids);
    return statement;
  });
  try {
    await expect(createMonitoringReport(params)).rejects.toThrow(/50,000 native sessions.*narrower time window/i);
  } finally { prepare.mockRestore(); }
});

it("uses the complete ledger proof for an affected fork and checks only that fork", async () => {
  const params = fixture();
  const ordinary = open(params.workspace), fork = open(params.workspace);
  fork.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_FORK_AFTER_REWIND",
    rewindEventId: "unavailable-rewind", parentSessionId: ordinary.sessionId } });
  fork.close({ reason: "completed" });
  ordinary.close({ reason: "completed" });
  const batch = vi.spyOn(agentRunReport, "verifyAgentRuns");
  try {
    const artifact = await createMonitoringReport(params);
    expect(batch.mock.calls.map(([, ids]) => ids)).toEqual([[fork.sessionId]]);
    expect(artifact.report.sessions.records.map(row => row.sessionId)).toEqual([ordinary.sessionId]);
    expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "session", id: fork.sessionId }));
  } finally { batch.mockRestore(); }
});

const erasureReference = { requestId: "fixture-request", erasedTs: 1, latest: true,
  carrierEventId: "fixture-attachment", commitmentEventId: "fixture-commitment" };

it.each([
  { name: "signed erasure alongside quarantine", findings: { status: "verified-with-quarantine", erasedReferences: [erasureReference],
    quarantinedSessions: ["quarantined-fixture"], rollbackChecked: true },
    reason: "A model input was erased under a signed request. AMC could not rebuild the recorded model request." },
  { name: "restored input", findings: { status: "restored-after-erasure", erasedReferences: [erasureReference],
    restoredAfterErasure: [{ reference: erasureReference.carrierEventId, requestId: erasureReference.requestId, erasedAt: "1970-01-01T00:00:00.001Z" }] },
    reason: "A model input erased under a signed request is present again." },
  { name: "unanchored erasure record", findings: { unanchoredErasureRecords: [{ ...erasureReference, presence: "present" }] },
    reason: "A signed erasure record names a model input. Its monitor key needs an independent pin." }
] as const)("names a $name in a complete ledger proof without counting the session", async ({ findings, reason }) => {
  const params = fixture();
  const parent = open(params.workspace), fork = open(params.workspace);
  const id = fork.sessionId;
  fork.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_FORK_AFTER_REWIND",
    rewindEventId: "fixture-rewind", parentSessionId: parent.sessionId } });
  denial(fork);
  fork.close({ reason: "completed" });
  parent.close({ reason: "completed" });
  const [proof] = await agentRunReport.verifyAgentRuns(params.workspace, [id]);
  const anchored = !("unanchoredErasureRecords" in findings);
  const batch = vi.spyOn(agentRunReport, "verifyAgentRuns").mockResolvedValueOnce([{
    ...proof!, ok: false, integrityOk: anchored, sessionChainErrors: [], trustRoot: { ...proof!.trustRoot, anchored }, ...findings
  }]);
  try {
    const { report } = await createMonitoringReport(params);
    expect(report.sessions.records.map(row => row.sessionId)).toEqual([parent.sessionId]);
    expect(report.denials).toEqual([]);
    expect(report.gaps.unverified).toContainEqual({ evidenceKind: "session", id, reason });
  } finally { batch.mockRestore(); }
});

it("names an unverified session and excludes evidence after a signed row is edited", async () => {
  const params = fixture();
  const session = open(params.workspace);
  const denied = denial(session);
  session.close({ reason: "completed" });
  const ledger = openLedger(params.workspace);
  try {
    ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
    ledger.db.prepare("UPDATE evidence_events SET meta_json = '{}' WHERE id = ?").run(denied.eventId);
  } finally { ledger.close(); }
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.sessions.verified).toBe(0);
  expect(artifact.report.denials).toEqual([]);
  // M2-5: an edited signed row makes the whole ledger not clean, so the report names that and counts nothing as verified.
  expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "ledger", reason: expect.stringContaining("not clean enough to rely on") }));
});

it("counts no session as verified, not even a healthy one, when other evidence in the ledger does not verify (M2-5)", async () => {
  const params = fixture();
  const older = open(params.workspace, "other");
  const outside = denial(older);
  older.close({ reason: "completed" });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  try {
    const scope = { ...params, since: Date.now(), until: Date.now() + 1_000 };
    const healthy = open(params.workspace), damaged = open(params.workspace);
    const bad = denial(damaged, "excluded");
    const damagedId = damaged.sessionId;
    damaged.close({ reason: "completed" });
    denial(healthy);
    turn(healthy);
    healthy.close({ reason: "completed" });
    const ledger = openLedger(params.workspace);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      ledger.db.prepare("UPDATE evidence_events SET meta_json = '{}' WHERE id IN (?, ?)").run(outside.eventId, bad.eventId);
    } finally { ledger.close(); }
    const artifact = await createMonitoringReport(scope);
    expect(artifact.report.sessions).toMatchObject({ ran: 0, verified: 0 });
    expect(artifact.report.denials).toEqual([]);
    expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "ledger", reason: expect.stringContaining("not clean enough to rely on") }));
    expect(damagedId).not.toBe(older.sessionId);
  } finally { clock.mockRestore(); }
});

it("verifies the signed artifact and refuses a changed count or altered signature", async () => {
  const params = fixture();
  const artifact = await createMonitoringReport(params);
  expect(verifyMonitoringReport(params.workspace, artifact)).toBe(true);
  expect(verifyMonitoringReport(params.workspace, { ...artifact, report: {
    ...artifact.report, sessions: { ...artifact.report.sessions, verified: 999 }
  } })).toBe(false);
  expect(verifyMonitoringReport(params.workspace, { ...artifact, signature: { ...artifact.signature, signature: "not-a-signature" } })).toBe(false);
  expect(artifact.report.gaps.noData).toEqual([{ since: params.since, until: params.until }]);
  expect(verifyMonitoringReport(fixture().workspace, artifact)).toBe(false);
});

it("refuses unsigned signature metadata and removal of the evidence key", async () => {
  const params = fixture();
  const artifact = await createMonitoringReport(params);
  const injected = { ...artifact.signature, signedTs: artifact.report.createdAt + 1, attestationLevel: "HARDWARE" };
  const changedTimestamp = { ...artifact.signature, signedTs: artifact.report.createdAt + 1 };
  expect(verifyMonitoringReport(params.workspace, { ...artifact, signature: changedTimestamp })).toBe(false);
  expect(verifyMonitoringReport(params.workspace, { ...artifact, signature: injected })).toBe(false);
  const keyless = { ...artifact.signature } as Record<string, unknown>;
  delete keyless.envelope;
  delete keyless.key;
  expect(verifyMonitoringReport(params.workspace, { ...artifact, signature: keyless })).toBe(false);
});

it("renders hostile evidence as text in self-contained HTML", async () => {
  const params = fixture();
  const session = open(params.workspace);
  denial(session, hostile);
  session.close({ reason: "completed" });
  const html = renderMonitoringReportHtml(await createMonitoringReport(params));
  expect(html).toContain("&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toMatch(/<(?:script|img|link|iframe)\b/i);
});

it("refuses linked input files before verifying a report", () => {
  const params = fixture();
  const path = join(params.workspace, "link.json");
  symlinkSync(join(params.workspace, "missing.json"), path);
  expect(() => readMonitoringReport(params.workspace, path)).toThrow(/symlink/);
});

it("keeps base drift and kill recording behavior and discloses missing report evidence", async () => {
  const params = fixture();
  const noPublish = vi.fn(() => { throw new Error("a clean check attempted to publish"); });
  const rowCount = () => {
    const ledger = openLedger(params.workspace, { readonly: true });
    try { return ledger.db.prepare("SELECT count(*) FROM evidence_events").pluck().get(); }
    finally { ledger.close(); }
  };
  const rowsBefore = rowCount();
  await runDriftCheck(params);
  await runDriftCheckForAuthority(params, noPublish);
  expect(noPublish).not.toHaveBeenCalled();
  expect(rowCount()).toBe(rowsBefore);
  const kill = await activateKillSwitch({ workspace: params.workspace, scope: { kind: "agent", id: params.agentId },
    mode: "stop_new_effects", reason: "monitoring fixture", incidentId: "inc-fixture", issuedBy: "owner" });
  await releaseKillSwitch({ workspace: params.workspace, killId: kill.killId, incidentId: "inc-fixture", releasedBy: "owner" });
  expect(verifyLedgerIntegrity(params.workspace).chain.ok).toBe(true);
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.killSwitches).toEqual([{
    killId: kill.killId, incidentId: "inc-fixture", mode: "stop_new_effects", scope: "agent",
    activatedAt: expect.any(Number), releasedAt: expect.any(Number), eventId: expect.any(String), releaseEventId: expect.any(String)
  }]);
  expect(artifact.report.driftChecks).toEqual([]);
  expect(artifact.report.gaps.unverified.filter(row => row.reason.includes("not recorded in a sealed session"))).toHaveLength(0);
  expect(artifact.report.gaps.limitations).toContainEqual(expect.stringMatching(/drift.*not recorded/i));
});

it("checks scoped sessions from the bounded JSONL snapshot and its lifecycle seal", async () => {
  const params = fixture();
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const session = open(params.workspace);
  denial(session);
  turn(session);
  session.close({ reason: "completed" });
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.sessions).toMatchObject({ ran: 1, verified: 1 });
  expect(artifact.report.denials).toEqual([{ guard: "signed allow-list", actionClass: "WRITE_HIGH", count: 1 }]);
  expect(artifact.report.gaps.unverified).toEqual([]);
});

it("links exactly the suite whose signed trial stamp and verified version agree", async () => {
  const params = fixture(), runId = "0123456789abcdef", suiteId = "suite", suiteSha256 = "a".repeat(64);
  const manifest: AgentVersionManifest = { v: 1, agentId: params.agentId, deploymentId: "default",
    model: { providerId: "stub", model: "test", providerReportedVersion: null }, systemPromptSha256: "prompt", toolsDigest: null,
    policyDigest: "policy", compiledPlanDigest: "plan", harnessVersion: "test", compositionDigest: "compose", corpusDigests: [] };
  const versionDigest = manifestDigest(manifest), approvedAt = Date.now();
  const session = open(params.workspace, params.agentId, { caseExecution: { v: 1, casebookId: `eval-suite:${suiteId}`,
    caseId: "task", caseSha256: suiteSha256, trialId: `${runId}:task:1`, configDigest: "b".repeat(64) } });
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "AGENT_UPDATE_POLICY_DECISION", agentId: params.agentId,
    manifest, versionDigest, lastApprovedVersionDigest: versionDigest, approvedAt, outcome: "notify", decision: "allow",
    policySha256: "f".repeat(64), approvalId: "first", suiteResultSha256: null, missing: null } });
  turn(session);
  session.close({ reason: "completed" });
  const ledger = openLedger(params.workspace);
  try {
    for (const [id, hash] of [[runId, suiteSha256], ["0123456789abcdee", "c".repeat(64)]] as const) {
      const meta = { auditType: "EVAL_SUITE_RUN", agentId: params.agentId, runId: id, suiteId, suiteSha256: hash,
        resultsSha256: hash, attempts: 1, passes: 1, errors: 0 };
      ledger.startSession({ sessionId: `eval-suite-${id}`, runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: hash });
      ledger.appendEvidence({ sessionId: `eval-suite-${id}`, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), inline: true, meta });
      ledger.sealSession(`eval-suite-${id}`);
    }
  } finally { ledger.close(); }
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.sessions.records).toEqual([expect.objectContaining({ ran: true, kind: "eval attempt", versionDigest })]);
  expect(artifact.report.versions).toEqual([{ versionDigest, sessions: 1, approvals: [{ approvalId: "first", approvedAt }] }]);
  expect(artifact.report.suites.map(run => [run.runId, run.versionDigest, run.passes])).toEqual([[runId, versionDigest, 1], ["0123456789abcdee", null, 1]]);
});

it("counts chained approval records and lists file-only records as unverified", async () => {
  const params = fixture(), hash = "a".repeat(64);
  const approvalIds: string[] = [];
  for (const [intentId, decision] of [["grant", "APPROVE_EXECUTE"], ["refuse", "DENY"], ["timeout", null]] as const) {
    const { request } = createApprovalRequestRecord({ workspace: params.workspace, agentId: params.agentId,
      intentId, toolName: "review", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
      rolesAllowed: ["OWNER"], requiredApprovals: 1, requireDistinctUsers: false, ttlMinutes: decision === null ? 1 : 10,
      boundHashes: { intentHash: hash, policyHash: hash, toolsHash: hash, budgetsHash: hash, leaseConstraintsHash: hash } });
    approvalIds.push(request.approvalRequestId);
    if (decision !== null) recordApprovalDecision({ workspace: params.workspace, agentId: params.agentId, approvalRequestId: request.approvalRequestId,
      userId: "operator", username: "operator", roles: ["OWNER"], decision, reason: "fixture", authentication: "authenticated",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request) });
  }
  const ledger = openLedger(params.workspace);
  try {
    for (const auditType of ["APPROVAL_REQUEST_CREATED", "APPROVAL_REQUESTED", "APPROVAL_QUORUM_MET"]) {
      const sessionId = `report-${auditType}`;
      const meta = { auditType, agentId: params.agentId, approvalRequestId: approvalIds[0], intentId: "grant" };
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc-toolhub", binarySha256: hash });
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: JSON.stringify(meta), inline: true, meta });
      ledger.sealSession(sessionId);
    }
  } finally { ledger.close(); }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  try {
    const artifact = await createMonitoringReport({ ...params, until: params.until + 61_000 });
    expect(artifact.report.approvals).toMatchObject({ requested: 1, granted: 1, refused: 0, expired: 0 });
    expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "approval", id: approvalIds[1] }));
    expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "approval", id: approvalIds[2] }));
  } finally { clock.mockRestore(); }
});

it("reports a person's signed report and the closure recorded during the monitoring period", async () => {
  const params = fixture();
  const { workspace } = params;
  const opened = await callStops(workspace, "POST", reportPath, { title: "Missing result" });
  expect(opened.status).toBe(201);
  const id = opened.json.data.incidentId!;
  const ledger = openLedger(workspace);
  try {
    const row = createIncidentStore(ledger.db).getIncident(id)!;
    expect(verifyIncidentSignature(workspace, row, legacyLedgerRowKeys(workspace))).toBe(true);
  } finally { ledger.close(); }
  expect((await createMonitoringReport(params)).report.incidents).toMatchObject([
    { incidentId: id, state: "OPEN", resolvedAt: null }
  ]);
  expect((await callStops(workspace, "PATCH", reportPath + "/" + id, { resolution: "Recovered" })).status).toBe(200);
  const { report } = await createMonitoringReport(params);
  expect(report.incidents).toMatchObject([{ incidentId: id, state: "RESOLVED", resolvedAt: expect.any(Number) }]);
  const until = report.incidents[0]!.resolvedAt!;
  expect((await createMonitoringReport({ ...params, until })).report.incidents).toMatchObject([{ state: "OPEN", resolvedAt: null }]);
});

it("keeps a manual report signed over its original hash and rejects an unverified closure", async () => {
  const params = fixture();
  const { workspace, agentId } = params;
  const ledger = openLedger(workspace);
  try {
    const store = createIncidentStore(ledger.db);
    store.initTables();
    const now = Date.now();
    const legacy: Omit<Incident, "incident_hash" | "signature"> = { incidentId: "incident_old", agentId, severity: "WARN", state: "OPEN", title: "Old report", description: "Old report",
      triggerType: "MANUAL", triggerId: "manual", rootCauseClaimIds: [], affectedQuestionIds: [], causalEdges: [], timelineEventIds: [],
      createdTs: now, updatedTs: now, resolvedTs: null, postmortemRef: null, prev_incident_hash: store.getLastIncidentHash(agentId) };
    const incident_hash = computeIncidentHash(legacy);
    const signature = signHexDigest(incident_hash, getSigningKey(workspace, "ledger-row"));
    store.insertIncident({ ...legacy, incident_hash, signature });
    expect((await createMonitoringReport(params)).report.incidents).toMatchObject([{ incidentId: legacy.incidentId, state: "OPEN" }]);
    store.insertIncidentTransition({ transitionId: "tr_invalid", incidentId: legacy.incidentId, fromState: "OPEN", toState: "RESOLVED",
      reason: "Unverified", ts: now + 1, signature });
  } finally { ledger.close(); }
  const { report } = await createMonitoringReport(params);
  expect(report.incidents).toEqual([]);
  expect(report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "incident", id: "incident_old" }));
});

it("excludes an otherwise signed incident when its predecessor does not verify", async () => {
  const params = fixture();
  const ledger = openLedger(params.workspace);
  let id: string;
  try {
    const sessionId = "incidents-fixture";
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc-toolhub", binarySha256: "a".repeat(64) });
    for (const event of ["first", "second"]) {
      const meta = { auditType: "RESIDENCY_ROUTE_BLOCKED", agentId: params.agentId, event };
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: JSON.stringify(meta), inline: true, meta });
    }
    ledger.sealSession(sessionId);
    const rows = createIncidentStore(ledger.db).getIncidentsByAgent(params.agentId);
    const chained = rows.find(row => row.prev_incident_hash !== "GENESIS_INCIDENT")!;
    const predecessor = rows.find(row => row.incident_hash === chained.prev_incident_hash)!;
    id = chained.incidentId;
    expect((await createMonitoringReport(params)).report.incidents.map(row => row.incidentId)).toContain(id);
    ledger.db.exec("DROP TRIGGER protect_incidents_immutable");
    ledger.db.prepare("UPDATE incidents SET title = 'changed' WHERE incident_id = ?").run(predecessor.incidentId);
  } finally { ledger.close(); }
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.incidents).toEqual([]);
  expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "incident", id }));
});

it("lists a missing marked version approval without inventing approval counts", async () => {
  const params = fixture();
  const missingTail = expect.objectContaining({ evidenceKind: "approval", id: null,
    reason: expect.stringMatching(/version approval.*(?:missing|verify)/i) });
  expect((await createMonitoringReport(params)).report.gaps.unverified).not.toContainEqual(missingTail);
  const key = `native-update-grant:${sha256Hex(params.agentId)}@${workspaceScope(params.workspace)}`;
  expect(recordHighWater(key, 1, "a".repeat(64))).toBe(true);
  const { report } = await createMonitoringReport(params);
  expect(report.gaps.unverified).toContainEqual(missingTail);
  expect(report.approvals).toEqual({ requested: 0, granted: 0, refused: 0, expired: 0, records: [] });
});
