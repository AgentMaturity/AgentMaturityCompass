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
import { ensureBlobKey } from "../src/storage/blobs/blobKeys.js";
import { readSpilled, restoreSpillObject, SessionSpillStore } from "../src/session/spill/spillStore.js";
import type { SpillRefV2 } from "../src/session/spill/spillTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { executeSubjectErasure, subjectErasureVerificationLines, type SubjectErasureResult } from "../src/vault/dsarErasure.js";
import { subjectErasureApprovalIntent } from "../src/vault/dsarApprovalAuthority.js";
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
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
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

  it("recovers the same exact object from a signed intent when the finish write fails after deletion", () => {
    const selected = fixture(MARKER, { nameSeed: MARKER, shared: true });
    const unrelated = fixture(`${MARKER}-also`, { nameSeed: MARKER });
    sealFixture();
    const record = audits.appendOpsAuditEvent;
    const failFinish = vi.spyOn(audits, "appendOpsAuditEvent").mockImplementation(input => {
      if (input.auditType === "SESSION_SPILL_ERASURE_FINISHED") {
        expect(existsSync(selected.path)).toBe(false);
        throw new Error(MARKER);
      }
      return record(input);
    });
    const interrupted = apply(selected.hits);
    expect(interrupted.entries).toMatchObject([{ status: "failed" }, { status: "failed" }]);
    expect(existsSync(selected.path)).toBe(false);
    failFinish.mockRestore();
    const receiptRows = () => ledgerRows().filter(row => row.session_id.startsWith("ops-session_spill_erasure_"));
    const intents = receiptRows();
    expect(intents.map(row => JSON.parse(row.meta_json).auditType)).toEqual(["SESSION_SPILL_ERASURE_INTENDED"]);
    const recovered = apply(selected.hits);
    expect(recovered.entries).toMatchObject([{ status: "removed" }, { status: "removed" }]);
    const signedRows = receiptRows();
    expect(recovered.auditEventIds).toEqual(signedRows.map(row => row.id));
    expect(signedRows).toHaveLength(2);
    const signedBodies = signedRows.map(row => {
      const payload = readEventPayload(workspace, row);
      expect(payload.status).toBe("ok");
      if (payload.status !== "ok") throw new Error("Receipt fixture was not readable.");
      const text = payload.bytes.toString("utf8");
      expect(text).not.toContain(MARKER);
      return JSON.parse(text) as unknown;
    });
    expect(signedBodies).toMatchObject([
      { requestId: REQUEST, verifiedPresent: true, eventIds: selected.hits.map(hit => hit.eventId).sort(),
        sessionHashes: [sha256Hex("selected-session")] },
      { requestId: REQUEST, intentionEventId: signedRows[0]!.id, recovered: true,
        outcomes: [{ status: "removed", locator: null, detail: null }] }
    ]);
    expect(apply(selected.hits)).toEqual(recovered);
    expect(receiptRows()).toEqual(signedRows);
    expect(readFileSync(unrelated.path)).toEqual(unrelated.encoded);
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
