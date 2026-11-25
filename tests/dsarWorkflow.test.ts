import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const harness = vi.hoisted(() => ({
  operator: true,
  search: vi.fn(),
  readMatches: vi.fn(),
  createApproval: vi.fn(),
  verifyApproval: vi.fn(),
  consumeApproval: vi.fn(),
  readConsumption: vi.fn(),
  erase: vi.fn()
}));

vi.mock("../src/vault/operatorContext.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/vault/operatorContext.js")>(),
  interactiveOperator: () => harness.operator ? { ok: true } : { ok: false, reason: "agent-marker" }
}));
vi.mock("../src/vault/dsarErasure.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vault/dsarErasure.js")>(),
  executeSubjectErasure: harness.erase,
  subjectErasureVerificationLines: vi.fn()
}));
vi.mock("../src/session/sessionSubjectSearch.js", () => ({
  searchSessionSubjects: harness.search,
  readVerifiedSubjectMatches: harness.readMatches
}));
vi.mock("../src/approvals/approvalEngine.js", () => ({
  SUBJECT_ERASURE_APPROVAL_TOOL: "amc.vault.dsar.erase",
  createSubjectErasureApproval: harness.createApproval,
  verifyApprovalForExecution: harness.verifyApproval,
  consumeApprovedExecution: harness.consumeApproval
}));
vi.mock("../src/approvals/approvalChainStore.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/approvals/approvalChainStore.js")>(),
  approvalRequestBindingDigest: () => "d".repeat(64),
  loadApprovalConsumed: harness.readConsumption
}));

import { ensureSigningKeys } from "../src/crypto/keys.js";
import { createSession, initUsersConfig } from "../src/auth/authApi.js";
import { openLedger } from "../src/ledger/ledger.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { decryptVaultPayload } from "../src/vault/vaultCrypto.js";
import { appendDsarWorkflowStep, readDsarWorkflowSteps } from "../src/vault/dsarWorkflowRecords.js";
import {
  closeSubjectRequest, eraseSubjectRequest, exportSubjectRequest, openSubjectAccessPackage, openSubjectRequest,
  readSubjectRequest, recordSubjectRectificationNote, requestSubjectErasureApproval, reviewSubjectRequest, searchSubjectRequest
} from "../src/vault/dsarWorkflow.js";

const marker = "UnpublishedSubjectMarker@example.invalid";
const applicationPassphrase = "a separate recipient passphrase";
const firstHit = { sessionId: "session-1", eventId: "event-1", eventHash: "a".repeat(64), field: "spill",
  identifierIndex: 0, matchKind: "exact", wholeField: true } as const;
const secondHit = { ...firstHit, eventId: "event-2", eventHash: "b".repeat(64), field: "metadata" } as const;
const approvalId = "apprreq_" + "c".repeat(32);
const manualOmissions = [
  { code: "archived-or-pruned", count: 1, rows: [{ sessionId: "session-1", eventId: "archived" }] },
  { code: "byte-limit", count: 1, rows: [{ sessionId: "session-1", eventId: "large" }] },
  { code: "unsafe-address", count: 1, rows: [] },
  { code: "hit-limit", count: 2, rows: [{ sessionId: "session-1", eventId: "excess" }] }
] as const;
let workspace: string;
let root: string;

