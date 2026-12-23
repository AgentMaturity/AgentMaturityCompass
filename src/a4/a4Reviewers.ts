/** Workspace and project roles for acting on a gate, plus the people available to review it. */
import type { UserRole } from "../auth/roles.js";
import type { A4Principal, A4Stage } from "./a4Schema.js";
import type { A4ReadinessState, A4LiveFacts, A4Action, A4RequiredReview, A4GateStatus } from "./a4Readiness.js";

const ROLE_CLASSES = {
  owner: [["owner"], ["OWNER"]],
  builder: [["builder", "owner"], ["OPERATOR", "OWNER"]],
  approver: [["approver", "owner"], ["APPROVER", "AUDITOR", "OWNER"]],
  reviewer: [["reviewer", "approver", "owner"], ["APPROVER", "AUDITOR", "OWNER"]]
} as const satisfies Record<string, readonly [readonly string[], readonly UserRole[]]>;
const ACTION_CLASS: Record<A4Action, keyof typeof ROLE_CLASSES> = {
  ask: "builder", understand: "builder", explain: "builder", propose: "builder", requestGate: "builder", decide: "approver",
  requestChanges: "reviewer", build: "builder", review: "builder", progress: "builder", hold: "owner", resume: "owner", reopen: "owner",
  tune: "owner", retire: "owner", addMember: "owner", changeGatePolicy: "owner", acknowledge: "owner", openEffect: "owner", retryEffect: "owner",
  release: "owner", recordDeployment: "owner", verifyDeployment: "owner", rollback: "owner", observeHypothesis: "builder"
};

/**
 * The who-may-act refusals of `action` at `stage` for a principal on its live roles: the workspace role class, then the
 * project role (workspace OWNERs are implicit project owners and AUDITORs implicit reviewers). Progress at Adapt and
 * Activate takes an owner, and so does Build at Aspire, which signs the agent's config and target profile, at
 * Assemble, which signs the workspace presets file and starts native build sessions, and at Adapt, which signs the
 * compiled plan (CONTROL_PLAN) and re-signs the agent's Enforce manifest; so does Review at Adapt, which signs the
 * control results with the workspace auditor key (CONTROL_RESULT).
 */
export function roleRefusals(state: A4ReadinessState, stage: A4Stage, action: A4Action, principal: Pick<A4Principal, "key" | "roles">): string[] {
  const held = new Set<string>(state.members.find((member) => member.principalKey === principal.key)?.roles ?? []);
  if (principal.roles.includes("OWNER")) held.add("owner");
  if (principal.roles.includes("AUDITOR")) held.add("reviewer");
  const owner = (action === "progress" && (stage === "adapt" || stage === "activate")) || (action === "build" && (stage === "aspire" || stage === "assemble" || stage === "adapt"))
    || (action === "review" && stage === "adapt");
  const [projectRoles, workspaceRoles] = owner ? ROLE_CLASSES.owner : ROLE_CLASSES[ACTION_CLASS[action]];
  return [...(principal.roles.some((role) => (workspaceRoles as readonly string[]).includes(role)) ? [] : ["PRINCIPAL_ROLE_INSUFFICIENT"]),
    ...(projectRoles.some((role) => held.has(role)) ? [] : ["PRINCIPAL_NOT_MEMBER"])];
}

export function projectDeciders(state: A4ReadinessState): Set<string> {
  return new Set(state.members.filter((member) => member.roles.includes("approver") || member.roles.includes("owner")).map((member) => member.principalKey));
}

/**
 * A-4/A-5: potential approver or owner members before checking the current gate (any workspace
 * role: generous) and the ACTIVE local workspace OWNERs (implicit owners). Null when unread, or with a host session live (a hosted
 * call has one): host roles are unread. ponytail: an OWNER of the host who is not signed in is not seen; read host memberships then.
 */
export function localDeciders(state: A4ReadinessState, live: A4LiveFacts): Set<string> | null {
  if (live.localOwners == null || live.hostPrincipals !== 0) return null;
  return new Set([...projectDeciders(state), ...live.localOwners.map((userId) => `LOCAL_USER:${userId}`)]);
}
/** Preview the people who could still vote. Keep votes already counted against the request, using the roles recorded then. */
export function reviewerAvailability(state: A4ReadinessState, live: A4LiveFacts, options: {
  regulated: boolean; excluded: ReadonlySet<string>; rolesAllowed: readonly string[]; requiredReviews: readonly A4RequiredReview[];
  gate?: A4GateStatus;
}): { eligible: number | null; keys: string[] | null; missingRoleVotes: UserRole[] } {
  const { excluded, rolesAllowed, requiredReviews, gate, regulated } = options;
  // A regulated project needs explicit members. The local check cannot speak for host sessions on other projects.
  const candidates = regulated ? projectDeciders(state) : localDeciders(state, live);
  // A request that already has a host vote stays bound to that source even after the host session ends.
  if (!candidates || !live.localRoles || gate?.counted.some((row) => row.auth_source !== "LOCAL_USER"))
    return { eligible: null, keys: null, missingRoleVotes: [] };
  const missing = new Set<UserRole>();
  for (const review of requiredReviews) if (review.kind === "role_vote" && review.role) missing.add(review.role);
  const voted = new Set(gate ? state.decisions.filter((decision) => decision.gate_id === gate.row.gate_id).map((decision) => decision.approver_key) : []);
  const permitted: readonly string[] = ROLE_CLASSES.approver[1];
  const keys: string[] = [];
  for (const key of candidates) {
    if (excluded.has(key) || voted.has(key)) continue;
    const roles = live.localRoles.get(key);
    if (!roles?.some((role) => permitted.includes(role)) || !roles.some((role) => rolesAllowed.includes(role))) continue;
    keys.push(key);
    for (const role of roles) missing.delete(role);
  }
  return { eligible: (gate?.approvals ?? 0) + keys.length, keys, missingRoleVotes: [...missing] };
}
