import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getApprovalInboxItem } from "../../src/approvals/approvalInbox.js";
import { listApprovalDecisions, listApprovalRequests } from "../../src/approvals/approvalChainStore.js";
import { auditRequestApproveForApi, auditRequestCreateForApi, auditRequestListForApi } from "../../src/audit/auditApi.js";
import { installPolicy, makeFixture, type EsignFixture } from "../esign/esignHarness.js";

vi.mock("../../src/vault/operatorContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/vault/operatorContext.js")>(), interactiveOperator: () => ({ ok: true })
}));

let fx: EsignFixture;
beforeEach(() => { fx = makeFixture(); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); });

test("an owner's approval that still needs a signature leaves one request the owner can sign, not a new one per click", async () => {
  await installPolicy(fx, [{ select: "approval:class:SECURITY" }]);
  const { requestId } = auditRequestCreateForApi({ workspace: fx.workspace, requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"],
    requesterUserId: "the-auditor" }).request;
  const approve = () => auditRequestApproveForApi({ workspace: fx.workspace, requestId, actorUserId: fx.owner.userId, actorUsername: "owner",
    actorRoles: ["OWNER"], actorAuthentication: "authenticated", reason: "looked at the items" });
  const card = () => auditRequestListForApi(fx.workspace, "owner").find(row => row.requestId === requestId)!;

  expect(approve).toThrow(/needs an electronic signature.*No decision was recorded/s);
  const [only, ...more] = listApprovalRequests({ workspace: fx.workspace, agentId: "default" });
  expect(more).toHaveLength(0);
  expect(card()).toMatchObject({ pendingApprovalRequestId: only!.approvalRequestId, review: { state: "PENDING", received: 0, required: 2, canReview: true } });

  expect(approve()).toMatchObject({ created: false, approvalRequestId: only!.approvalRequestId });
  expect(listApprovalRequests({ workspace: fx.workspace, agentId: "default" })).toHaveLength(1);
  expect(listApprovalDecisions({ workspace: fx.workspace, agentId: "default", includeUncounted: true })).toHaveLength(0);
  expect(getApprovalInboxItem({ workspace: fx.workspace, agentId: "default", approvalRequestId: only!.approvalRequestId }).status).toBe("PENDING");
});
