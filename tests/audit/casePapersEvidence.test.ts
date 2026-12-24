import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { approvalRequestBindingDigest } from "../../src/approvals/approvalChainStore.js";
import { createApprovalForIntent, decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { createStagedAuditTar } from "../../src/audit/binderArtifactMembers.js";
import { binderConformanceRun, projectConformanceRun } from "../../src/audit/binderConformanceRun.js";
import { groupMeasurement, windowMeasurement } from "../../src/audit/binderGroup.js";
import { caseSubjects, MissingSubject } from "../../src/audit/casePapers.js";
import { previewCase } from "../../src/audit/caseReview.js";
import type { CaseSelection } from "../../src/audit/caseSchema.js";
import { runIndustryConformance } from "../../src/domains/conformance/index.js";
import { ensureDefaultFleetAgent } from "../../src/fleet/registry.js";
import { recomputeAndPersistOrgScorecard } from "../../src/org/orgEngine.js";
import { defaultOrgConfig, saveOrgConfig } from "../../src/org/orgStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { readTransparencyEntries } from "../../src/transparency/logChain.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { installObservedRun } from "../helpers/actionPolicyFixtures.js";
import { operatorTrustHome, pinWorkspaceMonitor, workspaceKeyPem, workspaceKeyTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const selection: CaseSelection = { scopeType: "AGENT", scopeId: "default", reader: { kind: "board", name: "Review board" },
  omit: [], externalShare: false };
const actor = { id: "preparer", name: "Case preparer" };
let workspace: string, home: string;
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "papers-evidence-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureDefaultFleetAgent(workspace);
  pinWorkspaceMonitor(workspace);
  home = operatorTrustHome([
    { publicKeyPem: workspaceKeyPem(workspace, "auditor"), purposes: ["artifact-seal", "config-signature"] },
    { publicKeyPem: workspaceKeyPem(workspace, "monitor"), purposes: ["ledger-row"] }
  ]);
  vi.stubEnv("AMC_HOME", home);
}, LOADED_MS);
afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

