import { SELECTED_REPORT_EXPORT } from "./disclosureTools.js";
import { countedApprovalDecisions } from "../approvals/approvalChainStore.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "../approvals/approvalQuorum.js";
import type { ApprovalDecisionRecord, ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { AuditSelectionError } from "./auditSelection.js";
import { captureAuditBinderPolicies } from "./binderCollectionPlan.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { inCheckPass } from "../utils/checkPass.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { EvidenceRequest } from "./evidenceRequestSchema.js";

const checkedMap = inCheckPass((workspace: string) => {
  const selection = captureAuditBinderPolicies(workspace, false);
  const digest = sha256Hex(canonicalize(selection.map));
  selection.assertCurrent();
  const matches = new Map<string, number>();
  for (const family of selection.map.auditMap.controlFamilies) {
    for (const { controlId } of family.controls) matches.set(controlId, (matches.get(controlId) ?? 0) + 1);
  }
  return { digest, matches };
});

export function controlMapDigest(workspace: string, items: EvidenceRequest["requestedItems"], expected?: string) {
  if (!items.some(item => item.kind === "CONTROL")) return undefined;
  try {
    const { digest, matches } = checkedMap(workspace);
    if (expected && expected !== digest) throw new Error();
    for (const item of items) {
      if (item.kind === "CONTROL" && matches.get(item.controlId) !== 1)
        throw new AuditSelectionError("Choose controls that each appear once in the active map. Refresh the control list and review the selection.");
    }
    return digest;
  } catch (error) {
    if (error instanceof AuditSelectionError) throw error;
    throw new AuditSelectionError("The signed control list changed or could not be verified. Review the current controls and create a new request.", 409);
  }
}

export function assertRequestMap(workspace: string, request: EvidenceRequest) {
  if (controlMapDigest(workspace, request.requestedItems, request.controlMapSha256) !== request.controlMapSha256)
    throw new AuditSelectionError("These controls have no matching signed map. Review the current controls and request them again.", 409);
}

export function evidenceIntent(request: EvidenceRequest) {
  return { requestId: request.requestId, scopeType: request.scope.type, scopeId: request.scope.id, requestedItems: request.requestedItems,
    ...(request.controlMapSha256 ? { controlMapSha256: request.controlMapSha256 } : {}) };
}

export function evidenceIntentHash(request: EvidenceRequest): string {
  return sha256Hex(canonicalize(evidenceIntent(request)));
}

export function requestDigest(request: EvidenceRequest): string {
  return sha256Hex(canonicalize(request));
}

function enforcesDisclosureFloor(grant: ApprovalRequestRecord): boolean {
  return grant.requiredApprovals >= 2 && grant.requireDistinctUsers && grant.rolesAllowed.includes("OWNER");
}

/**
 * The decision rows the quorum counted, in the order it counts them: a row is kept only when adding it raises the count.
 * The grant was verified before this runs, so expiry is not re-judged here.
 */
export function disclosureApprovals(request: ApprovalRequestRecord, rows: readonly ApprovalDecisionRecord[]): ApprovalDecisionRecord[] {
  const ordered = countedApprovalDecisions([...rows].sort((a, b) => a.decisionTs - b.decisionTs));
  const received = (decisions: ApprovalDecisionRecord[]) => evaluateApprovalQuorum({ request, decisions, now: request.expiresTs }).received;
  const counted = ordered.filter((_, index) => received(ordered.slice(0, index + 1)) > received(ordered.slice(0, index)));
  const independent = (row: ApprovalDecisionRecord) => row.authentication === "authenticated" && !isApprovalInitiator(request, row);
  if (!enforcesDisclosureFloor(request) || counted.length < request.requiredApprovals ||
      !counted.some(row => row.roles.includes("OWNER")) || !counted.every(independent) ||
      new Set(counted.map(row => row.username)).size !== counted.length || new Set(counted.map(row => row.userId)).size !== counted.length)
    throw new AuditSelectionError("An owner and a different reviewer must approve this selection. The requester cannot count.", 409);
  return counted;
}

type Pending = { requestId: string; intentId: string; agentId: string; approvalRequestId: string };
export type EvidenceReview = {
  state: "CLOSED" | "HELD" | "NEEDS_OWNER" | "PENDING" | "READY";
  requestSha256: string;
  canReview: boolean;
  approvalUsed?: boolean;
  required?: number;
  received?: number;
  approvalDigestSha256?: string;
};

/** The pending file locates the approval only. The signed intent and the normal
 * approval inbox must agree with this request before showing any action. */
export function reviewEvidence(workspace: string, request: EvidenceRequest, pending: Pending | null, user?: string): EvidenceReview {
  const requestSha256 = requestDigest(request);
  const held: EvidenceReview = { state: "HELD", requestSha256, canReview: false };
  if (request.status === "REJECTED" || request.status === "FULFILLED") return { ...held, state: "CLOSED" };
  try { assertRequestMap(workspace, request); } catch { return held; }
  const independent = !!user && sha256Hex(user).slice(0, 16) !== request.requesterUserIdHash;
  if (!pending) return { state: "NEEDS_OWNER", requestSha256, canReview: independent };
  try {
    const item = getApprovalInboxItem({ workspace, agentId: pending.agentId, approvalRequestId: pending.approvalRequestId });
    const grant = item.request;
    if (pending.requestId !== request.requestId || grant.approvalRequestId !== pending.approvalRequestId
      || grant.intentId !== pending.intentId || grant.agentId !== pending.agentId || grant.actionClass !== "SECURITY"
      || grant.toolName !== SELECTED_REPORT_EXPORT || grant.boundHashes.intentHash !== evidenceIntentHash(request)
      || grant.initiator !== "sha256-16:" + request.requesterUserIdHash
      || !item.chainIntegrity.valid || !item.contextIntegrity.valid) return held;
    if (!enforcesDisclosureFloor(grant)) return held;
    if (item.status === "CONSUMED") return { ...held, approvalUsed: true };
    if (item.executionReady) disclosureApprovals(grant, item.decisions);
    const state = item.executionReady ? "READY" : item.status === "PENDING" ? "PENDING" : "HELD";
    return { state, requestSha256, approvalDigestSha256: item.requestDigestSha256,
      canReview: independent && state === "PENDING" && !item.decisions.some(row => row.username === user || row.userId === user),
      received: item.quorum.received, required: item.quorum.required };
  } catch { return held; }
}
