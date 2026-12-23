import type { UserRole } from "../auth/roles.js";
import type { ApprovalPolicy } from "./approvalPolicySchema.js";
import type { ApprovalDecisionRecord, ApprovalRequestRecord } from "./approvalSchemas.js";
import { isApprovalInitiator } from "./approvalQuorum.js";

type Reviewer = { userId?: string; username: string };

export function studioRule(policy: ApprovalPolicy, request: ApprovalRequestRecord): {
  rolesAllowed: readonly UserRole[]; requireDistinctUsers: boolean;
} {
  const rule = policy.approvalPolicy.actionClasses[request.actionClass];
  const allowed = rule?.rolesAllowed ?? ["APPROVER", "OWNER"];
  // An answer from a role outside the signed request would never count towards its quorum.
  const rolesAllowed = request.rolesAllowed.filter(role => ["APPROVER", "OWNER", "AUDITOR"].includes(role) && allowed.includes(role));
  return { rolesAllowed, requireDistinctUsers: request.requireDistinctUsers || !!rule?.requireDistinctUsers };
}

export function requesterExcluded(request: ApprovalRequestRecord, reviewer: Required<Reviewer>, distinct: () => boolean): boolean {
  return isApprovalInitiator(request, reviewer) && (request.requireDistinctUsers || distinct());
}

export function alreadyApproved(decisions: readonly ApprovalDecisionRecord[], actor: Reviewer): boolean {
  return decisions.some(row => row.decision !== "DENY" &&
    (row.username === actor.username || row.userId === (actor.userId ?? actor.username)));
}
