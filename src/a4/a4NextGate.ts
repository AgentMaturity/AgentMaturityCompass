/**
 * What the console's guide needs from readiness that the pure evaluator cannot read, added to the readiness a person reads:
 * Review's own refusals while an Assemble build session is open (assembleBuild.reviewRefusals), and `nextGate`, the
 * quorum the stage's next gate will ask for before anyone requests it, with how many people could decide it now. Words and
 * guidance only: the gate request records its own quorum (a4GateRequest.gateQuorum) and every rule is checked again there.
 */
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { authorsOf, buildersOf } from "./a4SoD.js";
import { decidersOf } from "./a4Deciders.js";
import { gateQuorum } from "./a4GateRequest.js";
import { isRegulated, reviewerAvailability, type A4ReadinessQuery, type A4ReadinessState } from "./a4Readiness.js";
import type { A4Principal, A4ReadinessV1 } from "./a4Schema.js";
import { reviewRefusals } from "./assembleBuild.js";

/**
 * The next gate of the viewed stage while none is open: proposed → direction, reviewed → completion. `eligible` counts
 * as readiness's `sod` item does once the gate is open, as if an author asks: the deciders (approver or owner members, local
 * workspace OWNERs; on a regulated project the members alone) less the revision's authors and, at completion, its builders.
 * The viewer is not left out for being the viewer: an approver who reads the page before the owner asks is one who can decide.
 * One self-approving user counts once.
 */
function nextGateOf(state: A4ReadinessState, query: A4ReadinessQuery, readiness: A4ReadinessV1): { next: NonNullable<A4ReadinessV1["nextGate"]>; keys: string[] | null } | null {
  const { project } = state;
  const invite = project.stage === "assemble" && project.step === "built" && readiness.allowed.addMember?.allowed;
  const gate = project.step === "proposed" ? "direction" : project.step === "reviewed" || invite ? "completion" : null;
  const open = gate === null ? null : readiness.gates[gate] as { status?: unknown; revisionNo?: unknown } | null;
  if (gate === null || query.stage !== project.stage || (open !== null && open.revisionNo === project.revision_no
    && ["PENDING", "QUORUM_MET", "CONSUMED", "DENIED"].includes(String(open.status)))) return null;
  const { rule, rolesAllowed, required } = gateQuorum(query, query.stage, gate);
  const roleVote = rule.requiredReviews.find((entry) => entry.kind === "role_vote" && entry.role !== undefined)?.role ?? null;
  const principal: A4Principal | null = query.principal;
  const excluded = new Set([...authorsOf(state.chain, { gate, revisionNo: project.revision_no }),
    ...(gate === "completion" ? buildersOf(state.chain, project.revision_no) : [])]);
  const { eligible, keys, missingRoleVotes } = principal ? reviewerAvailability(state, query.live, {
    regulated: isRegulated(state, query.floor), excluded: readiness.selfApprovalAllowed ? new Set<string>() : excluded,
    rolesAllowed, requiredReviews: rule.requiredReviews
  }) : { eligible: null, keys: null, missingRoleVotes: [] };
  return { keys, next: { gate, required, rolesAllowed: [...rolesAllowed], roleVote, eligible, ...(missingRoleVotes.length ? { missingRoleVotes } : {}) } };
}

/** Readiness as the console reads it: `nextGate`, and Review held while a build session of this caller's is still open. */
export function viewerReadiness(evaluated: { readiness: A4ReadinessV1; query: A4ReadinessQuery }, state: A4ReadinessState,
  native: NativeTaskApiContext | undefined, workspace: string): A4ReadinessV1 {
  const { readiness, query } = evaluated;
  const held = query.stage === "assemble" ? reviewRefusals(native, state, query.principal, workspace) : [];
  const review = readiness.allowed.review;
  const trusted = query.live.approvalPolicy === "valid" && query.live.integrity.valid;
  const preview = trusted ? nextGateOf(state, query, readiness) : null;
  // At the end of Setup an owner needs the count for invitations. Requests and names wait for Review.
  const request = state.project.step === "built" ? null : preview?.next ?? null;
  const allowed = { ...readiness.allowed };
  if (held.length && review) allowed.review = { allowed: false, reasonCodes: [...new Set([...review.reasonCodes, ...held])] };
  if (!request && allowed.requestGate?.allowed) {
    const step = state.project.step;
    const current = query.stage !== state.project.stage ? null : step === "proposed" ? readiness.gates.direction
      : step === "reviewed" ? readiness.gates.completion : null;
    const reason = current?.status === "DENIED" ? "A4_GATE_DENIED" : current ? "A4_GATE_OPEN" : "A4_STEP_ORDER";
    allowed.requestGate = { allowed: false, reasonCodes: [reason] };
  }
  return { ...readiness, allowed, nextGate: preview?.next ?? null,
    deciders: trusted ? decidersOf(workspace, state, query, readiness, request, preview?.keys ?? null) : null };
}
