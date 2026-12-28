import { currentToolVotes, requesterExcluded, studioRule } from "./approvalEligibility.js";
import { FULL_REPORT_EXPORT } from "../audit/disclosureTools.js";
import { NATIVE_UPDATE_APPROVAL_SCHEMA, planReviewRoute, needsPlanReview, PROJECT_PLAN_REVIEW_REQUIRED } from "./approvalSchemas.js";
import { approvalAssuranceError } from "./approvalAssurance.js";
import { readContained, readContainedOrNull } from "../utils/containedFs.js";
import { denialWordsRefusal, REASON_LOOKS_SECRET } from "./seam/denialWords.js";
import { agentApprovalRule } from "../governor/agentRules.js";
import { managedApprovalRule } from "../managed/managedFloorMerge.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { captureApprovalBoundInputs, captureApprovalRequestPublication, ApprovalRequestContinuationError } from "./approvalRequestPublication.js";
import { MAX_PUBLICATION_SNAPSHOT_BYTES, captureOrgFiles, captureOrgPairs, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import type { ActionClass, ExecutionMode } from "../types.js";
import { verifyActionPolicySignature } from "../governor/actionPolicyEngine.js";
import { verifyToolsConfigSignature } from "../toolhub/toolhubValidators.js";
import { verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { loadWorkOrder, workOrderDigest } from "../workorders/workorderEngine.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import {
  a4FloorFor, evaluateApprovalRequestPolicy, intersectApprovalRules,
  createFirstApprovalPolicySync, requireFirstApprovalPolicy, approvalPolicyPath, firstPolicyBytes, captureApprovalPolicyPublication,
  loadApprovalPolicy, loadVerifiedApprovalPolicy, verifyApprovalPolicySignature
} from "./approvalPolicyEngine.js";
import { approvalRuleForCall } from "../rules/callRule.js";
import {
  approvalRequestSchema, approvalRequestBindingDigest,
  cancelApprovalRequest,
  createApprovalRequestRecord,
  inspectApprovalChainIntegrity,
  listApprovalRequests, listApprovalDecisions,
  loadApprovalConsumed,
  loadApprovalRequestRecord,
  markApprovalConsumed,
  recordApprovalDecision,
  updateApprovalRequestStatus,
  type ApprovalDecisionKind, type ApprovalDecisionRecord, type ApprovalRequestRecord
} from "./approvalChainStore.js";
import { reviewedExport } from "../audit/externalShare.js";
import { evaluateApprovalQuorum, terminalApproverAllowed } from "./approvalQuorum.js";
import { countedVotes, standsOnYes } from "./standing/match.js";
import { answeredInEditor } from "./editorYes.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { AUTHZ_INTENT_SCHEMA } from "../actions/authorizationRecord.js";
import { captureApprovalConsumptionEntry, type ApprovalConsumptionOptions } from "./approvalConsumptionPublication.js";
import { parseUserRoles, type UserRole } from "../auth/roles.js";
import { inCheckPass } from "../utils/checkPass.js";
import { assertLiveSubjectErasureAuthority, refuseReservedApprovalTool, subjectErasureApprovalIntent,
  SUBJECT_ERASURE_APPROVAL_TOOL, type SubjectErasureApprovalAuthority } from "../vault/dsarApprovalAuthority.js";
export { SUBJECT_ERASURE_APPROVAL_TOOL } from "../vault/dsarApprovalAuthority.js";

export interface ApprovalRequestInput {
  workspace: string;
  agentId: string;
  intentId: string;
  toolName: string;
  actionClass: ActionClass;
  classFloor?: ActionClass;
  /** A chat of AMC asks about a command in the fence, or `settles` names the tool whose end is stated (rules/callRule.ts). */
  ownYes?: boolean;
  settles?: string;
  workOrderId?: string;
  requestedMode: ExecutionMode;
  effectiveMode: ExecutionMode;
  riskTier: "low" | "medium" | "high" | "critical";
  intentPayload: Record<string, unknown>;
  files?: ApprovalRequestRecord["files"];
  leaseConstraints?: Record<string, unknown>;
  /**
   * May only raise the signed class rule (A4 effect gates, design §6.1): approvals by max, distinct users by OR, roles
   * by intersection, and the TTL by max up to the signed policy's `a4.maxTtlMinutes` (never past the rule without it).
   */
  quorumFloor?: { requiredApprovals?: number; requireDistinctUsers?: boolean; rolesAllowed?: UserRole[]; ttlMinutes?: number };
  /**
   * Who raises the request (P1-78), from the caller's authenticated principal, never from a request body: a principal key
   * as A4 keys one (`<plane>:<userId>`) or a user id. That principal can never approve it. Optional: absent, the request
   * records none and nothing changes.
   */
  initiator?: string;
}

export { cliInitiator } from "./approvalEligibility.js";

function fileDigestOrFallback(workspace: string, rel: string, fallback = ""): string {
  return sha256Hex(readContainedOrNull(workspace, rel, MAX_PUBLICATION_SNAPSHOT_BYTES) ?? fallback);
}

function requestBoundHashes(input: ApprovalRequestInput): {
  intentHash: string;
  workOrderHash: string | null;
  policyHash: string;
  toolsHash: string;
  budgetsHash: string;
  leaseConstraintsHash: string;
} {
  let workOrderHash: string | null = null;
  if (input.workOrderId) {
    try {
      const workOrder = loadWorkOrder({
        workspace: input.workspace,
        agentId: input.agentId,
        workOrderId: input.workOrderId,
        requireValidSignature: true
      });
      workOrderHash = workOrderDigest(workOrder);
    } catch {
      workOrderHash = null;
    }
  }
  return {
    intentHash: sha256Hex(canonicalize(input.intentPayload)),
    workOrderHash,
    policyHash: fileDigestOrFallback(input.workspace, ".amc/action-policy.yaml", "missing-action-policy"),
    toolsHash: fileDigestOrFallback(input.workspace, ".amc/tools.yaml", "missing-tools"),
    budgetsHash: fileDigestOrFallback(input.workspace, ".amc/budgets.yaml", "missing-budgets"),
    leaseConstraintsHash: sha256Hex(canonicalize(input.leaseConstraints ?? {}))
  };
}

function requestStatusForRecord(workspace: string, request: ApprovalRequestRecord): {
  status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CANCELLED" | "CONSUMED";
  required: number;
  received: number;
} {
  const consumed = loadApprovalConsumed({
    workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId
  });
  if (consumed) {
    return {
      status: "CONSUMED",
      required: request.requiredApprovals,
      received: request.requiredApprovals
    };
  }
  const policy = loadApprovalPolicy(workspace);
  const decisions = listApprovalDecisions({
    workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId, includeUncounted: true
  });
  const quorum = evaluateApprovalQuorum({
    request,
    decisions: currentToolVotes(workspace, request, countedVotes(workspace, request, decisions)),
    policy
  });
  return { status: quorum.status, required: quorum.required, received: quorum.received };
}

export function approvalSettingsError(workspace: string, hashes: Pick<ApprovalRequestRecord["boundHashes"],
  "policyHash" | "toolsHash" | "budgetsHash">, request?: ApprovalRequestRecord): string | null {
  const approvalPolicySig = verifyApprovalPolicySignature(workspace);
  if (!approvalPolicySig.valid) {
    return `approval policy signature invalid: ${approvalPolicySig.reason ?? "unknown"}`;
  }
  const actionSig = verifyActionPolicySignature(workspace);
  if (!actionSig.valid) {
    return `action policy signature invalid: ${actionSig.reason ?? "unknown"}`;
  }
  const toolsSig = verifyToolsConfigSignature(workspace);
  if (!toolsSig.valid) {
    return `tools signature invalid: ${toolsSig.reason ?? "unknown"}`;
  }
  const budgetsSig = verifyBudgetsConfigSignature(workspace);
  if (!budgetsSig.valid) {
    return `budgets signature invalid: ${budgetsSig.reason ?? "unknown"}`;
  }
  if (request?.toolName === FULL_REPORT_EXPORT && request.status !== "CONSUMED" && request.status !== "CANCELLED") {
    try { reviewedExport(workspace, request); }
    catch { return "The report scope or destination cannot be verified. Open a new request."; }
  }
  const hashActionPolicy = sha256Hex(readContained(workspace, ".amc/action-policy.yaml", MAX_PUBLICATION_SNAPSHOT_BYTES));
  const hashTools = sha256Hex(readContained(workspace, ".amc/tools.yaml", MAX_PUBLICATION_SNAPSHOT_BYTES));
  const hashBudgets = sha256Hex(readContained(workspace, ".amc/budgets.yaml", MAX_PUBLICATION_SNAPSHOT_BYTES));
  if (hashes.policyHash !== hashActionPolicy) {
    return "approval policy hash mismatch";
  }
  if (hashes.toolsHash !== hashTools) {
    return "approval tools hash mismatch";
  }
  if (hashes.budgetsHash !== hashBudgets) {
    return "approval budgets hash mismatch";
  }
  return null;
}

function approvalRequestContextError(workspace: string, request: ApprovalRequestRecord): string | null {
  return approvalSettingsError(workspace, request.boundHashes, request);
}

type ApprovalCreation = {
  approval: {
    approvalId: string;
    approvalRequestId: string;
    status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CANCELLED" | "CONSUMED";
    requiredApprovals: number;
    receivedApprovals: number;
  };
  request: ApprovalRequestRecord;
  filePath: string;
  sigPath: string;
};

export function createApprovalForIntent(input: ApprovalRequestInput): ApprovalCreation {
  refuseReservedApprovalTool(input.toolName);
  return createApproval(input);
}
export function createSubjectErasureApproval(authority: SubjectErasureApprovalAuthority, agentId: string): ApprovalCreation {
  assertLiveSubjectErasureAuthority(authority);
  const { workspace, requestId, reviewSha256, requesterUserId } = authority;
  return createApproval({ workspace, agentId, initiator: requesterUserId, intentId: `dsar:${requestId}`,
    toolName: SUBJECT_ERASURE_APPROVAL_TOOL, actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
    intentPayload: subjectErasureApprovalIntent(requestId, reviewSha256, requesterUserId, authority.omissionDigest),
    quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true } }, authority);
}