beforeEach(() => {
  vi.resetAllMocks();
  harness.operator = true;
  root = mkdtempSync(join(tmpdir(), "amc-dsar-workflow-"));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  ensureSigningKeys(workspace);
  harness.search.mockReturnValue({ complete: true, hits: [firstHit, secondHit], omissions: [], rowsScanned: 2,
    rowsChecked: 2, sessionsScanned: 1, sessionsChecked: 1, coverageFailures: [], contentOmissions: [] });
  harness.readMatches.mockReturnValue({ complete: true, matches: [{ ...firstHit, value: marker }], omissions: [],
    coverageFailures: [], contentOmissions: [] });
  harness.createApproval.mockReturnValue({ approval: { approvalRequestId: approvalId }, request: { agentId: "agent" } });
  harness.verifyApproval.mockReturnValue({ ok: true, approval: { requiredApprovals: 2, requireDistinctUsers: true } });
  harness.consumeApproval.mockReturnValue({ consumed: true });
  harness.readConsumption.mockReturnValue(null);
  harness.erase.mockReturnValue({
    entries: [{ eventId: firstHit.eventId, field: firstHit.field, status: "removed", reason: "local-spill-removed" }],
    auditEventIds: []
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function review(type: "access" | "erasure" | "rectification-note"): string {
  const { requestId } = openSubjectRequest(workspace, type, [marker]);
  searchSubjectRequest(workspace, requestId, [marker]);
  reviewSubjectRequest(workspace, requestId, [{ hit: 1, reason: "another-subject" }]);
  return requestId;
}

test("records the exact progress of a partial search and refuses to sign a review", () => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  harness.search.mockReturnValueOnce({ complete: false, hits: [], omissions: ["time-limit"], rowsScanned: 3,
    rowsChecked: 4, sessionsScanned: 2, sessionsChecked: 1, coverageFailures: ["time-limit"], contentOmissions: [] });
  expect(searchSubjectRequest(workspace, requestId, [marker], 9000).search).toMatchObject({ complete: false,
    coverage: { rowsScanned: 3, rowsChecked: 4, sessionsScanned: 2, sessionsChecked: 1 } });
  expect(() => reviewSubjectRequest(workspace, requestId, [])).toThrow("incomplete");
  expect(readDsarWorkflowSteps(workspace, requestId).at(-1)?.body.action).toBe("search");
  harness.search.mockReturnValueOnce({ complete: false, hits: [], omissions: ["history-limit"], rowsScanned: 2,
    rowsChecked: 2, sessionsScanned: 1, sessionsChecked: 0, coverageFailures: ["history-limit"], contentOmissions: [] });
  expect(searchSubjectRequest(workspace, requestId, [marker]).search?.complete).toBe(false);
});

test("opens, searches and signs a review and encrypted access export without disclosing the identifier", () => {
  const requestId = review("access");
  const output = exportSubjectRequest(workspace, requestId, [marker], applicationPassphrase);
  const decrypted = decryptVaultPayload(output.package.envelope, applicationPassphrase).toString("utf8");
  expect(output.package.signatureB64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  expect(decrypted).toContain(marker);
  expect(decrypted).not.toContain(secondHit.eventId);
  expect(openSubjectAccessPackage(workspace, output.package, applicationPassphrase)).toEqual(JSON.parse(decrypted));
  expect(() => openSubjectAccessPackage(workspace, { ...output.package, reviewSha256: "d".repeat(64) }, applicationPassphrase)).toThrow("verified");
  expect(harness.readMatches).toHaveBeenCalledWith(workspace, [firstHit], [marker], undefined, undefined);
  expect(() => decryptVaultPayload(output.package.envelope, "wrong passphrase")).toThrow();
  expect(JSON.stringify(output)).not.toContain(marker);
  const closed = closeSubjectRequest(workspace, requestId);
  expect(closed.state).toBe("closed");
  expect(closed.outcome).toBe("access");
  expect(closed.outside).toContain("provider-and-mcp-retention");
  expect(exportSubjectRequest(workspace, requestId, [], "").package).toEqual(output.package);
  expect(readFileSync(join(workspace, ".amc", "evidence.sqlite")).includes(Buffer.from(marker))).toBe(false);
});

test("refuses changed identifiers, wrong review order and every agent lifecycle entry", () => {
  const { requestId } = openSubjectRequest(workspace, "erasure", [marker]);
  expect(() => searchSubjectRequest(workspace, requestId, ["wrong@example.invalid"])).toThrow("identifiers");
  expect(() => reviewSubjectRequest(workspace, requestId, [])).toThrow("search");
  expect(harness.search).not.toHaveBeenCalled();
  searchSubjectRequest(workspace, requestId, [marker]);
  reviewSubjectRequest(workspace, requestId, []);
  harness.operator = false;
  expect(() => openSubjectRequest(workspace, "erasure", [marker])).toThrow("person");
  expect(() => searchSubjectRequest(workspace, requestId, [marker])).toThrow("person");
  expect(() => reviewSubjectRequest(workspace, requestId, [])).toThrow("person");
  expect(() => requestSubjectErasureApproval(workspace, requestId, "agent", "missing-token")).toThrow("person");
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("person");
  expect(() => closeSubjectRequest(workspace, requestId)).toThrow("person");
  expect(() => readSubjectRequest(workspace, requestId)).toThrow("person");
  expect(harness.createApproval).not.toHaveBeenCalled();
  expect(harness.erase).not.toHaveBeenCalled();
});

test("requires explicit acknowledgement and carries every manual omission into the signed review and access index", () => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  harness.search.mockReturnValueOnce({ complete: false, hits: [firstHit], omissions: manualOmissions.map(row => row.code),
    coverageFailures: [], contentOmissions: manualOmissions, rowsScanned: 5, rowsChecked: 5, sessionsScanned: 1, sessionsChecked: 1 });
  expect(searchSubjectRequest(workspace, requestId, [marker]).search).toMatchObject({ coverageFailures: [], contentOmissions: manualOmissions });
  expect(() => reviewSubjectRequest(workspace, requestId, [])).toThrow(/archived or pruned.*oversized.*unsafe.*200 hits.*--acknowledge-omissions.*one identifier/i);
  const review = reviewSubjectRequest(workspace, requestId, [], true);
  expect(review.review).toMatchObject({ contentOmissions: manualOmissions, omissionDigest: sha256Hex(canonicalize(manualOmissions)) });
  const manualContent = { message: "not searched by AMC; check by hand", omissions: manualOmissions };
  expect(readSubjectRequest(workspace, requestId)).toMatchObject({ manualContent });
  const exported = exportSubjectRequest(workspace, requestId, [marker], applicationPassphrase);
  expect(openSubjectAccessPackage(workspace, exported.package, applicationPassphrase)).toMatchObject({ complete: false, manualContent });
});

test("binds quarantined coverage to the signed review and rechecked access index", () => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  const quarantinedSessions = ["quarantined-one", "quarantined-two"];
  const contentOmissions = [{ code: "quarantined-sessions", count: 2, rows: [] }];
  harness.search.mockReturnValueOnce({ complete: false, hits: [firstHit], omissions: ["quarantined-sessions"],
    coverageFailures: [], contentOmissions, quarantinedSessions, rowsScanned: 3, rowsChecked: 4, sessionsScanned: 1, sessionsChecked: 3 });
  const searched = searchSubjectRequest(workspace, requestId, [marker]);
  expect(searched.search).toMatchObject({ complete: false, contentOmissions,
    coverage: { quarantinedSessionCount: 2, quarantinedSessions } });
  expect(() => reviewSubjectRequest(workspace, requestId, [])).toThrow(/quarantined sessions.*--acknowledge-omissions/);
  expect(readDsarWorkflowSteps(workspace, requestId).at(-1)?.body.action).toBe("search");
  const reviewed = reviewSubjectRequest(workspace, requestId, [], true);
  const manualContent = { message: "not searched by AMC; check by hand", omissions: contentOmissions, quarantinedSessions };
  expect(reviewed).toMatchObject({ review: { contentOmissions, quarantinedSessions, omissionDigest: sha256Hex(canonicalize(contentOmissions)) }, manualContent });
  expect(readDsarWorkflowSteps(workspace, requestId).at(-1)?.body).toMatchObject({ action: "review", quarantinedSessions });
  harness.readMatches.mockReturnValueOnce({ complete: false, matches: [{ ...firstHit, value: marker }],
    omissions: ["quarantined-sessions"], coverageFailures: [], contentOmissions, quarantinedSessions });
  const exported = exportSubjectRequest(workspace, requestId, [marker], applicationPassphrase);
  expect(exported.report).toMatchObject({ access: { complete: false, contentOmissions, quarantinedSessions }, recheckManualContent: manualContent });
  expect(openSubjectAccessPackage(workspace, exported.package, applicationPassphrase)).toMatchObject({ complete: false, manualContent,
    recheckManualContent: manualContent, quarantinedSessions });
});

test("a quarantine coverage list beyond the signed limit records the count and blocks review", () => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  const quarantinedSessions = Array.from({ length: 600 }, (_, index) => `quarantined-${"x".repeat(109)}-${index}`);
  const contentOmissions = [{ code: "quarantined-sessions", count: quarantinedSessions.length, rows: [] }];
  harness.search.mockReturnValueOnce({ complete: false, hits: [], omissions: ["quarantined-sessions"], coverageFailures: [],
    contentOmissions, quarantinedSessions, rowsScanned: 0, rowsChecked: 0, sessionsScanned: 0, sessionsChecked: quarantinedSessions.length });
  const search = searchSubjectRequest(workspace, requestId, [marker]).search;
  expect(search).toMatchObject({ complete: false, coverage: { quarantinedSessionCount: quarantinedSessions.length }, contentOmissions,
    coverageFailures: ["omission-address-limit"] });
  expect(search?.coverage?.quarantinedSessions).toBeUndefined();
  expect(() => reviewSubjectRequest(workspace, requestId, [], true)).toThrow("signed record limit");
});

test.each(["time-limit", "history-limit", "history-unverified"])("refuses %s coverage even with explicit acknowledgement", failure => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  harness.search.mockReturnValueOnce({ complete: false, hits: [], omissions: [failure], coverageFailures: [failure],
    contentOmissions: [], rowsScanned: 1, rowsChecked: 2, sessionsScanned: 1, sessionsChecked: 0 });
  searchSubjectRequest(workspace, requestId, [marker]);
  expect(() => reviewSubjectRequest(workspace, requestId, [], true)).toThrow(/coverage.*search again/i);
  expect(readSubjectRequest(workspace, requestId).state).toBe("search");
});

