import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createMonitoringReport, readMonitoringReport, renderMonitoringReportHtml, verifyMonitoringReport } from "../src/lifecycle/monitoringReport.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runDriftCheck } from "../src/drift/driftDetector.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { activateKillSwitch, releaseKillSwitch } from "../src/runtime/killSwitch.js";
import { approvalRequestBindingDigest, createApprovalRequestRecord, recordApprovalDecision } from "../src/approvals/approvalChainStore.js";
import { manifestDigest, type AgentVersionManifest } from "../src/lifecycle/versionManifest.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";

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
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.sessions.verified).toBe(2);
  expect(artifact.report.sessions.ran).toBe(1);
  expect(artifact.report.denials).toEqual([{ guard: "agent-update-policy", actionClass: "session-start", count: 1 },
    { guard: "signed allow-list", actionClass: "WRITE_HIGH", count: 1 }]);
});

it("names an unverified session and excludes evidence after a signed row is edited", async () => {
  const params = fixture();
  const session = open(params.workspace);
  const denied = denial(session);
  const id = session.sessionId;
  session.close({ reason: "completed" });
  const ledger = openLedger(params.workspace);
  try {
    ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
    ledger.db.prepare("UPDATE evidence_events SET meta_json = '{}' WHERE id = ?").run(denied.eventId);
  } finally { ledger.close(); }
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.sessions.verified).toBe(0);
  expect(artifact.report.denials).toEqual([]);
  expect(artifact.report.gaps.unverified).toContainEqual(expect.objectContaining({ evidenceKind: "session", id }));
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

it("reads the new drift-check outcome and verifies sealed kill and release audits", async () => {
  const params = fixture();
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(params.workspace, "checkpoints"));
  await runDriftCheck(params);
  const kill = await activateKillSwitch({ workspace: params.workspace, scope: { kind: "agent", id: params.agentId },
    mode: "stop_new_effects", reason: "monitoring fixture", incidentId: "inc-fixture", issuedBy: "owner" });
  await releaseKillSwitch({ workspace: params.workspace, killId: kill.killId, incidentId: "inc-fixture", releasedBy: "owner" });
  expect(verifyLedgerIntegrity(params.workspace).chain.ok).toBe(true);
  const artifact = await createMonitoringReport(params);
  expect(artifact.report.killSwitches).toEqual([expect.objectContaining({ killId: kill.killId, releasedAt: expect.any(Number) })]);
  expect(artifact.report.driftChecks).toEqual([expect.objectContaining({ outcome: "not-evaluated" })]);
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

it("derives approval activity from verified request and bound decisions", async () => {
  const params = fixture(), hash = "a".repeat(64);
  for (const [intentId, decision] of [["grant", "APPROVE_EXECUTE"], ["refuse", "DENY"], ["timeout", null]] as const) {
    const { request } = createApprovalRequestRecord({ workspace: params.workspace, agentId: params.agentId,
      intentId, toolName: "review", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
      rolesAllowed: ["OWNER"], requiredApprovals: 1, requireDistinctUsers: false, ttlMinutes: decision === null ? 1 : 10,
      boundHashes: { intentHash: hash, policyHash: hash, toolsHash: hash, budgetsHash: hash, leaseConstraintsHash: hash } });
    if (decision !== null) recordApprovalDecision({ workspace: params.workspace, agentId: params.agentId, approvalRequestId: request.approvalRequestId,
      userId: "operator", username: "operator", roles: ["OWNER"], decision, reason: "fixture", authentication: "authenticated",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request) });
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  try {
    const artifact = await createMonitoringReport({ ...params, until: params.until + 61_000 });
    expect(artifact.report.approvals).toMatchObject({ requested: 3, granted: 1, refused: 1, expired: 1 });
  } finally { clock.mockRestore(); }
});
