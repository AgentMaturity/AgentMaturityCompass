import { AuditSelectionError } from "./auditSelection.js";
import { captureAuditBinderPolicies } from "./binderCollectionPlan.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { inCheckPass } from "../utils/checkPass.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { EvidenceRequest } from "./evidenceRequestSchema.js";

const checkedMapDigest = inCheckPass((workspace: string) => {
  const selection = captureAuditBinderPolicies(workspace, false);
  const digest = sha256Hex(canonicalize(selection.map));
  selection.assertCurrent();
  return digest;
});

export function controlMapDigest(workspace: string, items: EvidenceRequest["requestedItems"], expected?: string) {
  if (!items.some(item => item.kind === "CONTROL")) return undefined;
  try {
    const digest = checkedMapDigest(workspace);
    if (expected && expected !== digest) throw new Error();
    return digest;
  } catch {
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

type Pending = { requestId: string; intentId: string; agentId: string; approvalRequestId: string };
export type EvidenceReview = {
  state: "CLOSED" | "HELD" | "NEEDS_OWNER" | "PENDING" | "READY";
  requestSha256: string;
  canReview: boolean;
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
      || grant.toolName !== "audit.request.fulfill" || grant.boundHashes.intentHash !== evidenceIntentHash(request)
      || grant.initiator !== "sha256-16:" + request.requesterUserIdHash
      || !item.chainIntegrity.valid || !item.contextIntegrity.valid) return held;
    const state = item.executionReady ? "READY" : item.status === "PENDING" ? "PENDING" : "HELD";
    return { state, requestSha256, approvalDigestSha256: item.requestDigestSha256,
      canReview: independent && state === "PENDING" && !item.decisions.some(row => row.username === user || row.userId === user),
      received: item.quorum.received, required: item.quorum.required };
  } catch { return held; }
}
