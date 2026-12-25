import { z } from "zod";
import { USER_ROLES } from "../auth/roles.js";
import { signatureEnvelopeSchema } from "../crypto/signing/signatureEnvelope.js";
import { esignAttachmentSchema, esignRequirementSchema } from "../esign/esignSchemas.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

// Leaf module: contracts (a4Gate) import these schemas without loading the chain store and its signing imports.

export const NATIVE_UPDATE_APPROVAL_SCHEMA = "amc.native-update-approval/v2";
export const NATIVE_UPDATE_APPROVAL_INTENT = "lifecycle-transition:version-";
export const NATIVE_UPDATE_APPROVAL_TOOL = "amc.governor.lifecycle-transition";

const riskTierSchema = z.enum(["low", "medium", "high", "critical"]);
const modeSchema = z.enum(["SIMULATE", "EXECUTE"]);
const actionClassSchema = z.enum([
  "READ_ONLY",
  "WRITE_LOW",
  "WRITE_HIGH",
  "DEPLOY",
  "SECURITY",
  "FINANCIAL",
  "NETWORK_EXTERNAL",
  "DATA_EXPORT",
  "IDENTITY"
]);
const roleSchema = z.enum(USER_ROLES);

const approvalRequestStatusSchema = z.enum(["PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"]);
const approvalDecisionKindSchema = z.enum(["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"]);

export const signatureSchema = z.object({
  digestSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number().int(),
  signer: z.literal("auditor"),
  envelope: signatureEnvelopeSchema.optional()
});

export const approvalRequestSchema = z.object({
  v: z.literal(1),
  approvalRequestId: z.string().min(1),
  agentId: z.string().min(1),
  intentId: z.string().min(1),
  toolName: z.string().min(1),
  /** For the question how an action ended: the tool of that action. */
  settles: z.string().min(1).optional(),
  actionClass: actionClassSchema,
  workOrderId: z.string().min(1).nullable().optional(),
  requestedMode: modeSchema,
  effectiveMode: modeSchema,
  riskTier: riskTierSchema,
  createdTs: z.number().int(),
  expiresTs: z.number().int(),
  status: approvalRequestStatusSchema,
  requiredApprovals: z.number().int().min(0),
  requireDistinctUsers: z.boolean(),
  rolesAllowed: z.array(roleSchema),
  requiredAssurancePacks: z.record(z.string().min(1), z.object({
    minScore: z.number().min(0).max(100),
    maxSucceeded: z.number().int().min(0)
  })).optional(),
  boundHashes: z.object({
    intentHash: z.string().length(64),
    workOrderHash: z.string().length(64).nullable().optional(),
    policyHash: z.string().length(64),
    toolsHash: z.string().length(64),
    budgetsHash: z.string().length(64),
    leaseConstraintsHash: z.string().length(64)
  }),
  // The authorization intent an approver reviewed (P1-02): protected facts and digests, never raw arguments.
  // Its hash is `boundHashes.intentHash`, so a recheck can name which fact changed.
  authorizationIntent: z.record(z.string(), z.unknown()).optional(),
  files: z.array(z.strictObject({ op: z.enum(["create", "change", "delete"]), path: z.string().min(1),
    beforeSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() })).min(1).max(200).optional(),
  planReview: z.enum(["catalog", "project"]).optional(),
  // Who raised the request (P1-78): a principal key as A4 keys one (`<plane>:<userId>`) or a user id, supplied by the
  // server-side caller from its authenticated principal. The engine refuses that principal's approval and the quorum never
  // counts it. Absent on records written before P1-78 and by callers that name no initiator.
  initiator: z.string().min(1).optional(),
  // HP-40: absent unless a signed esign policy or the organisation floor asked for a signature when the request was made.
  esignRequirement: esignRequirementSchema.optional()
});

