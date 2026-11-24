import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { createApprovalForIntent, decideApprovalForIntent, SUBJECT_ERASURE_APPROVAL_TOOL } from "../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest, listApprovalDecisions } from "../src/approvals/approvalChainStore.js";
import { decideApprovalInStudio } from "../src/approvals/approvalStudioService.js";

const operator = vi.hoisted(() => ({ active: false }));
vi.mock("../src/vault/operatorContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vault/operatorContext.js")>(),
  interactiveOperator: () => operator.active ? { ok: true } : { ok: false, reason: "agent-marker" }
}));
let workspace: string;
let root: string;

beforeEach(() => {
  operator.active = false;
  root = mkdtempSync(join(tmpdir(), "amc-dsar-approval-"));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function pending(toolName = SUBJECT_ERASURE_APPROVAL_TOOL) {
  return createApprovalForIntent({ workspace, agentId: "default", initiator: "requester", intentId: "reviewed-intent", toolName,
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

  const normal = pending("fs.write");
  expect(decideApprovalForIntent({ workspace, agentId: "default", approvalId: normal.approvalRequestId,
    decision: "APPROVED", mode: "EXECUTE", reason: "normal approval", username: "reviewer", userId: "reviewer",
    userRoles: ["APPROVER"], reviewerAuthentication: "authenticated" }).approval.status).toBe("PENDING");
});