function createApproval(input: ApprovalRequestInput, authority?: SubjectErasureApprovalAuthority): ApprovalCreation {
  let policySig = verifyApprovalPolicySignature(input.workspace);
  if (!policySig.valid) {
    // Missing signatures and incomplete history are holds. Only a workspace
    // with neither a policy nor a previous signing record can start here.

    const noPolicyAtAll = !policySig.signatureExists && policySig.reason === "approval policy missing";
    if (noPolicyAtAll) {
      createFirstApprovalPolicySync(input.workspace);
      policySig = verifyApprovalPolicySignature(input.workspace);
    }
  }
  const rule = approvalCreationRule(input, policySig);
  const created = createApprovalRequestRecord(approvalCreationInput(input, rule, () => requestBoundHashes(input)), authority);
  return approvalCreationResult(created);
}

function approvalCreationRule(input: ApprovalRequestInput, policySig: ReturnType<typeof verifyApprovalPolicySignature>) {
  if (!policySig.valid) {
    throw new Error(
      `approval policy signature invalid: ${policySig.reason ?? "unknown"}. ` +
        `AMC takes no yes under rules it cannot verify. Put .amc/approval-policy.yaml and its .sig file back as they were, for example from a backup. Then check them with: amc policy approval verify`
    );
  }
  const policy = input.classFloor ? loadVerifiedApprovalPolicy(input.workspace).policy : loadApprovalPolicy(input.workspace);
  if (!policy) throw new Error("Approval policy unavailable");
  const evaluation = evaluateApprovalRequestPolicy({
    actionClass: input.actionClass,
    policy,
    policySignatureValid: policySig.valid,
    policySignatureReason: policySig.reason,
  });
  if (!evaluation.allowed || !evaluation.rule) {
    throw new Error(evaluation.reasons[0] ?? `approval policy missing action class rule: ${input.actionClass}`);
  }
  const floor = input.quorumFloor;
  const ttlCap = a4FloorFor(policy).maxTtlMinutes ?? evaluation.rule.ttlMinutes;
  const signed = input.ownYes || input.settles ? approvalRuleForCall(policy, input) : evaluation.rule;
  const rule = floor === undefined ? signed : {
    ...signed,
    requiredApprovals: Math.max(signed.requiredApprovals, floor.requiredApprovals ?? 0),
    requireDistinctUsers: signed.requireDistinctUsers || floor.requireDistinctUsers === true,
    rolesAllowed: floor.rolesAllowed ? evaluation.rule.rolesAllowed.filter((role) => floor.rolesAllowed!.includes(role)) : evaluation.rule.rolesAllowed,
    ttlMinutes: Math.max(signed.ttlMinutes, Math.min(floor.ttlMinutes ?? 0, ttlCap))
  };
  if (floor?.rolesAllowed && rule.requiredApprovals > 0 && rule.rolesAllowed.length === 0) throw new Error("quorumFloor.rolesAllowed leaves no role that may approve");
  const managed = loadManagedState(), actual = agentApprovalRule(input, managedApprovalRule(managed, rule, input.toolName, input.actionClass));
  if (!input.classFloor) return actual;
  const other = policy.approvalPolicy.actionClasses[input.classFloor];
  if (!other) throw new Error("Required approval class missing");
  return intersectApprovalRules(actual, managedApprovalRule(managed, other, input.toolName, input.classFloor));
}

