import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname } from "node:path";
import { z } from "zod";
import { findHostUserById, rolesForUserIdInWorkspace } from "../workspaces/hostDb.js";
import { hostDbPath } from "../workspaces/workspacePaths.js";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import type { ApprovalPolicy } from "./approvalPolicySchema.js";
import type { ApprovalDecisionRecord, ApprovalRequestRecord } from "./approvalSchemas.js";
import { approvalRuleForCall } from "../rules/callRule.js";
import { isApprovalInitiator } from "./approvalQuorum.js";

type Reviewer = { userId?: string; username: string };

export function studioRule(policy: ApprovalPolicy, request: ApprovalRequestRecord): {
  rolesAllowed: readonly UserRole[]; requireDistinctUsers: boolean;
} {
  const rule = policy.approvalPolicy.actionClasses[request.actionClass] && approvalRuleForCall(policy, request);
  const allowed = rule?.rolesAllowed ?? ["APPROVER", "OWNER"];
  // An answer from a role outside the signed request would never count towards its quorum.
  const rolesAllowed = request.rolesAllowed.filter(role => ["APPROVER", "OWNER", "AUDITOR"].includes(role) && allowed.includes(role));
  return { rolesAllowed, requireDistinctUsers: request.requireDistinctUsers || !!rule?.requireDistinctUsers };
}

/** `rule` is today's rule for this request: the one that also says who may answer it at all. */
export function requesterExcluded(workspace: string, request: ApprovalRequestRecord, reviewer: Required<Reviewer>, rule: () => ReturnType<typeof studioRule>): boolean {
  if (!isApprovalInitiator(request, reviewer)) return false;
  if (request.requireDistinctUsers) return true;
  const { requireDistinctUsers, rolesAllowed } = rule();
  return requireDistinctUsers || onlyLent(workspace, reviewer.userId, rolesAllowed);
}

/** Whoever may say yes only because another person is away never says yes to an own question. */
function onlyLent(workspace: string, userId: string, allowed: readonly UserRole[]): boolean {
  const own = existsSync(usersConfigPath(workspace)) ? listVerifiedUsers(workspace).users.find(user => user.userId === userId)?.ownRoles : undefined;
  return own !== undefined && !own.some(role => allowed.includes(role));
}

export function alreadyApproved(decisions: readonly ApprovalDecisionRecord[], actor: Reviewer): boolean {
  return decisions.some(row => row.decision !== "DENY" &&
    (row.username === actor.username || row.userId === (actor.userId ?? actor.username)));
}

/**
 * The OS account running this process (P1-78): the initiator a CLI command records, and a record's principal when nothing
 * else names one. Self-reported, so as an initiator it can only refuse that same user id's approval, never allow anything.
 */
export function cliInitiator(): string {
  try {
    return userInfo().username || "unknown";
  } catch {
    return process.env.USER ?? "unknown";
  }
}

/** Recheck a signed-in tool reviewer's recorded roles before counting the vote. Keep denials and terminal votes intact. */
export function currentToolVotes<Vote extends Pick<ApprovalDecisionRecord, "decision" | "authentication" | "userId" | "roles">>(workspace: string,
  request: Pick<ApprovalRequestRecord, "intentId" | "rolesAllowed">, rows: Vote[]): Vote[] {
  if (!/^(apr_|hook-|intent_)/.test(request.intentId)) return rows;
  let local: ReturnType<typeof listVerifiedUsers>["users"] | undefined;
  return rows.flatMap(row => {
    if (row.decision !== "APPROVE_EXECUTE" || row.authentication !== "authenticated") return [row];
    try {
      local ??= existsSync(usersConfigPath(workspace)) ? listVerifiedUsers(workspace).users : [];
      const user = local.find(person => person.userId === row.userId);
      let current: readonly UserRole[];
      if (user) current = user.status === "ACTIVE" ? user.roles : [];
      else {
        // AMC accounts have UUIDs. External reviewers with a different identifier have no AMC membership.
        if (!z.uuid().safeParse(row.userId).success) return [row];
        const hostDir = dirname(dirname(workspace));
        if (basename(dirname(workspace)) !== "workspaces" || !existsSync(hostDbPath(hostDir))) return [];
        if (findHostUserById(hostDir, row.userId)?.disabled !== false) return [];
        current = rolesForUserIdInWorkspace({ hostDir, userId: row.userId, workspaceId: basename(workspace) });
      }
      const roles = row.roles.filter(role => current.includes(role) && request.rolesAllowed.includes(role));
      return roles.length ? [{ ...row, roles }] : [];
    } catch { return []; }
  });
}
