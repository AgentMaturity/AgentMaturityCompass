/**
 * HP-22 phase 2: the organisation floor merged into values a decision already reads. Every function here returns its
 * input unchanged (the same reference) with no floor installed, can only make the value stricter with one, and treats a
 * refused floor as a refusal its caller turns into a denial or a throw, as the v1 bindings do.
 *
 * HONEST-WORKSPACE ONLY. The Action Policy, the approval quorum and retention are values the workspace signs with its own
 * key. A floor over them holds for a workspace whose files were not re-signed by whoever holds that key; someone who holds
 * it can, for example, delete the files the decision reads. Docs, schema and `amc managed show` say so.
 */
import { runIntegrityAtLeast, type ActionPolicy, type ActionPolicyRule } from "../governor/actionPolicySchema.js";
import type { RegimeRetentionRule } from "../ops/retention/regimeRetention.js";
import type { ResidencyRuleV1 } from "../residency/types.js";
import type { ActionClass } from "../types.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { MANAGED_MODEL_REFUSED_AUDIT, managedApprovalRequirement, managedDirectModelRefusal, managedLabel, refusedFloorWords } from "./managedFloor.js";
import { HONEST_WORKSPACE_ONLY, loadManagedState, type ManagedFloor, type ManagedState } from "./managedPolicy.js";

const TIER_ORDER = ["SELF_REPORTED", "ATTESTED", "OBSERVED", "OBSERVED_HARDENED"] as const;

type ActionFloor = NonNullable<ManagedFloor["actionPolicy"]>;

function mergeRecord<T>(workspace: Record<string, T>, floor: Record<string, T> | undefined, stricter: (a: T, b: T) => T): Record<string, T> {
  if (floor === undefined) return workspace;
  const merged = { ...workspace };
  for (const [key, value] of Object.entries(floor)) merged[key] = merged[key] === undefined ? value : stricter(merged[key]!, value);
  return merged;
}

function mergeRule(rule: ActionPolicyRule, floor: ActionFloor): ActionPolicyRule {
  const tier = floor.requireTrustTierAtLeast !== undefined && TIER_ORDER.indexOf(floor.requireTrustTierAtLeast) > TIER_ORDER.indexOf(rule.requireTrustTierAtLeast)
    ? floor.requireTrustTierAtLeast : rule.requireTrustTierAtLeast;
  const integrity = floor.requireRunIntegrityAtLeast !== undefined && floor.requireRunIntegrityAtLeast > runIntegrityAtLeast(rule)
    ? floor.requireRunIntegrityAtLeast : rule.requireRunIntegrityAtLeast;
  const gates = floor.minEffectiveQuestionLevels !== undefined || floor.requireAssurancePacks !== undefined;
  const { evidenceLogic, ...rest } = rule;
  return {
    ...rest,
    requireTrustTierAtLeast: tier,
    ...(integrity === undefined ? {} : { requireRunIntegrityAtLeast: integrity }),
    minEffectiveQuestionLevels: mergeRecord(rule.minEffectiveQuestionLevels, floor.minEffectiveQuestionLevels, Math.max),
    requireAssurancePacks: mergeRecord(rule.requireAssurancePacks, floor.requireAssurancePacks,
      (a, b) => ({ minScore: Math.max(a.minScore, b.minScore), maxSucceeded: Math.min(a.maxSucceeded, b.maxSucceeded) })),
    // Evidence logic is all/any over every gate; with floor gates added or raised, every gate must pass (the strictest form).
    ...(gates || evidenceLogic === undefined ? {} : { evidenceLogic })
  };
}

/**
 * The Action Policy with the floor's `actionPolicy` section merged into every rule, and the words a denial it causes
 * carries; null with no floor or no such section; `{ refusal }` for a refused floor.
 */
export function managedActionPolicy(state: ManagedState, policy: ActionPolicy): { readonly policy: ActionPolicy; readonly note: string } | { readonly refusal: string } | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return { refusal: refusedFloorWords(state.reason) };
  const floor = state.policy.floor.actionPolicy;
  if (floor === undefined) return null;
  const set = Object.entries(floor).filter(([, value]) => value !== undefined).map(([key]) => `actionPolicy.${key}`).join(", ");
  return { policy: { ...policy, actions: policy.actions.map(rule => mergeRule(rule, floor)) },
    note: `managed-floor: ${set} (${HONEST_WORKSPACE_ONLY}) is stricter than this workspace's signed Action Policy (${managedLabel(state.policy)})` };
}

interface QuorumRule { readonly requiredApprovals: number; readonly requireDistinctUsers: boolean; readonly ttlMinutes: number }

/**
 * The approval rule a new request is created under, after the floor: at least one approver for a class the floor requires
 * approval for (v1), the quorum section's minimum approvals and distinct users (honest-workspace only), and its TTL cap
 * applied last. Throws for a refused floor: no approval request is created until it is repaired.
 */