function approvalCreationInput(input: ApprovalRequestInput, rule: ReturnType<typeof approvalCreationRule>, hashes: () => ReturnType<typeof requestBoundHashes>) {
  return {
    workspace: input.workspace,
    agentId: input.agentId,
    intentId: input.intentId,
    toolName: input.toolName,
    settles: input.settles,
    actionClass: input.actionClass,
    workOrderId: input.workOrderId ?? null,
    requestedMode: input.requestedMode,
    effectiveMode: input.effectiveMode,
    riskTier: input.riskTier,
    requiredApprovals: rule.requiredApprovals,
    requireDistinctUsers: rule.requireDistinctUsers,
    rolesAllowed: parseUserRoles(rule.rolesAllowed),
    ttlMinutes: rule.ttlMinutes,
    requiredAssurancePacks: rule.requireAssurancePacks,
    boundHashes: hashes(),
    ...(input.files ? { files: input.files } : {}),
    ...planReviewRoute(input),
    // Kept with the signed request so an approver sees the protected facts and a recheck can name what changed.
    ...((input.intentPayload.schema === AUTHZ_INTENT_SCHEMA || input.intentPayload.schema === NATIVE_UPDATE_APPROVAL_SCHEMA ||
      input.toolName === SUBJECT_ERASURE_APPROVAL_TOOL) ? { authorizationIntent: input.intentPayload } : {}),
    ...(input.initiator === undefined ? {} : { initiator: input.initiator })
  };
}

