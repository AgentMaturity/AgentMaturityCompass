import { join } from "node:path";
import { z } from "zod";
import {
  loadApprovalRequestRecord,
  inspectApprovalChainIntegrity,
  loadApprovalConsumed,
  listApprovalDecisions,
  approvalRequestBindingDigest
} from "../approvals/approvalChainStore.js";
import { approvalStatusPayload } from "../approvals/approvalEngine.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { captureOrgFiles, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import { readAuditBundlePair } from "./binderFileVerification.js";
import { disclosureApprovals } from "./evidenceReview.js";
import { FULL_REPORT_EXPORT } from "./disclosureTools.js";
import { claimReview, type CasePreview } from "./caseReview.js";
import { readDraft, CaseChanged } from "./caseDraft.js";
import { auditBinderExportRequestForApi } from "./auditApi.js";
import { parseScope } from "./auditSelection.js";
import { binderInventory, type AuditBinderCreateResult } from "./binderArtifact.js";
import { publishAuditFiles } from "./binderPublication.js";
import { reviewedExport, type ReviewBinding } from "./externalShare.js";
import { paperSchema, type CaseActor, type Confirmation } from "./caseSchema.js";

const messages = {
  SHARE_PENDING: "The file still needs approval from two other people, including an owner.",
  SHARE_DENIED: "The request was refused or cancelled. Make a new request.",
  SHARE_EXPIRED: "The time for approval ran out. Make a new request.",
  SHARE_USED: "This approval has already been used. Open the saved file."
};
export class ShareRefusal extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}
export function checkShareStatus(workspace: string, approvalId: string, agentId = "default"): void {
  const { status } = approvalStatusPayload({ workspace, approvalId, agentId });
  if (status !== "QUORUM_MET")
    throw new ShareRefusal(
      status === "CONSUMED"
        ? "SHARE_USED"
        : status === "EXPIRED"
        ? "SHARE_EXPIRED"
        : status === "PENDING"
        ? "SHARE_PENDING"
        : "SHARE_DENIED"
    );
}

export function requestCase(
  workspace: string,
  actor: CaseActor,
  confirmation: Confirmation
): ReturnType<typeof auditBinderExportRequestForApi> {
  const { draft, check } = claimReview(workspace, actor, confirmation);
  const { caseFile } = draft.binder;
  if (!caseFile || !draft.selection.externalShare) throw new CaseChanged();
  const review: ReviewBinding = {
    ...confirmation,
    externalShare: true,
    requesterId: actor.id,
    reader: caseFile.reader,
    fromTs: caseFile.fromTs,
    throughTs: caseFile.throughTs,
    omit: draft.selection.omit
  };
  check();
  return auditBinderExportRequestForApi(
    { workspace, agentId: "default", initiator: actor.id, ...parseScope(draft.selection), outFile: draft.outFile, review },
    { studioExport: true }
  );
}