test("refuses review and a fresh access recheck for a legacy incomplete search without classified coverage", () => {
  const { requestId } = openSubjectRequest(workspace, "access", [marker]);
  const steps = readDsarWorkflowSteps(workspace, requestId);
  appendDsarWorkflowStep(workspace, requestId, steps, { action: "search", hits: [firstHit], complete: false, omissions: ["hit-limit"] });
  expect(() => reviewSubjectRequest(workspace, requestId, [], true)).toThrow("Search coverage is incomplete");
  appendDsarWorkflowStep(workspace, requestId, readDsarWorkflowSteps(workspace, requestId),
    { action: "review", exclusions: [], reviewSha256: "a".repeat(64) });
  expect(() => exportSubjectRequest(workspace, requestId, [marker], applicationPassphrase)).toThrow("Search coverage must be complete");
  expect(harness.readMatches).not.toHaveBeenCalled();
});

test.each([{ count: 161, prefix: "event" }, { count: 500, prefix: "event".repeat(24) }])(
  "preserves omission addresses up to the signed record limit ($count rows)", ({ count, prefix }) => {
    const { requestId } = openSubjectRequest(workspace, "access", [marker]);
    const rows = Array.from({ length: count }, (_, index) => ({ sessionId: prefix, eventId: `${prefix}-${index}` }));
    const contentOmissions = [{ code: "hit-limit", count, rows }];
    const hits = Array.from({ length: 200 }, (_, index) => ({ ...firstHit, eventId: `hit-${index}` }));
    harness.search.mockReturnValueOnce({ complete: false, hits, omissions: ["hit-limit"], coverageFailures: [],
      contentOmissions, rowsScanned: count + 200, rowsChecked: count + 200, sessionsScanned: 1, sessionsChecked: 1 });
    const search = searchSubjectRequest(workspace, requestId, [marker]).search;
    if (count === 161) {
      expect(search).toMatchObject({ coverageFailures: [], contentOmissions });
      expect(reviewSubjectRequest(workspace, requestId, [], true).review?.contentOmissions).toEqual(contentOmissions);
    } else {
      expect(search).toMatchObject({ coverageFailures: ["omission-address-limit"], contentOmissions: [{ code: "hit-limit", count, rows: [] }] });
      expect(() => reviewSubjectRequest(workspace, requestId, [], true)).toThrow("signed record limit");
    }
  });

