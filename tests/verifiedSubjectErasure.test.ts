import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { approvalRequestBindingDigest, markApprovalConsumed, recordApprovalDecision, updateApprovalRequestStatus } from "../src/approvals/approvalChainStore.js";
import { createSubjectErasureApproval } from "../src/approvals/approvalEngine.js";
import { createSession, initUsersConfig } from "../src/auth/authApi.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { sessionPayloadCap } from "../src/session/sessionPayloadCap.js";
import { SessionService } from "../src/session/sessionService.js";
import { resolveSpillPath, restoreSpillObject } from "../src/session/spill/spillStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { authorizeSubjectErasureApproval } from "../src/vault/dsarApprovalAuthority.js";
import { findSubjectErasureCandidates, findSubjectErasureHistory } from "../src/vault/dsarErasure.js";
import { appendDsarWorkflowStep, readDsarWorkflowSteps, type DsarStep } from "../src/vault/dsarWorkflowRecords.js";
import * as operator from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const requestId = "801ab3b4-85d6-464c-bbc1-262bce4bcc0d";
const secondRequestId = "c4799e40-d73c-4623-9d98-cb844fa321ad";
const sessionId = "verified-erasure-fixture";
const scope = "local-referenced-spill-objects-only";
type Backend = "sqlite" | "jsonl";
type Scenario = "removed" | "unconsumed" | "review-mismatch" | "late-start" | "no-summary" | "no-finish" | "failed-finish" | "interrupted-absence"
  | "different-reference" | "unsealed-finish" | "wrong-intention" | "pending-mismatch" | "wrong-execution" | "late-consumption";
