import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as approvals from "../src/approvals/approvalChainStore.js";
import { SUBJECT_ERASURE_APPROVAL_TOOL } from "../src/approvals/approvalEngine.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import * as audits from "../src/ops/audit.js";
import * as retention from "../src/ops/retention/regimeRetention.js";
import * as holds from "../src/residency/legalHoldRegistry.js";
import * as evidence from "../src/session/sessionSubjectSearch.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { buildSessionOpenMeta } from "../src/session/sessionOpenMeta.js";
import { ensureBlobKey } from "../src/storage/blobs/blobKeys.js";
import * as spillStore from "../src/session/spill/spillStore.js";
import { readSpilled, restoreSpillObject, SessionSpillStore } from "../src/session/spill/spillStore.js";
import type { SpillRefV2 } from "../src/session/spill/spillTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { executeSubjectErasure, projectSubjectErasureOutcome, subjectErasureVerificationLines, type SubjectErasureResult } from "../src/vault/dsarErasure.js";
import { subjectErasureApprovalIntent } from "../src/vault/dsarApprovalAuthority.js";
import { closeSubjectRequest, readSubjectRequest } from "../src/vault/dsarWorkflow.js";
import * as workflowRecords from "../src/vault/dsarWorkflowRecords.js";
import * as operator from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { nativeMeta } from "./helpers/nativeEnvelope.js";

const REQUEST = "fdd03114-041f-4de5-ae14-0fdfc22ba781";
const MARKER = "subject-rights-fixture-alfa-private";
const APPROVAL_ID = `apprreq_${"b".repeat(32)}`;
const REQUESTER = "dsar-fixture-requester";
let sandbox: string;
let workspace: string;

beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "amc-dsar-erasure-")));
  workspace = join(sandbox, "workspace");
  mkdirSync(join(sandbox, "home"), { mode: 0o700 });
  vi.stubEnv("AMC_HOME", join(sandbox, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-DSAR-erasure-vault");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", agentId: "default" });
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  vi.spyOn(workflowRecords, "readDsarWorkflowSteps").mockReturnValue([]);
  vi.spyOn(approvals, "loadApprovalConsumed").mockReturnValue(null);
  vi.spyOn(approvals, "loadApprovalRequestRecord").mockImplementation(() => { throw new Error("Fixture grant unavailable"); });
  vi.spyOn(approvals, "listApprovalDecisions").mockReturnValue([]);
  vi.spyOn(evidence, "readBoundedSubjectEvidence").mockImplementation(() => ({
    workspace, rows: ledgerRows(), sealedSessionIds: new Set(["selected-session"]),
    monitorFingerprint: sha256Hex(readFileSync(join(workspace, ".amc/keys/monitor_ed25519.pub"))),
    anchored: true, storeHeadEventHash: ledgerRows().at(-1)?.event_hash ?? "GENESIS"
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  lockVault(workspace);
  rmSync(sandbox, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function ledgerRows(): EvidenceEvent[] {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.getAllEvents(); } finally { ledger.close(); }
}

function fixture(marker: string, options: { shared?: boolean; sessionId?: string; subject?: string; nameSeed?: string } = {}) {
  const sessionId = options.sessionId ?? "selected-session";
  const plaintext = Buffer.from(marker);
  ensureBlobKey(workspace);
  const prepared = new SessionSpillStore(workspace, sessionId).prepare(options.nameSeed ?? "fixture", plaintext);
  const { locator, path, keyVersion, encodedBytes, encodedSha256 } = prepared.object;
  const ref: SpillRefV2 = { v: 2, format: "amc-blob-v1", locator, contentSha256: sha256Hex(plaintext), bytes: plaintext.length,
    previewBytes: 0, maxInlineBytes: 16, retrievalHint: "Fixture output", unretrievable: null,
    keyVersion, encodedBytes, encodedSha256 };
  const ledger = openLedger(workspace);
  let ids: string[];
  try {
    if (!ledger.getAllSessions().some(row => row.session_id === sessionId)) {
      const opening = { runtime: "unknown" as const, agentId: "fixture", harnessVersion: "dsar-erasure-fixture",
        compositionDigest: sha256Hex("fixture"), policyDigest: sha256Hex("policy") };
      ledger.startSession({ sessionId, runtime: opening.runtime, binaryPath: opening.agentId, binarySha256: opening.compositionDigest });
      ledger.appendEvidenceDetailed({ sessionId, runtime: opening.runtime, eventType: "session/open",
        meta: nativeMeta([], sessionId, buildSessionOpenMeta(opening)) });
    }
    const append = () => ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "tool/spill-commitment",
      meta: nativeMeta(ledger.getAllEvents(), sessionId, { spilled: ref, ...(options.subject === undefined ? {} : { subject: options.subject }) }) });
    ids = [append().id];
    if (options.shared) ids.push(append().id);
  } finally { ledger.close(); }
  prepared.persist();
  const hits = ledgerRows().filter(row => ids.includes(row.id)).map(row => ({ sessionId, eventId: row.id, eventHash: row.event_hash,
    field: "spill" as const, identifierIndex: 0, matchKind: "exact" as const, wholeField: true }));
  return { hits, path, encoded: readFileSync(path), ref };
}

function sealFixture() {
  const ledger = openLedger(workspace);
  try { ledger.sealSession("selected-session"); } finally { ledger.close(); }
}

type Hits = Parameters<typeof executeSubjectErasure>[0]["hits"];

function authorize(hits: Hits, outcome?: SubjectErasureResult) {
  const search = sha256Hex("search");
  const reviewSha256 = sha256Hex(canonicalize({ hits, exclusions: [], search }));
  const intentId = `dsar:${REQUEST}`, consumedTs = 50;
  const request: approvals.ApprovalRequestRecord = {
    v: 1, approvalRequestId: APPROVAL_ID, agentId: "default", intentId, toolName: SUBJECT_ERASURE_APPROVAL_TOOL,
    actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", createdTs: 1, expiresTs: 100,
    status: "CONSUMED", requiredApprovals: 2, requireDistinctUsers: true, rolesAllowed: ["OWNER"], initiator: REQUESTER, boundHashes: {
      intentHash: sha256Hex(canonicalize(subjectErasureApprovalIntent(REQUEST, reviewSha256, REQUESTER))),
      policyHash: sha256Hex("policy"), toolsHash: sha256Hex("tools"), budgetsHash: sha256Hex("budgets"), leaseConstraintsHash: sha256Hex("lease")
    }
  };
  const requestBindingDigest = approvals.approvalRequestBindingDigest(request);
  const steps: workflowRecords.DsarStep[] = [
    { action: "open", type: "erasure", identifiers: [sha256Hex("fixture")] },
    { action: "search", hits: [...hits], complete: true, omissions: [] },
    { action: "review", exclusions: [], reviewSha256 },
    { action: "approval", approvalId: APPROVAL_ID, agentId: "default", requestBindingDigest, requesterUserId: REQUESTER },
    { action: "erase-started", approvalId: APPROVAL_ID, reviewSha256, pendingSha256: sha256Hex(canonicalize(hits)) }
  ];
  if (outcome !== undefined) steps.push({ action: "erasure", ...outcome });
  vi.mocked(workflowRecords.readDsarWorkflowSteps).mockReturnValue(steps.map((body, index) => ({
    body, eventId: `audit-${index}`, eventHash: body.action === "search" ? search : sha256Hex(String(index))
  })));
  vi.mocked(approvals.loadApprovalRequestRecord).mockReturnValue(request);
  vi.mocked(approvals.loadApprovalConsumed).mockReturnValue({
    v: 1, approvalRequestId: APPROVAL_ID, agentId: "default", consumedTs, executionId: intentId, reason: "Fixture"
  });
  vi.mocked(approvals.listApprovalDecisions).mockReturnValue(["first", "second"].map(userId => ({
    v: 1, approvalDecisionId: `decision-${userId}`, approvalRequestId: APPROVAL_ID, agentId: "default",
    userId, username: userId, roles: ["OWNER"], decision: "APPROVE_EXECUTE", reason: "Fixture",
    authentication: "authenticated", decisionTs: 10, requestDigestSha256: requestBindingDigest
  })));
}

function apply(hits: Hits) {
  authorize(hits);
  return executeSubjectErasure({ workspace, requestId: REQUEST, hits });
}

function spillReceiptRows() {
  return ledgerRows().filter(row => row.session_id.startsWith("ops-session_spill_erasure_"));
}

function signedReceiptBody(row: EvidenceEvent): unknown {
  const payload = readEventPayload(workspace, row);
  if (payload.status !== "ok") throw new Error("Receipt fixture was not readable.");
  const text = payload.bytes.toString("utf8");
  expect(text).not.toContain(MARKER);
  return JSON.parse(text) as unknown;
}

function interruptedRemoval(selected: ReturnType<typeof fixture>) {
  const record = audits.appendOpsAuditEvent;
  const failFinish = vi.spyOn(audits, "appendOpsAuditEvent").mockImplementation(input => {
    if (input.auditType === "SESSION_SPILL_ERASURE_FINISHED") {
      expect(existsSync(selected.path)).toBe(false);
      throw new Error(MARKER);
    }
    return record(input);
  });
  try {
    expect(apply(selected.hits).entries).toEqual(selected.hits.map(hit => ({
      eventId: hit.eventId, field: hit.field, status: "failed", reason: "spill-operation-failed"
    })));
    expect(existsSync(selected.path)).toBe(false);
    expect(spillReceiptRows().map(row => JSON.parse(row.meta_json).auditType)).toEqual(["SESSION_SPILL_ERASURE_INTENDED"]);
  } finally { failFinish.mockRestore(); }
}

function persistErasureOutcome(outcome: SubjectErasureResult) {
  vi.mocked(workflowRecords.readDsarWorkflowSteps).mockRestore();
  workflowRecords.appendDsarWorkflowStep(workspace, REQUEST, [], { action: "open", type: "erasure", identifiers: [sha256Hex("fixture")] });
  workflowRecords.appendDsarWorkflowStep(workspace, REQUEST, workflowRecords.readDsarWorkflowSteps(workspace, REQUEST), { action: "erasure", ...outcome });
}

function markerCopies(root: string, marker: string): string[] {
  const markerBytes = Buffer.from(marker);
  const encodings = [markerBytes, markerBytes.toString("base64"), markerBytes.toString("hex")];
  return readdirSync(root, { withFileTypes: true }).flatMap(file => {
    const path = join(root, file.name);
    if (file.isDirectory()) return markerCopies(path, marker);
    if (!file.isFile()) return [];
    const bytes = readFileSync(path);
    const contents = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: 8 * 1024 * 1024 }) : bytes;
    return file.name.includes(marker) || encodings.some(encoding => contents.includes(encoding)) ? [path] : [];
  });
}