test("requires distinct approvals bound to the review and resumes only the same execution", () => {
  const requestId = review("erasure");
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("approval");
  const { owner } = initUsersConfig({ workspace, username: "request-operator", password: "test-request-operator-password" });
  const tokenFile = join(root, "requester.session");
  writeFileSync(tokenFile, createSession({ workspace, user: owner }).token, { mode: 0o600 });
  harness.verifyApproval.mockReturnValue({ ok: true, approval: { requiredApprovals: 2, requireDistinctUsers: true, initiator: owner.userId } });
  expect(requestSubjectErasureApproval(workspace, requestId, "agent", tokenFile).approval?.requestBindingDigest).toBe("d".repeat(64));
  expect(harness.createApproval).toHaveBeenCalledWith(expect.objectContaining({
    requestId, reviewSha256: expect.stringMatching(/^[a-f0-9]{64}$/), requesterUserId: owner.userId
  }), "agent");
  harness.verifyApproval.mockReturnValueOnce({ ok: false, error: "approval intent hash mismatch" });
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("approval");
  harness.verifyApproval.mockReturnValueOnce({ ok: true, approval: { requiredApprovals: 1, requireDistinctUsers: true } });
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("two separately signed-in reviewer accounts");
  expect(harness.erase).not.toHaveBeenCalled();
  harness.erase.mockImplementationOnce(() => { throw new Error(marker); });
  expect(eraseSubjectRequest(workspace, requestId).state).toBe("erase-interrupted");
  harness.readConsumption.mockReturnValue({ executionId: "dsar:different-request" });
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("different erasure");
  harness.readConsumption.mockReturnValue({ executionId: `dsar:${requestId}` });
  const result = eraseSubjectRequest(workspace, requestId);
  expect(result.state).toBe("erasure-recorded");
  expect(harness.consumeApproval).toHaveBeenCalledTimes(1);
  expect(harness.erase).toHaveBeenLastCalledWith({ workspace, requestId, hits: [firstHit] });
  expect(JSON.stringify(result)).not.toContain(marker);
  expect(readFileSync(join(workspace, ".amc", "evidence.sqlite")).includes(Buffer.from(marker))).toBe(false);
});