function approvalCreationResult(created: ReturnType<typeof createApprovalRequestRecord>): ReturnType<typeof createApprovalForIntent> {
  return {
    approval: {
      approvalId: created.request.approvalRequestId,
      approvalRequestId: created.request.approvalRequestId,
      status: "PENDING",
      requiredApprovals: created.request.requiredApprovals,
      receivedApprovals: 0
    },
    request: created.request,
    filePath: created.path,
    sigPath: created.sigPath
  };
}

/** Internal maintained async creation. Hashes, policy ownership and publication handles are never supplied as authority. */
export async function createApprovalForIntentAsync(input: ApprovalRequestInput, options: { beforePublish?: () => void; beforePolicyCapture?: () => void } = {}) {
  const selected = structuredClone(input), shape = canonicalize(selected), workspace = selected.workspace;
  refuseReservedApprovalTool(selected.toolName);
  const caller = options.beforePublish, raw = captureApprovalBoundInputs(workspace, selected.agentId, selected.workOrderId);
  options.beforePolicyCapture?.();
  let expected = captureOrgPairs([approvalPolicyPath(workspace)]), failure = null as { cause: unknown } | null;
  options.beforePolicyCapture?.();
  let artifactCurrent: (() => void) | null = null;
  let policyCurrent: (() => void) | null = null, requestCurrent: (() => void) | null = null;
  const intrinsic = inCheckPass(() => {
    if (canonicalize(input) !== shape) throw new Error("original approval request input changed");
    artifactCurrent?.(); raw.assertCurrent(); assertOrgPairsCurrent(expected);
  });
  const baseCurrent = inCheckPass(() => {
    if (failure !== null) throw failure.cause;
    try { intrinsic(); caller?.(); intrinsic(); }
    catch (cause) { failure = { cause }; throw cause; }
  });
  baseCurrent();
  let hashes: ReturnType<typeof requestBoundHashes> | null = null, hashCaptureStarted = false;
  let publication: ReturnType<typeof captureApprovalRequestPublication> | null = null;
  const captureHashes = () => {
    if (hashCaptureStarted) throw new Error("approval bound-hash recipe already entered");
    hashCaptureStarted = true; baseCurrent();
    const actual = requestBoundHashes(selected);
    raw.assertBoundHashes(actual); baseCurrent(); return actual;
  };
  const capturePublication = () => {
    publication = captureApprovalRequestPublication(workspace, baseCurrent);
    artifactCurrent = publication.assertPublicCurrent; baseCurrent();
  };
  const fullCurrent = inCheckPass(() => {
    if (failure !== null) throw failure.cause;
    try { baseCurrent(); policyCurrent?.(); requestCurrent?.(); baseCurrent(); }
    catch (cause) { if (failure === null) failure = { cause }; throw failure.cause; }
  });
  try {
    let policySig = verifyApprovalPolicySignature(workspace);
    baseCurrent();
    if (!policySig.valid && !policySig.signatureExists && policySig.reason === "approval policy missing") {
      requireFirstApprovalPolicy(workspace);
      // Missing bootstrap moves this actual two-read/fallback/throw recipe before its first await, never after it.
      hashes = captureHashes(); capturePublication();
      const bootstrap = captureApprovalPolicyPublication(workspace, firstPolicyBytes(),
        { previous: expected, beforePublish: baseCurrent });
      const prepared = await bootstrap.prepare(); baseCurrent(); requireFirstApprovalPolicy(workspace);
      prepared.publish(path => {
        const own = captureOrgFiles([path]).members[0]!;
        expected = { members: expected.members.map(row => row.path === path ? own : row) };
      });
      baseCurrent();
      const logged = await prepared.appendSigned(); baseCurrent();
      policyCurrent = () => { prepared.assertCurrent(); logged.assertCurrent(); };
      policySig = verifyApprovalPolicySignature(workspace);
    }
    fullCurrent();
    const rule = approvalCreationRule(selected, policySig);
    if (hashes === null) hashes = captureHashes();
    if (publication === null) capturePublication();
    raw.assertBoundHashes(hashes); fullCurrent();
    const created = await publication!.publish(approvalCreationInput(selected, rule, () => hashes!));
    requestCurrent = created.assertCurrent; fullCurrent();
    const result = approvalCreationResult(created);
    fullCurrent(); return Object.freeze({ result, assertCurrent: fullCurrent });
  } catch (cause) {
    // The first observed intrinsic/caller refusal survives nested publisher/dispatcher partial wrappers.
    if (failure !== null && failure.cause !== cause) throw new ApprovalRequestContinuationError(failure.cause, cause);
    throw cause;
  }
}

