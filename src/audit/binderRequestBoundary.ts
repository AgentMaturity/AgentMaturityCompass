import { captureAuditOutputAliases } from "./binderOutputAliases.js";
import { join } from "node:path";
import { pendingApprovalSchema } from "./evidenceRequestSchema.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent, captureOrgPairsAuthority } from "../org/preparedOrgPairs.js";
import { captureWorkspaceLogAuthority } from "../transparency/asyncWorkspaceAppend.js";
import { verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { assertRequestMap, evidenceIntentHash } from "./evidenceReview.js";
import { captureVerifiedEvidenceRequest } from "./evidenceRequestStore.js";
import type { AuditPublicationOptions } from "./binderPublication.js";
import { inCheckPass } from "../utils/checkPass.js";

export function captureAuditApiAuthority(workspace: string, options: AuditPublicationOptions) {
  const bundle = captureOrgPairsAuthority(workspace, options.beforePublish), log = captureWorkspaceLogAuthority(workspace, bundle);
  return inCheckPass(() => { bundle(); log.assertCurrent(); });
}


export function captureBinderFulfillment(workspace: string, requestId: string, assertOriginal: () => void) {
  const selected = captureVerifiedEvidenceRequest(workspace, requestId), request = selected.request;
  if (request.status !== "OPEN" && request.status !== "APPROVED") throw new Error("audit evidence request is not fulfillable");
  assertRequestMap(workspace, request);
  const path = join(workspace, ".amc", "audit", "requests", "pending", `${requestId}.approval.json`), before = captureOrgFiles([path], workspace);
  const bytes = orgPairBytes(before, path); if (bytes === null) throw new Error("pending audit fulfillment approval is missing");
  const pending = pendingApprovalSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (pending.requestId !== request.requestId) throw new Error("audit fulfillment approval identity differs");
  const expectedIntentHash = evidenceIntentHash(request);
  const assertRequestCurrent = inCheckPass(() => { assertOriginal(); selected.assertCurrent(); assertOrgPairsCurrent(before); });
  const assertCurrent = inCheckPass(() => { assertRequestCurrent();
    const verified = verifyApprovalForExecution({ workspace, approvalId: pending.approvalRequestId, expectedAgentId: pending.agentId,
      expectedIntentId: pending.intentId, expectedIntentHash, expectedToolName: "audit.request.fulfill", expectedActionClass: "SECURITY" });
    if (!verified.ok) throw new Error("audit fulfillment approval is not executable");
    assertRequestCurrent();
  });
  assertCurrent(); return { request, assertRequestCurrent, pending: structuredClone(pending), assertCurrent, assertPendingCurrent: () => assertOrgPairsCurrent(before), assertOutputsSafe(paths: readonly string[]) {
    captureAuditOutputAliases(paths, [...selected.paths, path])();
  } };
}
export class AuditBinderExecutionError extends Error {
  readonly code = "AUDIT_BINDER_EXECUTION_INCOMPLETE";
  constructor(readonly phase: string, readonly completedBinder: { outFile: string; sha256: string } | null,
    readonly approvalConsumed: boolean | null, readonly pendingRemoved: boolean, cause: unknown) {
    super("audit binder execution did not complete; acknowledged binder and approval effects are retained", { cause }); this.name = "AuditBinderExecutionError";
  }
}
