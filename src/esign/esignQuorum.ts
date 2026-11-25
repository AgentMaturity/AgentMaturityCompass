import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { esignAttachmentSchema, type EsignAttachment, type EsignRequirement } from "./esignSchemas.js";

/** The decision fields a signature binds; a decision record or the fields about to be written. */
export type EsignDecisionView = Pick<ApprovalDecisionRecord, "approvalRequestId" | "agentId" | "userId" | "roles" | "decision" | "reason"
  | "requestDigestSha256" | "authentication">;

/**
 * Why an embedded signature does not satisfy this decision, or null when it does. Pure: the decision file's sidecar,
 * which every caller verifies before parsing, carries the cryptographic weight. With a null requirement (a voluntary
 * signature) only the binding to the record is checked; with one, meaning, role and policy must match it too.
 */
export function esignProblem(requirement: EsignRequirement | null, request: ApprovalRequestRecord, decision: EsignDecisionView,
  esign: unknown): string | null {
  if (esign === undefined || esign === null) return "missing";
  const parsed = esignAttachmentSchema.safeParse(esign);
  if (!parsed.success) return "malformed";
  const { record, chain } = parsed.data;
  const signed = record.record;
  if (signed.kind !== "approval-decision") return "kind";
  if (record.recordDigest !== sha256Hex(canonicalize(signed))) return "record-digest";
  const binding = approvalRequestBindingDigest(request);
  if (signed.requestBindingDigest !== binding || decision.requestDigestSha256 !== binding) return "binding";
  if (signed.agentId !== request.agentId || signed.approvalRequestId !== request.approvalRequestId
    || decision.approvalRequestId !== request.approvalRequestId || decision.agentId !== request.agentId) return "record";
  if (signed.decision !== decision.decision || signed.mode !== (decision.decision === "APPROVE_EXECUTE" ? "EXECUTE" : "SIMULATE")
    || signed.reasonSha256 !== sha256Hex(decision.reason)) return "decision";
  if (record.signer.userId !== decision.userId) return "signer";
  if (decision.authentication !== "authenticated") return "authentication";
  if (chain.eventId.length === 0) return "chain";
  if (requirement === null) return null;
  if (!requirement.meanings.some(meaning => meaning.id === record.meaning.id && meaning.label === record.meaning.label)) return "meaning";
  if (!record.signer.rolesAtSigning.some(role => (requirement.roles as readonly string[]).includes(role) && decision.roles.includes(role))) return "role";
  if (canonicalize(record.policy) !== canonicalize(requirement.policy)) return "policy";
  return null;
}

export function esignSatisfies(requirement: EsignRequirement, request: ApprovalRequestRecord, decision: EsignDecisionView & { esign?: EsignAttachment }): boolean {
  return esignProblem(requirement, request, decision, decision.esign) === null;
}

/** Whether the requirement asks this decision kind to be signed. A DENY is never refused for a missing signature. */
export function esignRequiredFor(request: Pick<ApprovalRequestRecord, "esignRequirement">, decision: ApprovalDecisionRecord["decision"]): boolean {
  return request.esignRequirement !== undefined && request.esignRequirement.decisions.includes(decision);
}

/** The quorum's one line: an approval that the request requires to be signed counts only with a satisfying signature. */
export function esignCountable(request: ApprovalRequestRecord, decision: ApprovalDecisionRecord): boolean {
  if (decision.decision === "DENY" || !esignRequiredFor(request, decision.decision)) return true;
  return esignSatisfies(request.esignRequirement!, request, decision);
}