const SELF_ASSERTED_EXECUTE_REFUSAL =
  "An EXECUTE approval needs an authenticated reviewer; --username/--roles alone are self-asserted and are refused. " +
  "Log in with `amc approvals login --username <reviewer> --token-file <private-file>`, inspect with `amc approvals show`, " +
  "then approve with --session-token-file <private-file> --expect-request-digest <sha256>. No decision was recorded.";

const TERMINAL_APPROVER_REFUSAL =
  "This request cannot be approved from the terminal alone: its approval rule asks for more than one approval, for " +
  "different people, or for a signed-in reviewer role. Each reviewer signs in with `amc approvals login` and approves " +
  "with --session-token-file. No decision was recorded.";

export function decideApprovalForIntent(params: {
  workspace: string;
  agentId?: string;
  approvalId: string;
  decision: "APPROVED" | "DENIED";
  mode: "EXECUTE" | "SIMULATE";
  reason: string;
  ttlMs?: number;
  decisionReceiptId?: string | null;
  username?: string;
  userId?: string;
  userRoles?: UserRole[];
  expectedRequestDigestSha256?: string;
  reviewedProjectPlan?: true; // The project handler verified this exact activation request.
  /**
   * Required (H-1). `authenticated` only where the caller verified the reviewer itself: a tracked session token
   * (`readNativeApprovalActor`), Studio's signed-in session. Anything else is `self-asserted`: such a reviewer may deny
   * or approve SIMULATE, never approve EXECUTE, and the kind is recorded on the signed row so no consumer counts a
   * self-asserted approval as an identity or role attestation (countedApprovalDecisions).
   * `terminal`: the caller read a typed y or n from the interactive terminal it runs in (native chat). Checked here again
   * (a terminal on stdin, no agent marker, not agent mode), and an approval is taken only for a request whose own rule
   * lets one local person decide (terminalApproverAllowed). No CLI flag selects it.
   */
  reviewerAuthentication: "authenticated" | "self-asserted" | "terminal";
  esign?: Parameters<typeof recordApprovalDecision>[0]["esign"]; // HP-40: made by `amc approvals approve|deny --sign`
  standing?: ApprovalDecisionRecord["standing"]; // The yes for the whole chat that this answer stands on (standing/grant.ts).
  editor?: ApprovalDecisionRecord["editor"]; // The editor that sent the answer, and its signed permission (editorYes.ts).
}): {
  approval: {
    approvalId: string;
    approvalRequestId: string;
    status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CANCELLED" | "CONSUMED";
    requiredApprovals: number;
    receivedApprovals: number;
    quorum: {
      required: number;
      received: number;
      status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CONSUMED" | "CANCELLED";
    };
    lastDecisionId: string;
    decisionReceiptId: string | null;
  };
} {
  if (params.expectedRequestDigestSha256 !== undefined && (!params.userId || !params.username || !params.userRoles?.length)) {
    throw new Error("a bound native decision requires explicit authenticated reviewer fields");
  }
  if (params.reviewerAuthentication !== "authenticated" && params.reviewerAuthentication !== "terminal" && params.decision === "APPROVED" && params.mode === "EXECUTE" && params.standing === undefined && params.editor === undefined) {
    throw new Error(SELF_ASSERTED_EXECUTE_REFUSAL);
  }
  if (params.reviewerAuthentication === "terminal") {
    const operator = interactiveOperator({ workspace: params.workspace });
    if (!operator.ok) throw new Error(`A terminal decision needs a person at an interactive terminal, and ${operatorRefusalText(operator)}. No decision was recorded.`);
  }
  const request = loadApprovalRequestRecord({
    workspace: params.workspace, agentId: params.agentId, approvalRequestId: params.approvalId, requireValidSignature: true
  });
  if (request.intentId.startsWith("apr_") && params.decision === "APPROVED" && denialWordsRefusal(params.reason) === REASON_LOOKS_SECRET)
    throw new Error(REASON_LOOKS_SECRET);
  if (needsPlanReview(request) && (!params.reviewedProjectPlan || !params.expectedRequestDigestSha256 ||
    params.reviewerAuthentication !== "authenticated")) throw new Error(PROJECT_PLAN_REVIEW_REQUIRED);
  const row = { standing: params.standing, editor: params.editor, userId: params.userId ?? "", authentication: params.reviewerAuthentication, requestDigestSha256: params.expectedRequestDigestSha256,
    decision: params.decision === "APPROVED" && params.mode === "EXECUTE" ? "APPROVE_EXECUTE" as const : "DENY" as const };
  if (params.standing !== undefined && !standsOnYes(params.workspace, request, row)) throw new Error(SELF_ASSERTED_EXECUTE_REFUSAL);
  if (params.editor !== undefined && (!interactiveOperator({ workspace: params.workspace, stdin: { isTTY: true } }).ok || !answeredInEditor(params.workspace, request, row))) throw new Error(SELF_ASSERTED_EXECUTE_REFUSAL);
  const subjectErasure = request.toolName === SUBJECT_ERASURE_APPROVAL_TOOL;
  if (subjectErasure && (!interactiveOperator({ workspace: params.workspace }).ok ||
    params.reviewerAuthentication !== "authenticated" || params.expectedRequestDigestSha256 === undefined)) {
    throw new Error("An erasure decision requires a signed-in person at their own terminal and the reviewed request digest.");
  }
  if (subjectErasure && (!request.initiator || request.authorizationIntent?.requesterUserId !== request.initiator)) {
    throw new Error("This erasure approval has no authenticated requester. Ask the requester to file it again.");
  }
  // The signed request's own rule and the class's rule in the signed approval policy now must both allow one local person.
  if (params.reviewerAuthentication === "terminal" && params.decision === "APPROVED" && (!terminalApproverAllowed(request)
    || !terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(params.workspace), request)))) {
    throw new Error(TERMINAL_APPROVER_REFUSAL);
  }
  if (request.toolName === FULL_REPORT_EXPORT && params.decision === "APPROVED" &&
      params.expectedRequestDigestSha256 === undefined && reviewedExport(params.workspace,request).review)
    throw new Error("Open the case file and confirm the request you reviewed.");
  if (params.expectedRequestDigestSha256 !== undefined &&
    (request.approvalRequestId !== params.approvalId || (params.agentId !== undefined && request.agentId !== params.agentId)
      || !/^[a-f0-9]{64}$/.test(params.expectedRequestDigestSha256) || params.expectedRequestDigestSha256 !== approvalRequestBindingDigest(request))) {
    throw new Error("approval request changed after review");
  }
  const chain = inspectApprovalChainIntegrity({
    workspace: params.workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId
  });
  if (!chain.valid) {
    throw new Error("approval request context is untrusted: approval chain integrity failed");
  }
  const contextError = approvalRequestContextError(params.workspace, request);
  if (contextError) {
    throw new Error(`approval request context is untrusted: ${contextError}`);
  }
  const current = requestStatusForRecord(params.workspace, request);
  if (current.status !== "PENDING") {
    throw new Error(`approval request is not pending: ${current.status}`);
  }
  const reviewerUserId = params.userId ?? "owner";
  const reviewerUsername = params.username ?? "owner";
  // Initiator is never approver where distinct users are required (P1-78): by the signed request's own rule, or by the
  // class's rule in the signed approval policy now (the lookup operator resolutions use, P1-04).
  if (params.decision === "APPROVED" && requesterExcluded(params.workspace, request, { userId: reviewerUserId, username: reviewerUsername }, () => {
    const policy = loadApprovalPolicy(params.workspace);
    return { rolesAllowed: studioRule(policy, request).rolesAllowed, requireDistinctUsers: approvalRuleForCall(policy, request).requireDistinctUsers };
  })) {
    throw new Error("initiator cannot approve their own request; this action class requires a different approver (approval policy requireDistinctUsers)");
  }
  if (request.requireDistinctUsers && params.decision === "APPROVED") {
    const priorApproval = listApprovalDecisions({
      workspace: params.workspace,
      agentId: request.agentId,
      approvalRequestId: request.approvalRequestId
    }).find((decision) =>
      decision.decision !== "DENY" &&
      (decision.userId === reviewerUserId || decision.username === reviewerUsername)
    );
    if (priorApproval) {
      throw new Error("distinct approver required; same user cannot approve twice");
    }
  }
  const modeDecision: ApprovalDecisionKind =
    params.decision === "DENIED" ? "DENY" : params.mode === "EXECUTE" ? "APPROVE_EXECUTE" : "APPROVE_SIMULATE";
  const decision = recordApprovalDecision({
    workspace: params.workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId,
    userId: reviewerUserId,
    username: reviewerUsername,
    // A terminal decision claims no role a sign-in would have to show: it is the workspace's own operator, OWNER.
    roles: params.reviewerAuthentication === "terminal" ? ["OWNER"] : params.userRoles ?? ["OWNER"],
    decision: modeDecision,
    reason: subjectErasure ? (params.decision === "DENIED" ? "Erasure review denied." : "Erasure review approved.") : params.reason,
    authentication: params.reviewerAuthentication === "authenticated" || params.reviewerAuthentication === "terminal" ? params.reviewerAuthentication : "self-asserted",
    ...(params.expectedRequestDigestSha256 === undefined ? {} : { expectedRequestDigestSha256: params.expectedRequestDigestSha256 }),
    ...(params.esign === undefined ? {} : { esign: params.esign }), ...(params.standing === undefined ? {} : { standing: params.standing }), ...(params.editor === undefined ? {} : { editor: params.editor })
  }).decision;
  const quorum = requestStatusForRecord(params.workspace, request);
  const nextStatus = quorum.status;
  updateApprovalRequestStatus({
    workspace: params.workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId,
    status: nextStatus
  });
  return {
    approval: {
      approvalId: request.approvalRequestId,
      approvalRequestId: request.approvalRequestId,
      status: nextStatus,
      requiredApprovals: request.requiredApprovals,
      receivedApprovals: quorum.received,
      quorum: {
        required: quorum.required,
        received: quorum.received,
        status: quorum.status
      },
      lastDecisionId: decision.approvalDecisionId,
      decisionReceiptId: params.decisionReceiptId ?? null
    }
  };
}

