import { listApprovalDecisions, loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { needsPlanReview, PROJECT_PLAN_REVIEW_REQUIRED, type ApprovalDecisionKind, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { approvalDecisionRecord } from "./esignRecord.js";
import { esignRequiredFor } from "./esignQuorum.js";
import { makeEsignature } from "./esignSign.js";
import type { EsignAttachment } from "./esignSchemas.js";

/**
 * The engine's read-only refusals (initiator, same user twice), run before a password is asked so a refusal leaves no
 * signature row. CLI and Studio both call it; the engine still enforces both when the decision is written.
 */
export function assertSignableApproval(workspace: string, request: ApprovalRequestRecord, decision: ApprovalDecisionKind,
  reviewer: { userId: string; username: string }): void {
  if (decision === "DENY" || !request.requireDistinctUsers) return;
  if (isApprovalInitiator(request, reviewer)) throw new Error("The initiator cannot approve their own request. Nothing was signed.");
  const prior = listApprovalDecisions({ workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId })
    .some(row => row.decision !== "DENY" && (row.userId === reviewer.userId || row.username === reviewer.username));
  if (prior) throw new Error("You have already approved this request; a distinct approver is required. Nothing was signed.");
}

/**
 * `amc approvals approve|deny --sign <meaning>`: signs the decision about to be recorded and returns the spread for
 * `decideApprovalForIntent`. Without `--sign` it returns `{}` and the engine applies the request's requirement. The engine's
 * read-only refusals run first, so only a race between the two can leave a signature row with no decision (an orphan).
 */
export async function approvalEsignFields(input: {
  workspace: string; agentId: string; approvalId: string; sign?: string; sessionTokenFile?: string; decision: ApprovalDecisionKind;
  reason: string; reviewer: { userId: string; username: string; authentication: string; boundDigest?: string };
}): Promise<{ esign?: EsignAttachment }> {
  if (input.sign === undefined) return {};
  const { workspace, reviewer } = input;
  if (reviewer.authentication !== "authenticated" || input.sessionTokenFile === undefined || reviewer.boundDigest === undefined) {
    throw new Error("--sign needs --session-token-file and --expect-request-digest: a signature binds the request you reviewed. Nothing was signed.");
  }
  const request = loadApprovalRequestRecord({ workspace, agentId: input.agentId, approvalRequestId: input.approvalId, requireValidSignature: true });
  if (needsPlanReview(request)) throw new Error(PROJECT_PLAN_REVIEW_REQUIRED);
  assertSignableApproval(workspace, request, input.decision, reviewer);
  const required = esignRequiredFor(request, input.decision) ? request.esignRequirement! : null;
  const esign = await makeEsignature({ workspace, sessionTokenFile: input.sessionTokenFile, meaning: input.sign,
    record: approvalDecisionRecord(request, input.decision, input.reason), request, requirement: required, selector: null, reason: input.reason });
  return { esign };
}
