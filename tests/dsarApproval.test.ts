import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { createApprovalForIntent, createApprovalForIntentAsync, decideApprovalForIntent, SUBJECT_ERASURE_APPROVAL_TOOL } from "../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest, listApprovalDecisions, loadApprovalRequestRecord, prepareApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { waitingList } from "../src/approvals/waitingList.js";
import { decideApprovalInStudio } from "../src/approvals/approvalStudioService.js";
import { addUser, createSession, initUsersConfig, revokeSessionByToken } from "../src/auth/authApi.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { authorizeSubjectErasureApproval, subjectErasureApprovalIntent, type SubjectErasureApprovalAuthority } from "../src/vault/dsarApprovalAuthority.js";
import { openSubjectRequest, requestSubjectErasureApproval, reviewSubjectRequest, searchSubjectRequest } from "../src/vault/dsarWorkflow.js";

const operator = vi.hoisted(() => ({ active: false, omit: false }));
vi.mock("../src/vault/operatorContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vault/operatorContext.js")>(),
  interactiveOperator: () => operator.active ? { ok: true } : { ok: false, reason: "agent-marker" }
}));
vi.mock("../src/session/sessionSubjectSearch.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/sessionSubjectSearch.js")>(),
  searchSessionSubjects: () => ({ complete: !operator.omit, hits: [], omissions: operator.omit ? ["archived-or-pruned"] : [],
    coverageFailures: [], contentOmissions: operator.omit ? [{ code: "archived-or-pruned", count: 1,
      rows: [{ sessionId: "archived-session", eventId: "archived-event" }] }] : [], rowsChecked: 1, rowsScanned: 1,
    sessionsChecked: 1, sessionsScanned: 1, peakEventRows: 1, trustRoot: { monitorFingerprint: "0".repeat(64), anchored: false }
  } satisfies ReturnType<typeof import("../src/session/sessionSubjectSearch.js").searchSessionSubjects>)
}));
let workspace: string;
let root: string;

beforeEach(() => {
  operator.active = false;
  operator.omit = false;
  root = mkdtempSync(join(tmpdir(), "amc-dsar-approval-"));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function approvalInput(toolName: string) {
  return { workspace, agentId: "default", initiator: "requester", intentId: "reviewed-intent", toolName,
    actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
    intentPayload: { request: "opaque" }, quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true } } as const;
}

function reviewedRequest(): string {
  const identifiers = ["synthetic-private-identifier"];
  const { requestId } = openSubjectRequest(workspace, "erasure", identifiers);
  searchSubjectRequest(workspace, requestId, identifiers);
  reviewSubjectRequest(workspace, requestId, []);
  return requestId;
}

function requesterLogin() {
  const { owner: user } = initUsersConfig({ workspace, username: "requester-account", password: "test-requester-account-password" });
  const { token } = createSession({ workspace, user });
  const tokenFile = join(root, "requester.session");
  writeFileSync(tokenFile, token, { mode: 0o600 });
  return { user, token, tokenFile };
}

function pending() {
  operator.active = true;
  const requestId = reviewedRequest();
  const { tokenFile } = requesterLogin();
  const out = requestSubjectErasureApproval(workspace, requestId, "default", tokenFile);
  operator.active = false;
  return loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId: out.approval!.approvalId, requireValidSignature: true });
}

test("requires a live requester login and refuses the same stable account at review", () => {
  operator.active = true;
  const requestId = reviewedRequest();
  expect(() => requestSubjectErasureApproval(workspace, requestId, "default", join(root, "missing"))).toThrow("workspace account");
  const { user, token, tokenFile } = requesterLogin();
  const alternate = addUser({ workspace, username: "alternate-account", roles: ["APPROVER"], password: "test-alternate-account-password" });
  const alternateFile = join(root, "alternate.session");
  writeFileSync(alternateFile, createSession({ workspace, user: alternate }).token, { mode: 0o600 });
  const report = requestSubjectErasureApproval(workspace, requestId, "default", tokenFile);
  expect(report.approval?.requesterUserId).toBe(user.userId);
  expect(report).toMatchObject({ erasureApprovalRequirement: "Erasure requires two separately signed-in reviewer accounts, neither of them the requester." });
  const request = loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId: report.approval!.approvalId, requireValidSignature: true });
  expect(request.initiator).toBe(user.userId);
  // Studio takes neither answer for an erasure, so the admin token is not offered a no.
  expect(waitingList(workspace, { workspace, principalId: "bootstrap-admin" } as never).items).toMatchObject([{ id: request.approvalRequestId, you: "terminal" }]);
  expect(() => requestSubjectErasureApproval(workspace, requestId, "default", alternateFile)).toThrow("requester");
  expect(() => decideApprovalForIntent({ workspace, agentId: "default", approvalId: request.approvalRequestId,
    decision: "APPROVED", mode: "EXECUTE", reason: "Reviewed", username: user.username, userId: user.userId,
    userRoles: user.roles, reviewerAuthentication: "authenticated", expectedRequestDigestSha256: approvalRequestBindingDigest(request) }))
    .toThrow(/(?:requester account|initiator) cannot approve/);
  expect(listApprovalDecisions({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId })).toEqual([]);
  revokeSessionByToken({ workspace, token });
  expect(() => requestSubjectErasureApproval(workspace, requestId, "default", tokenFile)).toThrow("workspace account");
});

