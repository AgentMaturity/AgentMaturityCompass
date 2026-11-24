import { verifyTrackedSessionToken } from "../auth/authApi.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { boundReviewOmissions, readDsarWorkflowSteps } from "./dsarWorkflowRecords.js";
import { interactiveOperator } from "./operatorContext.js";

export const SUBJECT_ERASURE_APPROVAL_TOOL = "amc.vault.dsar.erase";
const RESERVED_TOOL = "The subject erasure approval tool is reserved for the reviewed data subject request workflow.";

export function refuseReservedApprovalTool(toolName: string): void {
  if (toolName === SUBJECT_ERASURE_APPROVAL_TOOL) throw new Error(RESERVED_TOOL);
}

export function subjectErasureApprovalIntent(requestId: string, reviewSha256: string, requesterUserId: string, omissionDigest?: string) {
  return { action: SUBJECT_ERASURE_APPROVAL_TOOL, requestId, reviewSha256, requesterUserId,
    ...(omissionDigest === undefined ? {} : { omissionDigest }) };
}

export interface SubjectErasureApprovalAuthority {
  readonly workspace: string;
  readonly requestId: string;
  readonly reviewSha256: string;
  readonly requesterUserId: string;
  readonly omissionDigest?: string;
}
const issued = new WeakSet<SubjectErasureApprovalAuthority>();

function signedInRequester(workspace: string, sessionTokenFile: string): string {
  try {
    const token = readPrivateTokenFile(sessionTokenFile, "Approval session token");
    const verified = verifyTrackedSessionToken({ workspace, token });
    if (verified.ok && verified.payload && verified.authSource === "LOCAL_USER") return verified.payload.userId;
  } catch {
    throw new Error("Sign in to your workspace account with amc approvals login and pass its private session token file.");
  }
  throw new Error("Sign in to your workspace account with amc approvals login and pass its private session token file.");
}

/** A one-use scope from actual reviewed, signed DSAR records and the requester's own login. */
export function authorizeSubjectErasureApproval(workspace: string, requestId: string, sessionTokenFile: string) {
  if (process.env.AMC_NO_SIGN === "1" || !interactiveOperator({ workspace }).ok) throw new Error("A person at their own terminal must request signed approvals.");
  const records = readDsarWorkflowSteps(workspace, requestId);
  const open = records[0]?.body;
  const reverse = [...records].reverse();
  const review = reverse.find(row => row.body.action === "review")?.body;
  const search = reverse.find(row => row.body.action === "search")?.body;
  const head = records.at(-1)?.body;
  if (open?.action !== "open" || open.type !== "erasure" || review?.action !== "review" || search?.action !== "search") {
    throw new Error("Review an erasure request before asking for approval.");
  }
  if (head?.action !== "review" && head?.action !== "approval" && head?.action !== "erase-started") {
    throw new Error("This request cannot accept a new approval.");
  }
  const requesterUserId = signedInRequester(workspace, sessionTokenFile);
  const omissionDigest = boundReviewOmissions(search, review)?.omissionDigest;
  const authority = Object.freeze({ workspace, requestId, reviewSha256: review.reviewSha256, requesterUserId, omissionDigest });
  issued.add(authority);
  return { authority, records };
}

export function assertLiveSubjectErasureAuthority(authority: SubjectErasureApprovalAuthority): void {
  if (!issued.has(authority)) throw new Error(RESERVED_TOOL);
}

/** Check the actual request delivered to either writer before any artifact or directory is created. */
export function admitSubjectErasureApprovalRecord(input: { workspace: string; toolName: string; intentId: string; initiator?: string;
  actionClass: string; requestedMode: string; effectiveMode: string; requiredApprovals: number; requireDistinctUsers: boolean;
  boundHashes: { intentHash: string }; authorizationIntent?: Record<string, unknown> }, authority?: SubjectErasureApprovalAuthority): void {
  if (input.toolName !== SUBJECT_ERASURE_APPROVAL_TOOL) return;
  if (!authority || !issued.delete(authority)) throw new Error(RESERVED_TOOL);
  const intent = canonicalize(subjectErasureApprovalIntent(authority.requestId, authority.reviewSha256, authority.requesterUserId, authority.omissionDigest));
  if (input.workspace !== authority.workspace || input.intentId !== `dsar:${authority.requestId}` || input.initiator !== authority.requesterUserId
    || input.actionClass !== "WRITE_HIGH" || input.requestedMode !== "EXECUTE" || input.effectiveMode !== "EXECUTE" ||
    input.requiredApprovals < 2 || !input.requireDistinctUsers || input.boundHashes.intentHash !== sha256Hex(intent) ||
    input.authorizationIntent === undefined || canonicalize(input.authorizationIntent) !== intent) {
    throw new Error(RESERVED_TOOL);
  }
}