export function managedApprovalRule<R extends QuorumRule>(state: ManagedState, rule: R, toolName: string, actionClass: ActionClass): R {
  if (state.state === "none") return rule;
  if (state.state === "refused") throw new Error(refusedFloorWords(state.reason));
  const quorum = state.policy.floor.approvalQuorum;
  const required = managedApprovalRequirement(state, toolName, null, actionClass) !== null ? 1 : 0;
  const atLeast = Math.max(required, quorum?.minApprovals?.[actionClass] ?? 0);
  const distinct = quorum?.requireDistinctUsersFor?.includes(actionClass) === true;
  const ttl = quorum?.maxTtlMinutes;
  if (rule.requiredApprovals >= atLeast && (rule.requireDistinctUsers || !distinct) && (ttl === undefined || rule.ttlMinutes <= ttl)) return rule;
  return { ...rule, requiredApprovals: Math.max(rule.requiredApprovals, atLeast), requireDistinctUsers: rule.requireDistinctUsers || distinct,
    ttlMinutes: ttl === undefined ? rule.ttlMinutes : Math.min(rule.ttlMinutes, ttl) };
}

/** The `managed-floor:` id a retention minimum from the floor carries, so a refusal names it. */
export const MANAGED_RETENTION_PREFIX = "managed-floor:";

/** The floor's retention minimums as regime rules (empty with none), or the refusal words for a refused floor. */
export function managedRetentionRules(state: ManagedState): RegimeRetentionRule[] | string {
  if (state.state === "none") return [];
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const label = managedLabel(state.policy);
  return Object.entries(state.policy.floor.retention?.minimumDays ?? {}).map(([appliesTo, minimumDays]) => ({
    regimeId: `${MANAGED_RETENTION_PREFIX}${state.policy.policyId}#${state.policy.sequence}`, registerRef: null, minimumDays: minimumDays!,
    maximumDays: null, appliesTo: appliesTo as RegimeRetentionRule["appliesTo"], wormRequired: false, residency: null, verified: false,
    basis: `organisation floor ${label}, retention.minimumDays.${appliesTo} (${HONEST_WORKSPACE_ONLY})` }));
}

/**
 * The floor's residency rules, each id prefixed `managed-floor:` so a block names it (none with no floor or no section),
 * or "refused" for a refused floor. They are added to the workspace's rules, never in place of one.
 */
export function managedResidencyRules(state: ManagedState): readonly ResidencyRuleV1[] | "refused" {
  if (state.state === "none") return [];
  if (state.state === "refused") return "refused";
  return (state.policy.floor.residency?.rules ?? []).map(rule => ({ ...rule, ruleId: `managed-floor:${rule.ruleId}` }));
}

const FIREWALL_ORDER = ["observe", "warn", "block"] as const;
type FirewallMode = typeof FIREWALL_ORDER[number];

/** True when the floor turns the runtime firewall on: it has a firewall section, or it is refused (which blocks). */
export function managedFirewallOn(): boolean {
  const state = loadManagedState();
  return state.state === "refused" || (state.state === "active" && state.policy.floor.firewall !== undefined);
}

/**
 * The effective firewall policy under the floor: on, at the stricter of its own mode and the floor's. A missing policy
 * stays missing (the firewall already blocks without one), so nothing is made up here. A refused floor is a refusal.
 */
export function managedFirewallFloor<P extends { readonly enabled: boolean; readonly mode: FirewallMode }>(policy: P | null): { readonly policy: P | null } | { readonly refusal: string } {
  const state = loadManagedState();
  if (state.state === "refused") return { refusal: refusedFloorWords(state.reason) };
  const floor = state.state === "active" ? state.policy.floor.firewall?.mode : undefined;
  if (floor === undefined || policy === null) return { policy };
  const mode = FIREWALL_ORDER.indexOf(floor) > FIREWALL_ORDER.indexOf(policy.mode) ? floor : policy.mode;
  return policy.enabled && mode === policy.mode ? { policy } : { policy: { ...policy, enabled: true, mode } };
}

/** For a firewall block: the floor's mode when the floor sets one, so the denial says the organisation floor is in force. */
export function managedFirewallBlockNote(): string {
  const state = loadManagedState();
  const floor = state.state === "active" ? state.policy.floor.firewall?.mode : undefined;
  return floor === undefined || state.state !== "active" ? "" : `; managed-floor: firewall.mode is at least ${floor} (${managedLabel(state.policy)})`;
}

/**
 * The gateway's forwarded model request under the floor's `models.allow` (phase 2): the body must be JSON with no repeated
 * key and a `model` string, checked with the provider and the origin the gateway is about to send to. Returns the audit
 * row to record and the refusal, or null. A refused floor refuses every forwarded request.
 */
export function managedGatewayModelRefusal(providerId: string, url: string, body: Buffer): { readonly reason: string; readonly row: Record<string, unknown> } | null {
  const state = loadManagedState();
  if (state.state === "none" || (state.state === "active" && state.policy.floor.models?.allow === undefined)) return null;
  let reason: string | null;
  if (state.state === "refused") reason = refusedFloorWords(state.reason);
  else {
    let model: string | null = null;
    try {
      const text = body.toString("utf8");
      assertNoDuplicateJsonKeys(text);
      const parsed = JSON.parse(text) as { model?: unknown } | null;
      model = typeof parsed?.model === "string" ? parsed.model : null;
    } catch { model = null; }
    reason = managedDirectModelRefusal(state, { providerId, model, url });
  }
  return reason === null ? null : { reason, row: { auditType: MANAGED_MODEL_REFUSED_AUDIT, severity: "HIGH", providerId, reason } };
}