test("reserves the subject erasure tool at both engines and the shared request writer", async () => {
  const input = approvalInput(SUBJECT_ERASURE_APPROVAL_TOOL);
  expect(() => createApprovalForIntent(input)).toThrow("reserved");
  await expect(createApprovalForIntentAsync(input)).rejects.toThrow("reserved");
  const bound = "a".repeat(64);
  expect(() => prepareApprovalRequestRecord({ ...input, requiredApprovals: 2, requireDistinctUsers: true,
    rolesAllowed: ["APPROVER"], ttlMinutes: 15,
    boundHashes: { intentHash: bound, policyHash: bound, toolsHash: bound, budgetsHash: bound, leaseConstraintsHash: bound } }))
    .toThrow("reserved");
});

function boundErasureRecord(authority: SubjectErasureApprovalAuthority): Parameters<typeof prepareApprovalRequestRecord>[0] {
  const { requestId, reviewSha256, requesterUserId } = authority;
  const intent = subjectErasureApprovalIntent(requestId, reviewSha256, requesterUserId, authority.omissionDigest);
  const digest = sha256Hex(canonicalize(intent));
  return { ...approvalInput(SUBJECT_ERASURE_APPROVAL_TOOL), initiator: requesterUserId, intentId: `dsar:${requestId}`,
    requiredApprovals: 2, requireDistinctUsers: true, rolesAllowed: ["APPROVER"], ttlMinutes: 15, authorizationIntent: intent,
    boundHashes: { intentHash: digest, policyHash: digest, toolsHash: digest, budgetsHash: digest, leaseConstraintsHash: digest } };
}

test("binds the exact acknowledged omissions to the approval shown to reviewers", () => {
  operator.active = true;
  operator.omit = true;
  const identifiers = ["synthetic-private-identifier"];
  const { requestId } = openSubjectRequest(workspace, "erasure", identifiers);
  searchSubjectRequest(workspace, requestId, identifiers);
  const review = reviewSubjectRequest(workspace, requestId, [], true).review!;
  const { tokenFile } = requesterLogin();
  const { authority } = authorizeSubjectErasureApproval(workspace, requestId, tokenFile);
  const base = boundErasureRecord(authority);
  const changed = { ...base.authorizationIntent, omissionDigest: "0".repeat(64) };
  expect(() => prepareApprovalRequestRecord({ ...base, authorizationIntent: changed,
    boundHashes: { ...base.boundHashes, intentHash: sha256Hex(canonicalize(changed)) } }, undefined, authority)).toThrow("reserved");
  const created = requestSubjectErasureApproval(workspace, requestId, "default", tokenFile);
  const request = loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId: created.approval!.approvalId, requireValidSignature: true });
  expect(request.authorizationIntent).toMatchObject({ omissionDigest: review.omissionDigest });
  expect(request.authorizationIntent).not.toHaveProperty("contentOmissions");
  expect(created.manualContent?.omissions).toEqual(review.contentOmissions);
  expect(request.boundHashes.intentHash).toBe(sha256Hex(canonicalize(request.authorizationIntent)));
});

