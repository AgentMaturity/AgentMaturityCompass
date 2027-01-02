import { isReportDisclosure } from "../audit/disclosureTools.js";
import type { UserRole } from "../auth/roles.js";
import type { ApprovalPolicy } from "./approvalPolicySchema.js";
import { decisionDigestMatchesIfPresent, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "./approvalSchemas.js";
import { sha256Hex } from "../utils/hash.js";
import { esignCountable } from "../esign/esignQuorum.js";

export interface QuorumState {
  status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CONSUMED" | "CANCELLED";
  required: number;
  received: number;
  approverUserIds: string[];
  deniedBy: string[];
  duplicateApproverRejected: string[];
  remainingRequired: number;
}

/**
 * Whether a reviewer is the request's recorded initiator (P1-78), matched on their user id or username as the engine's
 * distinct-user check matches. An initiator keyed as A4 keys principals (`LOCAL_USER:<userId>`, `WORKSPACE_ROUTER:<userId>`)
 * names the user id an engine decision records; A4 resolves an engine decision's user id to exactly one plane
 * (resolveApprover), so this matches every decision A4 would key the same, and also a same-named user of the other plane
 * (the conservative direction). `sha256-16:<hex>` names a user only by the first 16 hex of their id's sha256 (an audit
 * evidence request keeps its requester that way). Any other initiator is a user id, or the CLI's self-reported OS user.
 */
export function isApprovalInitiator(request: Pick<ApprovalRequestRecord, "initiator">,
  reviewer: Pick<ApprovalDecisionRecord, "userId" | "username">): boolean {
  if (request.initiator === undefined) return false;
  const hashed = /^sha256-16:([a-f0-9]{16})$/.exec(request.initiator)?.[1];
  if (hashed !== undefined) return [reviewer.userId, reviewer.username].some((value) => sha256Hex(value).slice(0, 16) === hashed);
  const id = /^(?:LOCAL_USER|WORKSPACE_ROUTER):(.+)$/.exec(request.initiator)?.[1] ?? request.initiator;
  return id === reviewer.userId || id === reviewer.username;
}

/**
 * Whether the request's own signed rule lets one person at the local terminal decide it: at most one approval, no
 * distinct-user rule, and OWNER among the roles. A rule that asks for two approvals, for different people, or for a role
 * only a sign-in can show (APPROVER, AUDITOR) keeps its signed-in reviewers.
 */
export function terminalApproverAllowed(request: Pick<ApprovalRequestRecord, "requiredApprovals" | "requireDistinctUsers" | "rolesAllowed">): boolean {
  return request.requiredApprovals <= 1 && !request.requireDistinctUsers && request.rolesAllowed.includes("OWNER");
}

function hasAllowedRole(roles: readonly UserRole[], allowed: readonly UserRole[]): boolean {
  for (const role of roles) {
    if (allowed.includes(role)) {
      return true;
    }
  }
  return false;
}

export function evaluateApprovalQuorum(params: {
  request: ApprovalRequestRecord;
  decisions: ApprovalDecisionRecord[];
  /** Not read: the request carries its own quorum rules. Optional so an offline verifier without the policy can count. */
  policy?: ApprovalPolicy;
  /** The caller's clock, so a display and a progression check agree across the expiry boundary (A4, design §6.4). */
  now?: number;
}): QuorumState {
  const request = params.request;
  const now = params.now ?? Date.now();
  if (request.status === "CONSUMED") {
    return {
      status: "CONSUMED",
      required: request.requiredApprovals,
      received: request.requiredApprovals,
      approverUserIds: [],
      deniedBy: [],
      duplicateApproverRejected: [],
      remainingRequired: 0
    };
  }
  if (request.status === "CANCELLED") {
    return {
      status: "CANCELLED",
      required: request.requiredApprovals,
      received: 0,
      approverUserIds: [],
      deniedBy: [],
      duplicateApproverRejected: [],
      remainingRequired: request.requiredApprovals
    };
  }
  if (request.status === "DENIED" || request.status === "EXPIRED") {
    return {
      status: request.status,
      required: request.requiredApprovals,
      received: 0,
      approverUserIds: [],
      deniedBy: [],
      duplicateApproverRejected: [],
      remainingRequired: request.requiredApprovals
    };
  }
  if (now > request.expiresTs) {
    return {
      status: "EXPIRED",
      required: request.requiredApprovals,
      received: 0,
      approverUserIds: [],
      deniedBy: [],
      duplicateApproverRejected: [],
      remainingRequired: request.requiredApprovals
    };
  }

  const allowedRoles = request.rolesAllowed;
  const approverUserIds: string[] = [];
  const duplicateApproverRejected: string[] = [];
  const deniedBy: string[] = [];
  let received = 0;
  const disclosure = isReportDisclosure(request.toolName);
  let ownerCounted = false;
  const reviewerNames = new Set<string>();
  const seenDecisionIds = new Set<string>();

  for (const decision of params.decisions) {
    if (seenDecisionIds.has(decision.approvalDecisionId)) continue;
    seenDecisionIds.add(decision.approvalDecisionId);
    if (decision.approvalRequestId !== request.approvalRequestId) {
      continue;
    }
    if (!decisionDigestMatchesIfPresent(decision, request)) continue;
    if (!hasAllowedRole(decision.roles, allowedRoles)) {
      continue;
    }
    if (decision.decision === "DENY") {
      deniedBy.push(decision.username);
      continue;
    }
    if (decision.decision !== "APPROVE_EXECUTE") {
      continue;
    }
    // A terminal approval is one local person: it never counts where the request asks for more than that.
    if (decision.authentication === "terminal" && !terminalApproverAllowed(request)) {
      continue;
    }
    // Where the request requires distinct users, the initiator is never an approver (P1-78): such a decision was refused
    // at write, so one on disk is never counted.
    if (request.requireDistinctUsers && isApprovalInitiator(request, decision)) {
      continue;
    }
    if (request.requireDistinctUsers && approverUserIds.includes(decision.userId)) {
      duplicateApproverRejected.push(decision.userId);
      continue;
    }
    if (!esignCountable(request, decision)) continue; // HP-40: only where the request carries an esignRequirement
    if (disclosure) {
      // Reserve one slot for an owner. Extra reviews remain in the chain, and
      // the request stays open until a qualified owner has actually signed.
      if (decision.authentication !== "authenticated" || reviewerNames.has(decision.username)) continue;
      if (decision.roles.includes("OWNER") && allowedRoles.includes("OWNER")) ownerCounted = true;
      if (!ownerCounted && received >= request.requiredApprovals - 1) continue;
      reviewerNames.add(decision.username);
    }
    approverUserIds.push(decision.userId);
    received += 1;
  }

  if (deniedBy.length > 0) {
    return {
      status: "DENIED",
      required: request.requiredApprovals,
      received,
      approverUserIds,
      deniedBy,
      duplicateApproverRejected,
      remainingRequired: Math.max(0, request.requiredApprovals - received)
    };
  }

  if (request.requiredApprovals <= 0) {
    return {
      status: "QUORUM_MET",
      required: 0,
      received: 0,
      approverUserIds,
      deniedBy: [],
      duplicateApproverRejected,
      remainingRequired: 0
    };
  }

  if (received >= request.requiredApprovals) {
    return {
      status: "QUORUM_MET",
      required: request.requiredApprovals,
      received,
      approverUserIds,
      deniedBy: [],
      duplicateApproverRejected,
      remainingRequired: 0
    };
  }

  return {
    status: "PENDING",
    required: request.requiredApprovals,
    received,
    approverUserIds,
    deniedBy: [],
    duplicateApproverRejected,
    remainingRequired: request.requiredApprovals - received
  };
}