describe("subject erasure executor", () => {
  it("refuses a matching consumed legacy grant without a bound requester", () => {
    const selected = fixture(MARKER);
    sealFixture();
    authorize(selected.hits);
    const selection = { workspace, agentId: "default", approvalRequestId: APPROVAL_ID };
    const records = workflowRecords.readDsarWorkflowSteps(workspace, REQUEST);
    const reviewed = records.find(record => record.body.action === "review")?.body;
    if (reviewed?.action !== "review") throw new Error("Expected a signed review fixture.");
    const { initiator: _initiator, ...request } = approvals.loadApprovalRequestRecord(selection);
    const legacyIntent = { action: SUBJECT_ERASURE_APPROVAL_TOOL, requestId: REQUEST, reviewSha256: reviewed.reviewSha256 };
    const legacyRequest = { ...request, boundHashes: { ...request.boundHashes, intentHash: sha256Hex(canonicalize(legacyIntent)) } };
    const requestBindingDigest = approvals.approvalRequestBindingDigest(legacyRequest);
    vi.mocked(approvals.loadApprovalRequestRecord).mockReturnValue(legacyRequest);
    vi.mocked(approvals.listApprovalDecisions).mockReturnValue(approvals.listApprovalDecisions(selection).map(decision => ({ ...decision, requestDigestSha256: requestBindingDigest })));
    vi.mocked(workflowRecords.readDsarWorkflowSteps).mockReturnValue(records.map(record => {
      if (record.body.action !== "approval") return record;
      const { requesterUserId: _requester, ...body } = record.body;
      return { ...record, body: { ...body, requestBindingDigest } };
    }));
    expect(() => executeSubjectErasure({ workspace, requestId: REQUEST, hits: selected.hits })).toThrow("two separately signed-in reviewer accounts");
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("removes only the selected exact local object and preserves the signed chain and other subject", () => {
    const selected = fixture(MARKER, { shared: true });
    const other = fixture("different-fixture-subject");
    sealFixture();
    expect(readSpilled(workspace, selected.ref).bytes).toEqual(Buffer.from(MARKER));
    const original = ledgerRows();
    const before = verifyLedgerIntegrity(workspace);
    expect(before.chain.ok, before.chain.errors.join(" | ")).toBe(true);
    const result = apply(selected.hits);
    expect(result.entries).toEqual(selected.hits.map(hit => ({ eventId: hit.eventId, field: "spill", status: "removed", reason: "local-spill-removed" })));
    expect(existsSync(selected.path)).toBe(false);
    expect(readFileSync(other.path)).toEqual(other.encoded);
    expect(ledgerRows().slice(0, original.length)).toEqual(original);
    const after = verifyLedgerIntegrity(workspace);
    expect(after.chain.ok, after.chain.errors.join(" | ")).toBe(true);
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(JSON.stringify(ledgerRows().slice(original.length))).not.toContain(MARKER);
    expect(readdirSync(join(selected.path, "..")).some(file => file.includes(MARKER))).toBe(false);
    expect(readSpilled(workspace, selected.ref).status).toBe("missing");
    expect(markerCopies(sandbox, MARKER)).toEqual([]);
    expect(subjectErasureVerificationLines(workspace, original, REQUEST)).toEqual([]);
    authorize(selected.hits, result);
    expect(subjectErasureVerificationLines(workspace, original, REQUEST)).toEqual(selected.hits.map(hit => `Event ${hit.eventId}: payload erased under request ${REQUEST}`));
    expect(apply(selected.hits)).toEqual(result);
    authorize(selected.hits, result);
    restoreSpillObject(workspace, selected.ref, selected.encoded);
    expect(subjectErasureVerificationLines(workspace, original, REQUEST)).toEqual([]);
  });

  it("keeps a shared object if a signed reference was excluded from review", () => {
    const selected = fixture(MARKER, { shared: true });
    expect(apply(selected.hits.slice(0, 1)).entries).toMatchObject([{ status: "manual-action", reason: "spill-shared" }]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("records interrupted absence honestly when the finish write fails after deletion", () => {
    const selected = fixture(MARKER, { nameSeed: MARKER, shared: true });
    const unrelated = fixture(`${MARKER}-also`, { nameSeed: MARKER });
    sealFixture();
    interruptedRemoval(selected);
    const recovered = apply(selected.hits);
    const absent = {
      status: "interrupted-absence", reason: "spill-absence-after-interruption", recovered: true,
      message: "absent after an interrupted attempt; AMC cannot confirm that this request removed it"
    };
    expect(recovered.entries).toEqual(selected.hits.map(hit => ({ eventId: hit.eventId, field: "spill", ...absent })));
    const signedRows = spillReceiptRows();
    expect(recovered.auditEventIds).toEqual(signedRows.map(row => row.id));
    expect(signedRows).toHaveLength(2);
    expect(signedRows.map(signedReceiptBody)).toMatchObject([
      { requestId: REQUEST, verifiedPresent: true, eventIds: selected.hits.map(hit => hit.eventId).sort(),
        sessionHashes: [sha256Hex("selected-session")] },
      { requestId: REQUEST, intentionEventId: signedRows[0]!.id, recovered: true, ok: false,
        outcomes: [{ status: "missing", locator: null, detail: null }] }
    ]);
    expect(apply(selected.hits)).toEqual(recovered);
    expect(spillReceiptRows()).toEqual(signedRows);
    persistErasureOutcome(recovered);
    const report = readSubjectRequest(workspace, REQUEST);
    expect(report.erasure?.entries).toEqual(recovered.entries);
    expect(report.verifiedRemovals).toEqual([]);
    expect(closeSubjectRequest(workspace, REQUEST).erasure?.entries).toEqual(recovered.entries);
    expect(readFileSync(unrelated.path)).toEqual(unrelated.encoded);
  });

  it("reports older signed recovered removals as interrupted absence without rewriting their records", () => {
    const selected = fixture(MARKER);
    sealFixture();
    const hit = selected.hits[0]!, eventIds = [hit.eventId], sessionHashes = [sha256Hex(hit.sessionId)];
    const selectionSha256 = sha256Hex(canonicalize({ ref: selected.ref, sessionHashes, references: [{ id: hit.eventId, eventHash: hit.eventHash }] }));
    const common = { requestId: REQUEST, selectionSha256, scope: "local-referenced-spill-objects-only" };
    const intent = audits.appendOpsAuditEvent({ workspace, subjectId: REQUEST, auditType: "SESSION_SPILL_ERASURE_INTENDED",
      payload: { ...common, eventIds, sessionHashes, verifiedPresent: true } });
    rmSync(selected.path);
    const outcomes = [{ locator: null, eventIds, status: "removed", detail: null }];
    const finish = audits.appendOpsAuditEvent({ workspace, subjectId: REQUEST, auditType: "SESSION_SPILL_ERASURE_FINISHED",
      payload: { ...common, intentionEventId: intent.eventId, ok: true, recovered: true, outcomes, outcomeSha256: sha256Hex(canonicalize(outcomes)) } });
    const historical = { entries: [{ eventId: hit.eventId, field: hit.field, status: "removed", reason: "local-spill-removed" }],
      auditEventIds: [intent.eventId, finish.eventId] } as const;
    persistErasureOutcome({ entries: [...historical.entries], auditEventIds: [...historical.auditEventIds] });
    const report = readSubjectRequest(workspace, REQUEST);
    expect(report.erasure?.entries).toEqual([{ eventId: hit.eventId, field: hit.field,
      status: "interrupted-absence", reason: "spill-absence-after-interruption", recovered: true,
      message: "absent after an interrupted attempt; AMC cannot confirm that this request removed it" }]);
    expect(report.verifiedRemovals).toEqual([]);
    expect(closeSubjectRequest(workspace, REQUEST).erasure?.entries).toEqual(report.erasure?.entries);
    expect(workflowRecords.readDsarWorkflowSteps(workspace, REQUEST).map(step => step.body)).toContainEqual({ action: "erasure", ...historical });
    expect(projectSubjectErasureOutcome(workspace, REQUEST, { action: "erasure", entries: [...historical.entries], auditEventIds: [] })?.entries)
      .toEqual([{ eventId: hit.eventId, field: hit.field, status: "manual-action", reason: "spill-not-verified" }]);
  });

  it("closes a known removal error so a later out-of-band deletion remains unconfirmed", () => {
    const selected = fixture(MARKER);
    sealFixture();
    vi.spyOn(spillStore, "removeSpillObject").mockImplementationOnce(() => {
      throw Object.assign(new Error(MARKER), { code: "EBUSY" });
    });
    expect(apply(selected.hits).entries).toMatchObject([{ status: "failed", reason: "spill-operation-failed" }]);
    expect(existsSync(selected.path)).toBe(true);
    const receipts = spillReceiptRows();
    expect(receipts.map(signedReceiptBody)).toMatchObject([{ verifiedPresent: true },
      { intentionEventId: receipts[0]!.id, ok: false, recovered: false, outcomes: [{ status: "failed", locator: null, detail: null }] }]);
    rmSync(selected.path);
    expect(apply(selected.hits).entries).toMatchObject([{ status: "missing", reason: "spill-absence-unconfirmed" }]);
    expect(spillReceiptRows()).toEqual(receipts);
  });

  it.each(["hold", "retention"])("refuses to recover interrupted absence while a new %s blocks deletion", policy => {
    const selected = fixture(MARKER);
    sealFixture();
    interruptedRemoval(selected);
    const before = spillReceiptRows();
    if (policy === "hold") {
      vi.spyOn(holds, "holdVerdict").mockReturnValue({ verdict: "held", holdIds: ["fixture-live-hold"] });
      expect(apply(selected.hits).entries).toMatchObject([{ status: "held", reason: "legal-hold" }]);
    } else {
      vi.spyOn(retention, "regimeFloor").mockReturnValue({ days: 30, regimeIds: ["fixture-retention"] });
      expect(apply(selected.hits).entries).toMatchObject([{ status: "retention-conflict", reason: "retention-minimum" }]);
    }
    expect(spillReceiptRows()).toEqual(before);
  });

  it("keeps a silent deletion without a verified lifecycle intent unconfirmed", () => {
    const selected = fixture(MARKER);
    sealFixture();
    rmSync(selected.path);
    expect(apply(selected.hits).entries).toMatchObject([{ status: "missing", reason: "spill-absence-unconfirmed" }]);
    expect(ledgerRows().some(row => row.session_id.startsWith("ops-session_spill_erasure_"))).toBe(false);
  });

  it("does not recover a later missing object as erased after a known storage hold denial", () => {
    const selected = fixture(MARKER);
    const verdict = holds.holdVerdict;
    const held = vi.spyOn(holds, "holdVerdict").mockImplementation(input =>
      input.target?.kind === "spills" && !input.target.sessionHashes?.length
        ? { verdict: "held", holdIds: ["fixture-broad-hold"] } : verdict(input));
    expect(apply(selected.hits).entries).toMatchObject([{ status: "held", reason: "legal-hold" }]);
    expect(existsSync(selected.path)).toBe(true);
    held.mockRestore();
    rmSync(selected.path);
    expect(apply(selected.hits).entries).toMatchObject([{ status: "missing", reason: "spill-absence-unconfirmed" }]);
  });

  it("reports retained signed metadata and leaves other local copies for manual action without repeating the marker", () => {
    const selected = fixture(MARKER, { nameSeed: MARKER });
    const hit = selected.hits[0]!;
    const paths = [join(workspace, "existing-work.txt"), join(sandbox, "home", "copy-base64.txt"),
      join(sandbox, "home", "copy-hex.txt"), join(sandbox, "home", "copy.gz")];
    const markerBytes = Buffer.from(MARKER);
    const forms = [MARKER, markerBytes.toString("base64"), markerBytes.toString("hex"), gzipSync(markerBytes)];
    paths.forEach((path, index) => writeFileSync(path, forms[index]!));
    const before = ledgerRows();
    const result = apply([hit, { ...hit, field: "metadata", wholeField: false }]);
    expect(result.entries).toMatchObject([{ status: "removed" }, { status: "manual-action", reason: "signed-row-retained" }]);
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(JSON.stringify(ledgerRows().slice(before.length))).not.toContain(MARKER);
    expect(existsSync(selected.path)).toBe(false);
    expect(markerCopies(sandbox, MARKER)).toEqual(expect.arrayContaining(paths));
  });

  it("refuses mixed subjects and changed row identity, even if the locator still exists", () => {
    const selected = fixture(MARKER);
    const hit = selected.hits[0]!;
    expect(apply([{ ...hit, wholeField: false }]).entries).toMatchObject([{ reason: "mixed-content" }]);
    expect(apply([{ ...hit, eventHash: "0".repeat(64) }]).entries).toMatchObject([{ reason: "row-changed" }]);
    expect(apply([{ ...hit, field: "inline" }]).entries).toMatchObject([{ reason: "signed-row-retained" }]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("fails closed when the committed session snapshot is open or unreadable", () => {
    const selected = fixture(MARKER, { sessionId: "open-session" });
    expect(apply(selected.hits).entries).toMatchObject([{ reason: "session-open" }]);
    vi.mocked(evidence.readBoundedSubjectEvidence).mockImplementation(() => { throw new Error(MARKER); });
    const result = apply(selected.hits);
    expect(result.entries).toMatchObject([{ reason: "history-unavailable" }]);
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("preserves spill bytes when quarantined sessions prevent a complete reference inventory", () => {
    const selected = fixture(MARKER);
    const history = evidence.readBoundedSubjectEvidence(workspace);
    vi.mocked(evidence.readBoundedSubjectEvidence).mockReturnValue({ ...history, quarantinedSessions: ["quarantined-fixture"] });

    const result = apply(selected.hits);

    expect(result.entries).toMatchObject([{ status: "manual-action", reason: "history-unavailable" }]);
    expect(result.auditEventIds).toEqual([]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("lets a legal hold win over a retention floor and erases nothing", () => {
    const selected = fixture(MARKER);
    vi.spyOn(retention, "regimeFloor").mockReturnValue({ days: 30, regimeIds: ["fixture-retention"] });
    vi.spyOn(holds, "holdVerdict").mockReturnValue({ verdict: "held", holdIds: ["fixture-hold"] });
    expect(apply(selected.hits).entries).toMatchObject([{ status: "held", reason: "legal-hold" }]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("records a configured minimum and unknown retention as conflicts", () => {
    const selected = fixture(MARKER);
    const floor = vi.spyOn(retention, "regimeFloor").mockReturnValue({ days: 30, regimeIds: ["fixture-retention"] });
    expect(apply(selected.hits).entries).toMatchObject([{ status: "retention-conflict", reason: "retention-minimum" }]);
    floor.mockImplementation(() => { throw new Error(MARKER); });
    expect(apply(selected.hits).entries).toMatchObject([{ status: "retention-conflict", reason: "retention-unknown" }]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("refuses an inbox object whose descriptor is referenced outside the carrier row", () => {
    const selected = fixture(MARKER, { subject: "loop/inbox" });
    expect(apply(selected.hits).entries).toMatchObject([{ status: "manual-action", reason: "spill-shared" }]);
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });

  it("refuses agent calls and absent, replayed, or single-person approval at the executor boundary", () => {
    const selected = fixture(MARKER);
    const input = { workspace, requestId: REQUEST, hits: selected.hits };
    expect(() => executeSubjectErasure(input)).toThrow("two separately signed-in reviewer accounts");
    authorize(selected.hits);
    vi.mocked(operator.interactiveOperator).mockReturnValueOnce({ ok: false, reason: "agent-marker", marker: "CODEX_SANDBOX" });
    expect(() => executeSubjectErasure(input)).toThrow("person at a terminal");
    expect(() => executeSubjectErasure({ ...input, requestId: randomUUID() })).toThrow("two separately signed-in reviewer accounts");
    expect(() => executeSubjectErasure({ ...input, hits: [{ ...selected.hits[0]!, wholeField: false }] })).toThrow("two separately signed-in reviewer accounts");
    const decisions = approvals.listApprovalDecisions({ workspace, approvalRequestId: APPROVAL_ID });
    vi.mocked(approvals.listApprovalDecisions).mockReturnValue([decisions[0]!, decisions[0]!]);
    expect(() => executeSubjectErasure(input)).toThrow("two separately signed-in reviewer accounts");
    expect(readFileSync(selected.path)).toEqual(selected.encoded);
  });
});