test("binds the shared writer to the authorized request, review, requester and quorum before preparing any files", () => {
  operator.active = true;
  const requestId = reviewedRequest();
  const { tokenFile } = requesterLogin();
  const fresh = () => authorizeSubjectErasureApproval(workspace, requestId, tokenFile).authority;
  const directories = vi.fn();
  const attempt = (label: string, change: (input: ReturnType<typeof boundErasureRecord>) => ReturnType<typeof boundErasureRecord>) => {
    const authority = fresh();
    expect.soft(() => prepareApprovalRequestRecord(change(boundErasureRecord(authority)), directories, authority), label).toThrow("reserved");
    expect.soft(directories, label).not.toHaveBeenCalled();
    directories.mockClear();
  };
  attempt("different workspace", input => ({ ...input, workspace: join(root, "different-workspace") }));
  attempt("different request", input => ({ ...input, intentId: "dsar:different-request" }));
  attempt("different requester", input => ({ ...input, initiator: "different-account" }));
  attempt("changed review in signed intent", input => ({ ...input, authorizationIntent: { ...input.authorizationIntent, reviewSha256: sha256Hex("changed-review") } }));
  attempt("changed bound intent hash", input => ({ ...input, boundHashes: { ...input.boundHashes, intentHash: sha256Hex("changed-intent") } }));
  attempt("sparse quorum", input => ({ ...input, requiredApprovals: 1 }));
  attempt("repeated account quorum", input => ({ ...input, requireDistinctUsers: false }));
});

test("spends subject erasure authority once at the shared writer", () => {
  operator.active = true;
  const requestId = reviewedRequest();
  const { tokenFile } = requesterLogin();
  const { authority } = authorizeSubjectErasureApproval(workspace, requestId, tokenFile);
  const input = boundErasureRecord(authority);
  expect(prepareApprovalRequestRecord(input, undefined, authority).request.intentId).toBe(`dsar:${requestId}`);
  expect(() => prepareApprovalRequestRecord(input, undefined, authority)).toThrow("reserved");
});

function ordinaryPending() {
  return createApprovalForIntent({ workspace, agentId: "default", initiator: "requester", intentId: "reviewed-intent", toolName: "fs.write",
    actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
    intentPayload: { request: "opaque" }, quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true } }).request;
}

test("refuses authenticated decisions from an agent even when the approval digest matches", () => {
  const request = pending();
  const selection = { workspace, agentId: "default", approvalId: request.approvalRequestId };
  const decision = { ...selection, decision: "APPROVED", mode: "EXECUTE", reason: "sensitive data",
    username: "reviewer-one", userId: "reviewer-one", userRoles: ["APPROVER"], reviewerAuthentication: "authenticated" } as const;
  const input = { ...decision, userRoles: [...decision.userRoles] };
  const expectedRequestDigestSha256 = approvalRequestBindingDigest(request);
  expect(() => decideApprovalForIntent({ ...input, expectedRequestDigestSha256 })).toThrow("signed-in person");
  operator.active = true;
  expect(() => decideApprovalForIntent(input)).toThrow("reviewed request digest");
  expect(decideApprovalForIntent({ ...input, expectedRequestDigestSha256 }).approval.status).toBe("PENDING");
  expect(() => decideApprovalForIntent({ ...input, expectedRequestDigestSha256 })).toThrow("distinct approver");
  expect(decideApprovalForIntent({ ...input, username: "reviewer-two", userId: "reviewer-two", expectedRequestDigestSha256 })
    .approval.status).toBe("QUORUM_MET");
  expect(listApprovalDecisions({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId }).map(row => row.reason))
    .toEqual(["Erasure review approved.", "Erasure review approved."]);
});

test("refuses a Studio erasure attempt before writing any audit while other decisions keep their existing path", async () => {
  const request = pending();
  const writeAudit = vi.fn();
  await expect(decideApprovalInStudio({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId,
    actor: { isAdmin: false, username: "reviewer", userId: "reviewer", roles: ["APPROVER"], authSource: "LOCAL_USER" },
    input: { decision: "APPROVE_EXECUTE", reason: "sensitive data" }, requireExplicitDecision: true, writeAudit })).rejects.toThrow("own terminal");
  expect(writeAudit).not.toHaveBeenCalled();

  const normal = ordinaryPending();
  expect(decideApprovalForIntent({ workspace, agentId: "default", approvalId: normal.approvalRequestId,
    decision: "APPROVED", mode: "EXECUTE", reason: "normal approval", username: "reviewer", userId: "reviewer",
    userRoles: ["APPROVER"], reviewerAuthentication: "authenticated" }).approval.status).toBe("PENDING");
});