export const verifyApprovalForExecution = inCheckPass(function verifyApprovalForExecution(params: {
  workspace: string;
  approvalId: string;
  expectedAgentId: string;
  /** At least one of the intent id and the intent hash is required. */
  expectedIntentId?: string;
  /** The hash of the exact intent about to run (P1-02); a grant for any other intent does not verify. */
  expectedIntentHash?: string;
  expectedToolName: string;
  expectedActionClass: ActionClass;
}): {
  ok: boolean;
  status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CANCELLED" | "CONSUMED" | null;
  approval: ApprovalRequestRecord | null;
  error?: string;
  quorum?: { required: number; received: number };
} {
  let request: ApprovalRequestRecord;
  try {
    request = loadApprovalRequestRecord({
      workspace: params.workspace,
      agentId: params.expectedAgentId,
      approvalRequestId: params.approvalId,
      requireValidSignature: true
    });
  } catch (error) {
    return {
      ok: false,
      status: null,
      approval: null,
      error: String(error)
    };
  }
  if (request.agentId !== params.expectedAgentId) {
    return { ok: false, status: null, approval: request, error: "approval agent mismatch" };
  }
  if (params.expectedIntentId === undefined && params.expectedIntentHash === undefined) {
    return { ok: false, status: null, approval: request, error: "approval intent binding missing" };
  }
  if (params.expectedIntentId !== undefined && request.intentId !== params.expectedIntentId) {
    return { ok: false, status: null, approval: request, error: "approval intent mismatch" };
  }
  if (request.toolName !== params.expectedToolName) {
    return { ok: false, status: null, approval: request, error: "approval tool mismatch" };
  }
  if (request.actionClass !== params.expectedActionClass) {
    return { ok: false, status: null, approval: request, error: "approval action class mismatch" };
  }
  if (params.expectedIntentHash !== undefined && request.boundHashes.intentHash !== params.expectedIntentHash) {
    return { ok: false, status: null, approval: request, error: "approval intent hash mismatch" };
  }
  const chain = inspectApprovalChainIntegrity({
    workspace: params.workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId
  });
  if (!chain.valid) {
    return { ok: false, status: null, approval: request, error: "approval chain integrity failed" };
  }
  const contextError = approvalRequestContextError(params.workspace, request);
  if (contextError) {
    return { ok: false, status: null, approval: request, error: contextError };
  }

  const status = requestStatusForRecord(params.workspace, request);
  if (status.status !== "QUORUM_MET") {
    return {
      ok: false,
      status: status.status,
      approval: request,
      error: status.status === "CONSUMED" ? "approval already consumed" : `approval quorum not met (${status.status})`,
      quorum: {
        required: status.required,
        received: status.received
      }
    };
  }
  const blocked = approvalAssuranceError(params.workspace, request);
  if (blocked) return { ok: false, status: status.status, approval: request, error: blocked };
  return {
    ok: true,
    status: status.status,
    approval: request,
    quorum: {
      required: status.required,
      received: status.received
    }
  };
});

