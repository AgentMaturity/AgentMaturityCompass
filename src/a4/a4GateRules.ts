import { managedApprovalRule } from "../managed/managedFloorMerge.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { effectDef } from "./a4Effects.js";
import { a4FloorFor, approvalRuleForAction } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { A4_STAGES, defaultGatePolicyFor, type A4Stage } from "./a4Schema.js";
import { gateQuorum } from "./a4GateRequest.js";
import { isRegulated, type A4ReadinessQuery, type A4ReadinessState } from "./a4Readiness.js";
import { APPLY_EFFECT_ID } from "./spec/assemble.js";
import { ACTIVATE_PLAN_EFFECT_ID } from "./spec/adapt.js";
import { RELEASE_EFFECT_ID } from "./spec/activate.js";

export type GateRule = {
  stage: A4Stage; gate: "direction" | "completion"; required: number; rolesAllowed: string[];
  roleVote: string | null; days: number;
  second: { effect: string; required: number; rolesAllowed: string[]; minutes: number; when: "always" | "strict" } | null;
};

const SECOND = {
  "assemble.completion": [APPLY_EFFECT_ID, "always"],
  "adapt.completion": [ACTIVATE_PLAN_EFFECT_ID, "strict"],
  "activate.direction": [RELEASE_EFFECT_ID, "always"]
} as const;

/** Project gates use the signed stage rules. Separate effect requests also use the regulated floor in openEffectGate. */
export function gateRules(state: A4ReadinessState, query: A4ReadinessQuery): GateRule[] | undefined {
  return query.live.approvalPolicy !== "valid" || !query.live.integrity.valid ? undefined : rulesUnder(query, isRegulated(state, query.floor));
}

/** The same for a plan that does not exist yet: what a new project starts with under this signed policy. */
export function startingGateRules(policy: ApprovalPolicy): GateRule[] | undefined {
  const floor = a4FloorFor(policy);
  return rulesUnder({ policy, floor, gatePolicy: defaultGatePolicyFor(floor) }, floor.regulated === true);
}

function rulesUnder(query: Pick<A4ReadinessQuery, "policy" | "gatePolicy" | "floor">, regulated: boolean): GateRule[] | undefined {
  const managed = loadManagedState();
  if (managed.state === "refused") return undefined;
  const floor = regulated ? 2 : 1;
  return A4_STAGES.flatMap(stage => (["direction", "completion"] as const).map(gate => {
    const { rule, required, rolesAllowed } = gateQuorum(query, stage, gate);
    const key = `${stage}.${gate}`;
    let second: GateRule["second"] = null;
    if (Object.hasOwn(SECOND, key)) {
      const [effect, when] = SECOND[key as keyof typeof SECOND];
      const { actionClass, toolName } = effectDef(effect);
      const policy = managedApprovalRule(managed, approvalRuleForAction(query.policy, actionClass), toolName, actionClass);
      second = { effect, when, required: Math.max(floor, policy.requiredApprovals),
        rolesAllowed: [...policy.rolesAllowed], minutes: policy.ttlMinutes };
    }
    return { stage, gate, required, rolesAllowed: [...rolesAllowed], second,
      roleVote: rule.requiredReviews.find(review => review.kind === "role_vote" && review.role !== undefined)?.role ?? null,
      days: Math.min(rule.ttlDays, query.floor.maxTtlDays ?? 90) };
  }));
}