export function reviewerCopy(
  workspace: string,
  approvalRequestId: string,
  actor: CaseActor,
  roles: string[]
): (CasePreview & { requestDigestSha256: string }) | null {
  const params = { workspace, agentId: "default", approvalRequestId: safeIdSchema.parse(approvalRequestId) };
  const request = loadApprovalRequestRecord({ ...params, requireValidSignature: true });
  if (
    !inspectApprovalChainIntegrity(params).valid ||
    !request.rolesAllowed.some((role) => roles.includes(role)) ||
    isApprovalInitiator(request, { userId: actor.id, username: actor.name }) ||
    !["PENDING", "QUORUM_MET"].includes(approvalStatusPayload({ ...params, approvalId: approvalRequestId }).status)
  )
    return null;
  const { review } = reviewedExport(workspace, request);
  if (!review) return null;
  const { draft } = readDraft(workspace, review, true);
  const papers = draft.binder.caseFile!.papers.map((p) =>
    paperSchema.parse(JSON.parse(Buffer.from(draft.files.find((f) => f.path === p.path)!.contentBase64, "base64").toString()))
  );
  return {
    ...draft,
    papers,
    externalShare: true,
    digest: review.digest,
    expiresTs: request.expiresTs,
    requestDigestSha256: approvalRequestBindingDigest(request)
  };
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const receiptSchema = z.strictObject({
  v: z.literal(1),
  workspaceId: safeIdSchema,
  binderId: safeIdSchema,
  sha256: digest,
  digest,
  approvalRequestId: safeIdSchema,
  requesterId: z.string().min(1),
  approverIds: z.array(z.string().min(1)).min(2),
  intentHash: digest,
  consumptionId: safeIdSchema,
  issuedTs: z.number().int()
});
type Receipt = z.infer<typeof receiptSchema>;
const receiptFile = (workspace: string, sha256: string) =>
  join(workspace, ".amc", "audit", "shares", digest.parse(sha256) + ".json");

function reviewers(workspace: string, receipt: Omit<Receipt, "approverIds">) {
  const selection = { workspace, agentId: "default", approvalRequestId: receipt.approvalRequestId };
  const request = loadApprovalRequestRecord({ ...selection, requireValidSignature: true });
  const consumption = loadApprovalConsumed(selection);
  if (
    !inspectApprovalChainIntegrity(selection).valid ||
    receipt.workspaceId !== workspaceIdFromDirectory(workspace) ||
    request.agentId !== "default" ||
    request.toolName !== FULL_REPORT_EXPORT ||
    request.actionClass !== "SECURITY" ||
    request.boundHashes.intentHash !== receipt.intentHash ||
    request.intentId !== "audit-export-" + receipt.consumptionId ||
    request.initiator !== receipt.requesterId ||
    !consumption ||
    consumption.executionId !== receipt.consumptionId ||
    consumption.consumedTs > request.expiresTs ||
    consumption.consumedTs < request.createdTs ||
    consumption.consumedTs > receipt.issuedTs ||
    ["CANCELLED", "DENIED", "EXPIRED"].includes(request.status)
  )
    throw new ShareRefusal("SHARE_DENIED");
  const before = { ...request, status: "PENDING" as const };
  const decisions = listApprovalDecisions(selection);
  if (evaluateApprovalQuorum({ request: before, decisions, now: consumption.consumedTs }).status !== "QUORUM_MET")
    throw new ShareRefusal("SHARE_DENIED");
  const votes = disclosureApprovals(before, decisions);
  if (
    votes.some(
      (v) =>
        v.requestDigestSha256 !== approvalRequestBindingDigest(before) ||
        v.decisionTs < request.createdTs ||
        v.decisionTs > consumption.consumedTs
    )
  )
    throw new ShareRefusal("SHARE_DENIED");
  return votes.map((v) => v.userId).sort();
}

export async function recordShare(
  workspace: string,
  result: AuditBinderCreateResult,
  review: ReviewBinding,
  approvalRequestId: string,
  intentHash: string,
  consumptionId: string,
  assertCurrent: () => void
): Promise<void> {
  const path = receiptFile(workspace, result.sha256),
    sig = path + ".sig";
  const destinations = captureOrgFiles([path, sig], workspace);
  if (destinations.members.some((m) => m.bytes !== null)) throw new ShareRefusal("SHARE_USED");
  const fields = {
    v: 1 as const,
    workspaceId: workspaceIdFromDirectory(workspace),
    binderId: result.binder.binderId,
    sha256: result.sha256,
    digest: review.digest,
    requesterId: review.requesterId,
    approvalRequestId,
    intentHash,
    consumptionId,
    issuedTs: Date.now()
  };
  const receipt = receiptSchema.parse({ ...fields, approverIds: reviewers(workspace, fields) });
  const bytes = Buffer.from(canonicalize(receipt));
  const guard = () => {
    assertCurrent();
    if (canonicalize(reviewers(workspace, fields)) !== canonicalize(receipt.approverIds)) throw new CaseChanged();
  };
  const prepared = await prepareFileSignatureWithAuditor(workspace, path, bytes, "BUNDLE", guard);
  assertOrgPairsCurrent(destinations);
  publishAuditFiles(
    workspace,
    [
      { path, bytes, mode: 0o600 },
      { path: sig, bytes: Buffer.from(prepared.signatureBytes), mode: 0o600 }
    ],
    destinations,
    () => {
      guard();
      prepared.assertCurrent();
    }
  );
}

export function hasShare(workspace: string, binderId: string, sha256: string): boolean {
  try {
    const pair = readAuditBundlePair(workspace, receiptFile(workspace, sha256));
    if (!pair.verification.valid || !pair.bytes) return false;
    const receipt = receiptSchema.parse(parseCanonicalJson(pair.bytes));
    return (
      receipt.sha256 === sha256 &&
      receipt.binderId === binderId &&
      canonicalize(reviewers(workspace, receipt)) === canonicalize(receipt.approverIds)
    );
  } catch {
    return false;
  }
}

export function caseDownload(
  workspace: string,
  id: string,
  local: boolean
): { status: 200; bytes: Buffer; sha256: string } | { status: 403 | 404 | 409; error: string; code: string } {
  let selected: Buffer | undefined;
  const matches = binderInventory(workspace, (binder, bytes) => {
    if (binder.binderId === id && !selected) selected = bytes;
  }).exports.filter((row) => row.binderId === id);
  if (!selected || !matches.length) return { status: 404, code: "BINDER_MISSING", error: "AMC cannot find this file." };
  if (matches.length !== 1)
    return {
      status: 409,
      code: "BINDER_DUPLICATE",
      error: "More than one file has this number. Check the copies on this computer."
    };
  const sha256 = sha256Hex(selected);
  if (!local && !hasShare(workspace, id, sha256))
    return { status: 403, code: "SHARE_REQUIRED", error: "Two other people must approve this exact file first." };
  return { status: 200, bytes: selected, sha256 };
}
