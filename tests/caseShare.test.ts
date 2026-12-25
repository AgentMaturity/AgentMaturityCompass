import { gunzipSync, gzipSync } from "node:zlib";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { expect, test } from "vitest";
import { mkdtempSync, readFileSync, renameSync, linkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { initWorkspace } from "../src/workspace.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest, loadApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { auditBinderExportExecuteForApi, auditBinderExportForApi } from "../src/audit/auditApi.js";
import { previewCase } from "../src/audit/caseReview.js";
import { requestCase, reviewerCopy, caseDownload } from "../src/audit/caseShare.js";

test("only an exact consumed review allows a repeated download away from this computer", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "case-share-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initApprovalPolicy(workspace);
  const actor = { id: "requester", name: "requester" };
  const local = await auditBinderExportForApi({ workspace });
  expect(caseDownload(workspace, local.binder.binderId, false).status).toBe(403);
  expect(caseDownload(workspace, local.binder.binderId, true).status).toBe(200);
  const p = await previewCase(workspace, actor, {
    scopeType: "WORKSPACE",
    scopeId: "workspace",
    reader: { name: "Inspector", kind: "auditor" },
    omit: [],
    externalShare: true
  });
  const { approvalRequestId } = requestCase(workspace, actor, { reviewId: p.reviewId, digest: p.digest, externalShare: true });
  const item = { workspace, agentId: "default", approvalRequestId };
  const execute = () => auditBinderExportExecuteForApi({ workspace, approvalRequestId }, { studioExport: true });
  await expect(execute()).rejects.toMatchObject({ code: "SHARE_PENDING" });
  const request = loadApprovalRequestRecord({ ...item, requireValidSignature: true });
  expect(reviewerCopy(workspace, approvalRequestId, { id: "reader", name: "reader" }, ["AUDITOR"])?.files).toEqual(p.files);
  expect(reviewerCopy(workspace, approvalRequestId, actor, ["OWNER"])).toBeNull();
  for (const role of ["OWNER", "AUDITOR"] as const) {
    decideApprovalForIntent({
      workspace,
      agentId: "default",
      approvalId: approvalRequestId,
      decision: "APPROVED",
      mode: "EXECUTE",
      userId: role,
      username: role,
      userRoles: [role],
      reviewerAuthentication: "authenticated",
      reason: "Reviewed",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request)
    });
  }
  const result = await execute();
  const read = () => caseDownload(workspace, result.binder.binderId, false);
  expect(read()).toMatchObject({ status: 200, bytes: readFileSync(result.outFile) });
  expect(read().status).toBe(200);
  await expect(execute()).rejects.toMatchObject({ code: "SHARE_USED" });
  const original = readFileSync(result.outFile);
  writeFileSync(result.outFile, gzipSync(gunzipSync(original), { level: 0 }));
  expect(read()).toMatchObject({ status: 403, code: "SHARE_REQUIRED" });
  writeFileSync(result.outFile, original);
  const copy = result.outFile + ".other.amcaudit";
  writeFileSync(copy, original);
  expect(read()).toMatchObject({ status: 409, code: "BINDER_DUPLICATE" });
  renameSync(copy, join(workspace, "other-copy"));
  expect(read().status).toBe(200);
  const receipt = join(workspace, ".amc/audit/shares", result.sha256 + ".json");
  writeFileSync(receipt, "{}");
  expect(read().status).toBe(403);
  linkSync(result.outFile, join(workspace, "other"));
  expect(caseDownload(workspace, result.binder.binderId, true).status).not.toBe(200);
}, 90000);