export function consumeApprovedExecution(params: {
  workspace: string;
  approvalId: string;
  expectedAgentId: string;
  executionId?: string | null;
}): {
  consumed: boolean;
  replay: boolean;
  reason: string;
  consumedTs?: number;
} {
  const consumed = markApprovalConsumed({
    workspace: params.workspace,
    agentId: params.expectedAgentId,
    approvalRequestId: params.approvalId,
    executionId: params.executionId ?? null,
    reason: "approved execution completed"
  });
  return {
    consumed: !consumed.replay,
    replay: consumed.replay,
    reason: consumed.replay ? "approval already consumed" : "ok",
    consumedTs: consumed.consumed.consumedTs
  };
}

/** Genuine publisher-owned public capture precedes the audit caller and its normal private warming. */
export function captureApprovedExecutionConsumptionEntry(workspace: string) {
  const entry = captureApprovalConsumptionEntry(workspace);
  return Object.freeze({ assertPublicCurrent: entry.assertPublicCurrent,
    selectGrant(input: Parameters<typeof verifyApprovalForExecution>[0] & { executionId?: string | null }, options: ApprovalConsumptionOptions = {}) {
      const selection = Object.freeze(structuredClone(input));
      const originalExecution = Object.freeze({ ...selection, workspace: entry.workspace });
      const verifyOriginalExecution = inCheckPass(() => {
        const verified = verifyApprovalForExecution(originalExecution);
        if (!verified.ok || verified.approval === null) throw new Error("audit fulfillment approval is not executable");
      });
      return entry.selectGrant(selection, verifyOriginalExecution, options);
    } });
}