let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-verify-erasure-"));
  for (const name of [...operator.AGENT_ENV_MARKERS, "AMC_NO_SIGN", "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_HOME", workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-verify-erasure-fixture");
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function recordAttachment(backend: Backend) {
  const writer = new SessionService(workspace, openSessionEventStore(workspace, backend));
  try {
    writer.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: sha256Hex("fixture"), policyDigest: sha256Hex("policy") });
    writer.recordSystemPrompt("Fixture system prompt");
    writer.startTurn({ trigger: "user" }); writer.startStep();
    writer.recordUserAttachment({ filename: "fixture.txt", kind: "text", mimeType: "text/plain", content: Buffer.alloc(sessionPayloadCap(workspace) + 1, 65) });
    writer.endStep({ stopReason: "complete", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
    writer.close({ reason: "fixture-completed" });
  } finally { writer.disposeWithoutClosing(); }
  const reader = openSessionEventStore(workspace, backend, { readOnly: true });
  try { return reader.readSessionEvents(sessionId); } finally { reader.close(); }
}

type Hit = Extract<DsarStep, { action: "search" }>["hits"][number];
function writeStep(body: DsarStep, id: string) {
  appendDsarWorkflowStep(workspace, id, readDsarWorkflowSteps(workspace, id), body);
}

function approve(hits: Hit[], scenario: Scenario, id: string) {
  writeStep({ action: "open", type: "erasure", identifiers: [sha256Hex("fixture subject")] }, id);
  writeStep({ action: "search", hits, complete: true, omissions: [] }, id);
  const search = readDsarWorkflowSteps(workspace, id).at(-1)!.eventHash;
  const exclusions = scenario === "pending-mismatch" ? [{ hit: 1, reason: "unrelated" as const }] : [];
  const pending = exclusions.length ? hits.slice(0, 1) : hits;
  const reviewSha256 = scenario === "review-mismatch" ? sha256Hex("different review") : sha256Hex(canonicalize({ hits: pending, exclusions, search }));
  writeStep({ action: "review", exclusions, reviewSha256 }, id);
  const { owner } = initUsersConfig({ workspace, username: "fixture-requester", password: "synthetic-fixture-requester-password" });
  const token = join(workspace, "requester.session");
  writeFileSync(token, createSession({ workspace, user: owner }).token, { mode: 0o600 });
  const { authority } = authorizeSubjectErasureApproval(workspace, id, token);
  const { request } = createSubjectErasureApproval(authority, "default");
  const approvalRequestId = request.approvalRequestId;
  const requestBindingDigest = approvalRequestBindingDigest(request);
  for (const userId of ["fixture-reviewer-first", "fixture-reviewer-second"]) {
    recordApprovalDecision({ workspace, agentId: "default", approvalRequestId, userId, username: userId, roles: ["OWNER"],
      decision: "APPROVE_EXECUTE", reason: "synthetic reviewer fixture", authentication: "authenticated", expectedRequestDigestSha256: requestBindingDigest });
  }
  writeStep({ action: "approval", approvalId: approvalRequestId, agentId: "default", requesterUserId: owner.userId, requestBindingDigest }, id);
  const start = { action: "erase-started", approvalId: approvalRequestId, reviewSha256, pendingSha256: sha256Hex(canonicalize(pending)) } as const;
  const consume = () => markApprovalConsumed({ workspace, approvalRequestId,
    executionId: `dsar:${scenario === "wrong-execution" ? secondRequestId : id}`, reason: "synthetic execution fixture" });
  if (scenario !== "late-start") writeStep(start, id);
  if (scenario === "unconsumed") updateApprovalRequestStatus({ workspace, approvalRequestId, status: "CONSUMED" });
  else if (scenario !== "late-consumption") consume();
  return { start, consume };
}

function signReceipts(hits: Hit[], selectionSha256: string, remove: () => void, scenario: Scenario, id: string): string[] {
  const eventIds = hits.map(hit => hit.eventId).sort(), sessionHashes = [sha256Hex(sessionId)];
  const common = { scope, requestId: id, selectionSha256 };
  const intentionEventId = appendOpsAuditEvent({ workspace, auditType: "SESSION_SPILL_ERASURE_INTENDED", subjectId: id,
    payload: { ...common, eventIds, sessionHashes, verifiedPresent: true } }).eventId;
  remove();
  if (scenario === "no-finish") return [intentionEventId];
  const recovered = scenario === "interrupted-absence";
  const status = recovered ? "missing" : scenario === "failed-finish" ? "failed" : "removed";
  const outcomes = [{ eventIds, locator: null, status, detail: null }];
  const finish = appendOpsAuditEvent({ workspace, auditType: "SESSION_SPILL_ERASURE_FINISHED", subjectId: id,
    payload: { ...common, intentionEventId: scenario === "wrong-intention" ? "another-intent" : intentionEventId,
      ok: status === "removed", recovered, outcomes, outcomeSha256: sha256Hex(canonicalize(outcomes)) } });
  return [intentionEventId, finish.eventId];
}

function finishTime(id: string, unseal: boolean): number {
  const ledger = openLedger(workspace, { readonly: !unseal });
  try {
    const row = ledger.db.prepare("SELECT ts, session_id FROM evidence_events WHERE id = ?").get(id) as { ts: number; session_id: string };
    if (unseal) {
      ledger.db.exec("DROP TRIGGER protect_sessions_sealed_immutable");
      ledger.db.prepare("UPDATE sessions SET ended_ts = NULL, session_final_event_hash = NULL, session_seal_sig = NULL WHERE session_id = ?")
        .run(row.session_id);
    }
    return row.ts;
  } finally { ledger.close(); }
}

function fixture(backend: Backend, scenario: Scenario = "removed") {
  const rows = recordAttachment(backend);
  const carrier = rows.find(row => row.event_type === "user/attachment")!;
  const commitment = rows.find(row => row.event_type === "tool/spill-commitment")!;
  const ref = extractSpillRef(carrier.meta_json)!;
  const path = resolveSpillPath(workspace, ref.locator!)!;
  const encoded = readFileSync(path);
  const hits: Hit[] = [carrier, commitment].map(row => ({ sessionId, eventId: row.id, eventHash: row.event_hash,
    field: "spill", identifierIndex: 0, matchKind: "exact", wholeField: true }));
  const references = hits.map(hit => ({ id: hit.eventId, eventHash: hit.eventHash })).sort((a, b) => a.id < b.id ? -1 : 1);
  const erase = (variant: Scenario, id: string) => {
    const { start, consume } = approve(hits, variant, id);
    const selected = variant === "different-reference" ? { ...ref, contentSha256: sha256Hex("different object") } : ref;
    const selectionSha256 = sha256Hex(canonicalize({ ref: selected, sessionHashes: [sha256Hex(sessionId)], references }));
    const auditEventIds = signReceipts(hits, selectionSha256, () => unlinkSync(path), variant, id);
    if (variant === "late-start") writeStep(start, id);
    if (variant === "late-consumption") {
      const clock = vi.spyOn(Date, "now").mockReturnValue(finishTime(auditEventIds[0]!, false) + 1);
      try { consume(); } finally { clock.mockRestore(); }
    }
    if (variant !== "no-summary") writeStep({ action: "erasure", auditEventIds,
      entries: hits.map(hit => ({ eventId: hit.eventId, field: "spill", status: "removed", reason: "local-spill-removed" })) }, id);
    return auditEventIds[1] === undefined ? null : finishTime(auditEventIds[1], variant === "unsealed-finish");
  };
  const erasedTs = erase(scenario, requestId);
  const reference = { sessionId, carrierEventId: carrier.id, carrierEventHash: carrier.event_hash,
    commitmentEventId: commitment.id, commitmentEventHash: commitment.event_hash, referenceSha256: sha256Hex(canonicalize(ref)) };
  return { ref, encoded, rows, reference, erasedTs, erase };
}

test.each(["sqlite", "jsonl"] as const)("verifies the exact signed %s erasure and detects restored bytes", backend => {
  const { rows, reference, erasedTs, ref, encoded } = fixture(backend);
  const candidates = findSubjectErasureCandidates(workspace, sessionId);
  expect(candidates?.get(reference.carrierEventId)).toEqual([requestId]);
  expect(findSubjectErasureCandidates(workspace, "unrelated-session")).toEqual(new Map());
  const erasures = [{ requestId, erasedTs, carrierEventId: reference.carrierEventId, commitmentEventId: reference.commitmentEventId }];
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toEqual({ presence: "missing", erasures });
  restoreSpillObject(workspace, ref, encoded);
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toEqual({ presence: "present", erasures });
});

test.each(["sqlite", "jsonl"] as const)("recognizes the latest approval after erasing the same %s input twice", backend => {
  const { rows, reference, ref, encoded, erase, erasedTs: firstTime } = fixture(backend);
  restoreSpillObject(workspace, ref, encoded);
  const secondTime = erase("removed", secondRequestId);
  const requestIds = findSubjectErasureCandidates(workspace, sessionId)?.get(reference.carrierEventId);
  expect([...(requestIds ?? [])].sort()).toEqual([requestId, secondRequestId].sort());
  expect(findSubjectErasureHistory(workspace, rows, reference, [secondRequestId, requestId])).toMatchObject({ presence: "missing",
    erasures: [{ requestId, erasedTs: firstTime }, { requestId: secondRequestId, erasedTs: secondTime }] });
});

test("verifies the signed removal when the process stopped before recording the workflow summary", () => {
  const { rows, reference, erasedTs } = fixture("sqlite", "no-summary");
  expect(readDsarWorkflowSteps(workspace, requestId).at(-1)?.body.action).toBe("erase-started");
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toMatchObject({ presence: "missing", erasures: [{ requestId, erasedTs }] });
});

test("retains both completed receipts under one request before its workflow summary", () => {
  const { rows, reference, erasedTs: firstTime, ref, encoded } = fixture("sqlite", "no-summary");
  const search = readDsarWorkflowSteps(workspace, requestId).find(step => step.body.action === "search")?.body;
  if (search?.action !== "search") throw new Error("The fixture search is missing.");
  const references = search.hits.map(hit => ({ id: hit.eventId, eventHash: hit.eventHash })).sort((a, b) => a.id < b.id ? -1 : 1);
  const selection = sha256Hex(canonicalize({ ref, sessionHashes: [sha256Hex(sessionId)], references }));
  const path = resolveSpillPath(workspace, ref.locator!)!;
  restoreSpillObject(workspace, ref, encoded);
  const receiptIds = signReceipts(search.hits, selection, () => unlinkSync(path), "removed", requestId);
  const secondTime = finishTime(receiptIds[1]!, false);
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toMatchObject({ presence: "missing",
    erasures: [{ requestId, erasedTs: firstTime }, { requestId, erasedTs: secondTime }] });
});

test("reports target nomination overflow without nominating unrelated sessions", () => {
  recordAttachment("sqlite");
  expect(findSubjectErasureCandidates(workspace, sessionId)).toEqual(new Map());
  for (let index = 0; index < 17; index++) {
    const id = `801ab3b4-85d6-464c-bbc1-${index.toString(16).padStart(12, "0")}`;
    const hit = { sessionId, eventId: "nominated-carrier", eventHash: sha256Hex("fixture event"), field: "spill" as const,
      identifierIndex: 0, matchKind: "exact" as const, wholeField: true };
    writeStep({ action: "search", hits: [hit], complete: true, omissions: [] }, id);
    appendOpsAuditEvent({ workspace, auditType: "SESSION_SPILL_ERASURE_FINISHED", subjectId: id });
  }
  expect(findSubjectErasureCandidates(workspace, sessionId)).toBeNull();
  expect(findSubjectErasureCandidates(workspace, "unrelated-session")).toEqual(new Map());
});

test("requires the referenceSha256 on the same authenticated carrier and commitment", () => {
  const { rows, reference } = fixture("sqlite");
  expect(findSubjectErasureHistory(workspace, rows, { ...reference, referenceSha256: sha256Hex("other reference") }, [requestId])).toBeNull();
});

test("locally authenticates signed evidence without a pin, and refuses a mismatched pin", () => {
  const { rows, reference, erasedTs } = fixture("sqlite");
  const expected = { presence: "missing", erasures: [{ requestId, erasedTs }] };
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toMatchObject(expected);
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId], sha256Hex(getPublicKeyPem(workspace, "monitor")))).toMatchObject(expected);
  expect(findSubjectErasureHistory(workspace, rows, reference, [requestId], sha256Hex("unrelated monitor key"))).toBeNull();
});

test.each(["unconsumed", "review-mismatch", "late-start", "no-finish", "failed-finish", "interrupted-absence",
  "different-reference", "unsealed-finish", "wrong-intention", "pending-mismatch", "wrong-execution", "late-consumption"] as const)(
  "withholds exact erasure proof for %s", scenario => {
    const { rows, reference } = fixture("sqlite", scenario);
    expect(findSubjectErasureHistory(workspace, rows, reference, [requestId])).toBeNull();
  }
);