test("case papers link the tool and result, distinguish an authenticated denial and withhold private text", async () => {
  const created = createApprovalForIntent({ workspace, agentId: "default", intentId: "case-review",
    toolName: "fixture.write", actionClass: "SECURITY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
    riskTier: "high", intentPayload: { operation: "write" } });
  decideApprovalForIntent({ workspace, agentId: "default", approvalId: created.approval.approvalId,
    reviewerAuthentication: "authenticated", expectedRequestDigestSha256: approvalRequestBindingDigest(created.request),
    userId: "reviewer-1", username: "private-reviewer", userRoles: ["OWNER"], decision: "DENIED", mode: "EXECUTE", reason: "private-reason" });
  const chat = new SessionService(workspace);
  chat.open({ agentId: "default", harnessVersion: "papers", compositionDigest: "fixture", policyDigest: "fixture" });
  chat.startTurn({ trigger: "user" });
  chat.startStep();
  const call = chat.recordToolCall({ toolCallId: "read", toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
  const result = chat.recordToolResult({ toolCallId: "read", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "private-result" });
  chat.endStep({ stopReason: "end_turn", usage: null });
  chat.endTurn({ reason: "complete" });
  chat.sealTurn();
  chat.close({ reason: "completed" });
  const { papers } = await previewCase(workspace, actor, selection);
  const actions = papers.find(p => p.kind === "actions");
  expect(actions?.rows).toMatchObject([{ facts: { tool: "fs.read", outcome: "OK", simulated: false },
    refs: [{ id: call.eventId }, { id: result.eventId }] }]);
  expect(papers.find(p => p.kind === "decisions")?.rows).toMatchObject([{
    facts: { requestId: created.request.approvalRequestId, decision: "DENY", by: { id: "reviewer-1", name: "Name withheld" } },
    refs: [{ strength: "said" }] }]);
  expect(JSON.stringify(papers)).not.toMatch(/private-result|private-reason|private-reviewer/);
  expect(papers.find(p => p.kind === "missing")?.rows).toContainEqual(expect.objectContaining({
    facts: { kind: "decisions", field: "reason", reason: "withheld" } }));
}, LOADED_MS);

test("the case includes only the verified station run in the selected period and omits raw identifiers", async () => {
  const { run, jsonPath } = runIndustryConformance({ workspace, agentId: "default", station: "education", packResponses: [],
    sourceCommit: "a".repeat(40), maxEvidenceAgeMs: 60000 });
  const trust = workspaceKeyTrust(workspace);
  const at = run.generatedTs;
  const inWindow = binderConformanceRun(workspace, "default", 12, trust, { start: at, through: at });
  expect(inWindow.section).toMatchObject({ conformanceRunId: run.conformanceRunId, counts: run.counts, status: run.status });
  expect(inWindow.files?.markdown).toContain("## Requirements");
  expect(binderConformanceRun(workspace, "default", 12, trust, { start: 0, through: at - 1 }).files).toBeNull();
  const requirement = run.requirements[0]!;
  const projected = projectConformanceRun({ ...run, requirements: [{ ...requirement, evidence: [
    { kind: "ledger-event", id: "event-7" }, { kind: "ledger-session", id: "private-session" },
    { kind: "ledger-event", id: "private/path" }] }] }, 12);
  expect(projected.requirements[0]?.evidence.map(ref => ref.ref)).toEqual(["event-7", expect.stringMatching(/^hash:/), expect.stringMatching(/^hash:/)]);
  expect(JSON.stringify(projected)).not.toMatch(/private-session|private\/path/);
  const preview = await previewCase(workspace, actor, { ...selection, omit: ["actions"] });
  expect(preview.papers.find(p => p.kind === "tests")?.rows[0]).toMatchObject({
    facts: { caseId: requirement.id, result: requirement.status }, refs: [{ id: run.conformanceRunId, sha256: run.reportJsonSha256 }] });
  expect(preview.files.map(file => file.path)).toEqual(expect.arrayContaining(["checks/conformance-run.json", "summaries/conformance-run.md"]));
  expect(preview.papers.find(p => p.kind === "actions")?.state).toBe("omitted");
  writeFileSync(jsonPath, "{");
  expect(binderConformanceRun(workspace, "default", 12, trust)).toMatchObject({
    files: null, section: { status: null, notes: expect.arrayContaining(["1 conformance run file(s) did not verify under pinned trust"]) } });
}, LOADED_MS);

test("a group measurement requires matching signed membership, history and assessment dates", () => {
  const config = defaultOrgConfig();
  config.memberships.push({ agentId: "default", nodeIds: ["enterprise"], weight: 1 });
  saveOrgConfig(workspace, config);
  const node = { ...selection, scopeType: "NODE" as const, scopeId: "enterprise" };
  expect(caseSubjects(workspace, node)).toEqual(["default"]);
  expect(caseSubjects(workspace, { ...selection, scopeType: "WORKSPACE", scopeId: "workspace" })).toContain("default");
  expect(() => caseSubjects(workspace, { ...node, scopeId: "unknown" })).toThrow(MissingSubject);
  const run = installObservedRun(workspace, "default");
  const { scorecard } = recomputeAndPersistOrgScorecard({ workspace, window: "14d" });
  const entries = readTransparencyEntries(workspace);
  const period = { workspace, scope: { type: "WORKSPACE" as const, id: "workspace" }, start: 0, through: Date.now() };
  const agent = { ...period, scope: { type: "AGENT" as const, id: "default" } };
  expect(windowMeasurement(agent).run?.runId).toBe(run.runId);
  expect(windowMeasurement({ ...agent, start: run.ts + 1 })).toMatchObject({ run: null, refusal: "no verified assessment in this period" });
  expect(groupMeasurement(period, config, entries)).toMatchObject({ latestRunTs: run.ts, node: { agentIds: ["default"] } });
  expect(groupMeasurement(period, config, [])).toBeNull();
  expect(groupMeasurement({ ...period, through: scorecard.computedAt - 1 }, config, entries)).toBeNull();
  const changed = { ...config, memberships: [...config.memberships, { agentId: "additional", nodeIds: ["enterprise"], weight: 1 }] };
  expect(groupMeasurement(period, changed, entries)).toBeNull();
}, LOADED_MS);

test("a failed archive write cannot be reported as a completed export", () => {
  const stage = mkdtempSync(join(workspace, "stage-"));
  writeFileSync(join(stage, "member.txt"), "one member");
  expect(() => createStagedAuditTar(stage, join(workspace, "absent", "case.tar.gz"), true)).toThrow("audit binder staging archive failed");
}, LOADED_MS);