export function approvalStatusPayload(params: {
  workspace: string;
  agentId: string;
  approvalId: string;
}): {
  status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CONSUMED" | "CANCELLED";
  effectiveMode: ExecutionMode;
  nextStep: "WAIT_FOR_OWNER_DECISION" | "CALL_TOOLHUB_EXECUTE_WITH_APPROVAL" | "STOP";
  approvalId: string;
  approvalRequestId: string;
  intentId: string;
  quorum: { required: number; received: number; status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CONSUMED" | "CANCELLED" };
} {
  const request = loadApprovalRequestRecord({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalId,
    requireValidSignature: true
  });
  const state = requestStatusForRecord(params.workspace, request);
  const nextStep =
    state.status === "QUORUM_MET" && !approvalAssuranceError(params.workspace, request)
      ? "CALL_TOOLHUB_EXECUTE_WITH_APPROVAL"
      : state.status === "PENDING"
        ? "WAIT_FOR_OWNER_DECISION"
        : "STOP";
  return {
    status: state.status,
    effectiveMode: request.effectiveMode,
    nextStep,
    approvalId: request.approvalRequestId,
    approvalRequestId: request.approvalRequestId,
    intentId: request.intentId,
    quorum: {
      required: state.required,
      received: state.received,
      status: state.status
    }
  };
}

export function cancelApprovalRequestForIntent(params: {
  workspace: string;
  agentId: string;
  approvalId: string;
}): ApprovalRequestRecord {
  return cancelApprovalRequest({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalId
  });
}

export function summarizeApprovalHygiene(params: {
  workspace: string;
  agentId: string;
  windowStartTs: number;
  windowEndTs: number;
}): {
  requested: number;
  approved: number;
  denied: number;
  expired: number;
  consumed: number;
  replayAttempts: number;
} {
  const rows = listApprovalRequests({
    workspace: params.workspace,
    agentId: params.agentId
  }).filter((row) => row.createdTs >= params.windowStartTs && row.createdTs <= params.windowEndTs);
  let requested = 0;
  let approved = 0;
  let denied = 0;
  let expired = 0;
  let consumed = 0;
  for (const row of rows) {
    requested += 1;
    const status = requestStatusForRecord(params.workspace, row).status;
    if (status === "QUORUM_MET") {
      approved += 1;
    } else if (status === "DENIED") {
      denied += 1;
    } else if (status === "EXPIRED") {
      expired += 1;
    } else if (status === "CONSUMED") {
      consumed += 1;
      approved += 1;
    }
  }
  return {
    requested,
    approved,
    denied,
    expired,
    consumed,
    replayAttempts: 0
  };
}