test("refuses to start or resume a signed legacy grant without an authenticated requester", () => {
  const requestId = review("erasure");
  const before = readDsarWorkflowSteps(workspace, requestId);
  const reviewStep = before.at(-1)?.body;
  if (reviewStep?.action !== "review") throw new Error("Expected a signed review fixture.");
  appendDsarWorkflowStep(workspace, requestId, before, { action: "approval", approvalId, agentId: "agent", requestBindingDigest: "d".repeat(64) });
  const withApproval = readDsarWorkflowSteps(workspace, requestId);
  appendDsarWorkflowStep(workspace, requestId, withApproval, { action: "erase-started", approvalId, reviewSha256: reviewStep.reviewSha256,
    pendingSha256: sha256Hex(canonicalize([firstHit])) });
  const withStart = readDsarWorkflowSteps(workspace, requestId);
  harness.readConsumption.mockReturnValue({ executionId: `dsar:${requestId}` });
  expect(() => eraseSubjectRequest(workspace, requestId)).toThrow("no authenticated requester");
  expect(harness.readConsumption).not.toHaveBeenCalled();
  expect(harness.erase).not.toHaveBeenCalled();
  expect(readDsarWorkflowSteps(workspace, requestId)).toEqual(withStart);
});

test("recomputes the signed step hash before folding a tampered request", () => {
  const requestId = review("rectification-note");
  expect(recordSubjectRectificationNote(workspace, requestId, "subject-reported-inaccuracy").rectificationNote)
    .toEqual({ action: "rectification-note", reason: "subject-reported-inaccuracy" });
  const ledger = openLedger(workspace);
  try {
    const last = ledger.db.prepare("SELECT id FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as { id: string };
    const triggers = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as { name: string }[];
    for (const { name } of triggers) ledger.db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
    ledger.db.prepare("UPDATE evidence_events SET meta_json = json_set(meta_json, '$.dsarStep.reason', 'manual-follow-up') WHERE id = ?").run(last.id);
  } finally {
    ledger.close();
  }
  expect(() => readSubjectRequest(workspace, requestId)).toThrow("verification");
});