export const approvalDecisionSchema = z.object({
  v: z.literal(1),
  approvalDecisionId: z.string().min(1),
  approvalRequestId: z.string().min(1),
  agentId: z.string().min(1),
  userId: z.string().min(1),
  username: z.string().min(1),
  roles: z.array(roleSchema),
  decision: approvalDecisionKindSchema,
  reason: z.string().min(1),
  // Optional for legacy compatibility. Bound decisions cannot move to changed requests.
  requestDigestSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // H-1: whether the recorder verified the reviewer (a session) or took the fields as given. Absent on legacy rows, which
  // count as self-asserted: only an authenticated approval attests to an identity or role (countedApprovalDecisions).
  // "terminal": y or n typed at the interactive terminal that runs the chat; the OS account is named, nobody signed in.
  authentication: z.enum(["authenticated", "self-asserted", "terminal"]).optional(),
  esign: esignAttachmentSchema.optional(), // HP-40: an electronic signature with its ledger row; absent when none was made
  // Nobody signed in for this yes: the same step had a yes for the whole chat, given at `since`. Only standing/match.ts
  // counts such a row, and only while that yes holds; every other reader sees a self-asserted answer.
  standing: z.strictObject({ record: z.string().min(1), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), since: z.number().int() }).optional(),
  // Nobody signed in for this yes: a person chose it in this editor. Only editorYes.ts counts such a row, and only while the
  // permission that it names holds; every other reader sees a self-asserted answer.
  editor: z.strictObject({ name: z.enum(["zed", "jetbrains"]), permission: z.string().min(1) }).optional(),
  decisionTs: z.number().int()
});

export const approvalConsumedSchema = z.object({
  v: z.literal(1),
  approvalRequestId: z.string().min(1),
  agentId: z.string().min(1),
  consumedTs: z.number().int(),
  executionId: z.string().min(1).nullable().optional(),
  reason: z.string().min(1)
});

// The signed request records the route without copying a project name or deployment profile into the inbox.
// An older request without a route is ambiguous, so only its original project can authorize a vote.
export const CONTROL_PLAN_REVIEW_TOOL = "catalog.plan.activate";
export const PROJECT_PLAN_REVIEW_REQUIRED = "Review the plan and storage in Agent projects. For an older standalone catalog request, ask for a new review.";
export function planReviewRoute(input: { toolName: string; intentPayload: Record<string, unknown> }) {
  return input.toolName === CONTROL_PLAN_REVIEW_TOOL
    ? { planReview: input.intentPayload.storageRegistrySha256 === undefined ? "catalog" as const : "project" as const }
    : {};
}

export function needsPlanReview(request: Pick<ApprovalRequestRecord, "toolName" | "planReview">) {
  return request.toolName === CONTROL_PLAN_REVIEW_TOOL && request.planReview !== "catalog";
}

export type ApprovalRequestRecord = z.infer<typeof approvalRequestSchema>;
export type ApprovalDecisionRecord = z.infer<typeof approvalDecisionSchema>;
export type ApprovalConsumedRecord = z.infer<typeof approvalConsumedSchema>;
export type ApprovalRequestStatus = z.infer<typeof approvalRequestStatusSchema>;
export type ApprovalDecisionKind = z.infer<typeof approvalDecisionKindSchema>;

/** Legacy decisions omit the review digest. A recorded digest must always match the reviewed request. */
export function decisionDigestMatchesIfPresent(decision: ApprovalDecisionRecord, request: ApprovalRequestRecord | null): boolean {
  return decision.requestDigestSha256 === undefined ||
    (request !== null && decision.requestDigestSha256 === approvalRequestBindingDigest(request));
}

/** Retain the original helper name for callers that import the schema module. */
export { decisionDigestMatchesIfPresent as decisionMatchesRequest };

/**
 * Status evolves; every other request field is part of the reviewed authority, except `initiator` (P1-78): it is kept out
 * so every record digests the same under every AMC version, including verifiers that predate it (a4Verify recomputes this
 * offline). The request file's signature still covers it.
 */
export function approvalRequestBindingDigest(request: ApprovalRequestRecord): string {
  return sha256Hex(canonicalize({ ...request, status: "PENDING", initiator: undefined }));
}
