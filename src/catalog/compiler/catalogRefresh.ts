/**
 * A narrow migration for the source register and vocabulary updates in 0.1.8–0.1.10.
 * The normal compiler treats any control revision as a possible weakening. Here both
 * complete catalogs are pinned and the whole recompiled decision must be unchanged.
 * New catalogs need a new review. Neither a matching version nor equal runtime rules
 * are sufficient. The only unpinned metadata is the AMC binary version.
 */
import { canonicalize } from "../../utils/json.js";
import { sha256Hex } from "../../utils/hash.js";
import { approvalRuleForAction, loadVerifiedApprovalPolicy } from "../../approvals/approvalPolicyEngine.js";
import { digestOf } from "../digest.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import { managedApprovalRule } from "../../managed/managedFloorMerge.js";
import { CONTROL_PLAN_REVIEW_TOOL, planReviewIntent } from "./sign.js";
import type { CompiledPlan } from "./types.js";

const ORIGINAL_PREDECESSORS = new Set([
  "sha256:c3b70947c90d1efa77b39ca21ae95e4d263459d47b1d565632a881070720bff9",
  "sha256:35aa006f5148edd9f773a90019cedf9390186202321baaf2801dc9bfb6940645",
  "sha256:f017a3a762384b313308ddb4579ba723845d4980ffd2a2f81536cc70094c6d89",
  "sha256:800b950606feb79c861cfa87f621dbd01beec9eb4db0d1b985c99d2d2118a91b",
]);
const PRIOR_TARGET = "sha256:faf0623a83ff7118126a59f5732bd702b9a908371d7eef23844c56ce6da4c974";
const DECEMBER_PREDECESSORS = new Set([
  ...ORIGINAL_PREDECESSORS,
  // Catalog 0.1.10, four register snapshots before the December 16 reference update.
  PRIOR_TARGET,
  "sha256:568babb56f9591f34e96d41eb12a917251b15f0b0d49b848bcc1aa0d3397d435",
  "sha256:05769bbb77c87ee6b28020cdf7af78d79a5b3f3a6143f2f033dc7708916589b1",
  "sha256:e3cb93568f00929f10fbe7c680f997a2fa3c454de912b004e54cb93603075c04"
]);
const DECEMBER_TARGET = "sha256:3d5e1b7ebd3ad25d4a856bf3bacd3b0a5b68a6e1fb394b520f039bdc48350514";
const PACK_REVIEW_PREDECESSORS = new Set([...DECEMBER_PREDECESSORS, DECEMBER_TARGET]);
const PACK_REVIEW_TARGET = "sha256:e7bbca270a4332ec443a6bcf9288e29292ca4064133f9a488aa53b8d7d59abf0";
const CALENDAR_PREDECESSORS = new Set([...PACK_REVIEW_PREDECESSORS, PACK_REVIEW_TARGET]);
const CALENDAR_TARGET = "sha256:ce70b9f69a525a5f24ada412586f79c55cbafa6a94f364796a80923efc79f1b7";
const TREATY_PREDECESSORS = new Set([...CALENDAR_PREDECESSORS, CALENDAR_TARGET]);
const TREATY_TARGET = "sha256:de15e7ddccde91f77d2968e4b6f69ae840e40080e9e55c6c59d58506e5cb2052";
const PREDECESSORS = new Set([...TREATY_PREDECESSORS, TREATY_TARGET]);
const TARGET = "sha256:d92cdddbfb4c775900c8dadd793fcc0acf2be5ff6b53027e08199ec41b60d1f4";
const RECORDED_UPDATES = new Map([
  [PRIOR_TARGET, ORIGINAL_PREDECESSORS],
  [DECEMBER_TARGET, DECEMBER_PREDECESSORS],
  [PACK_REVIEW_TARGET, PACK_REVIEW_PREDECESSORS],
  [CALENDAR_TARGET, CALENDAR_PREDECESSORS],
  [TREATY_TARGET, TREATY_PREDECESSORS]
]);
const SOURCE_UPDATES = new Set([
  "L0-EXP-02", "L0-EXP-03", "L1-WLT-US-01", "L1-WLT-US-04", "L1-WLT-US-05", "L1-WLT-US-06",
  "L1-WLT-US-07", "L1-WLT-US-08", "L1-WLT-US-09", "L1-WLT-US-11"
]);

function lockPin(input: CompiledPlan["lock"]): string {
  const { generatedBy, ...lock } = input;
  if (generatedBy.tool !== "agent-maturity-compass") throw new Error("Unknown catalog generator");
  return digestOf(lock);
}

function policyDecision(plan: CompiledPlan): string {
  const { digest, ...body } = plan;
  const { lock, compiler, requirements, ...decision } = body;
  if (plan.status !== "ready" || digestOf(body) !== digest) throw new Error("Invalid or blocked plan");
  const controls = new Map(lock.controls.map(row => [row.id, row]));
  return canonicalize({ ...decision, compiler: { ...compiler, version: null }, requirements: requirements.map(row => {
    const control = controls.get(row.controlId);
    if (!control || control.version !== row.controlVersion || control.digest !== row.controlDigest ||
      row.exclusion?.source === "reviewer_exception") throw new Error("Unbound control or exception");
    return SOURCE_UPDATES.has(row.controlId) ? { ...row, controlVersion: null, controlDigest: null } : row;
  }) });
}

export function knownCatalogUpdate(previous: CompiledPlan, next: CompiledPlan["lock"]): boolean {
  return PREDECESSORS.has(lockPin(previous.lock)) && lockPin(next) === TARGET;
}

export function assertCatalogRefresh(previous: CompiledPlan, next: CompiledPlan): void {
  if (!knownCatalogUpdate(previous, next.lock)) throw new Error("Unknown catalog transition");
  requireSameDecisions(previous, next);
}

/** Historical targets are valid only while checking an already committed journal. New writes still require TARGET. */
export function assertRecordedCatalogRefresh(previous: CompiledPlan, next: CompiledPlan): void {
  const from = lockPin(previous.lock), to = lockPin(next.lock);
  if (RECORDED_UPDATES.get(to)?.has(from)) {
    requireSameDecisions(previous, next);
    return;
  }
  assertCatalogRefresh(previous, next);
}

function requireSameDecisions(previous: CompiledPlan, next: CompiledPlan): void {
  if (policyDecision(previous) !== policyDecision(next)) throw new Error("The compiled decisions changed");
}

/** Include out-of-scope and excluded citations. A changed reference alone never makes a rule applicable. */
export function changedSourceReferences(before: CompiledPlan, next: CompiledPlan) {
  type Source = CompiledPlan["lock"]["sources"][number];
  const key = (row: Source) => JSON.stringify([row.controlId, row.citationKey]);
  const prior = new Map(before.lock.sources.map(row => [key(row), row]));
  const requirements = new Map(next.requirements.map(row => [row.controlId, row]));
  const changes = next.lock.sources.flatMap(updated => {
    const previous = prior.get(key(updated));
    if (!previous) throw new Error("A new citation needs a full review");
    prior.delete(key(updated));
    if (canonicalize(previous) === canonicalize(updated)) return [];
    const decision = requirements.get(updated.controlId);
    return [{ previous, updated, applicability: decision?.applicability ?? "outside_plan",
      inScope: !!decision?.citationsInScope.includes(updated.citationKey) }];
  });
  if (prior.size) throw new Error("A removed citation needs a full review");
  return changes;
}

/** Also stored in the signed activation journal. A grant cannot follow a later head or a different A4 revision. */
export interface CatalogRefreshBinding {
  previousPlanDigest: string;
  previousEntrySha256: string;
  projectId: string;
  projectHead: string;
  gateId: string;
  requesterUserId: string;
  storageRegistrySha256: string;
  approvalPolicySha256: string;
}

export function catalogApprovalRules(workspace: string) {
  const { policy } = loadVerifiedApprovalPolicy(workspace);
  if (!policy) throw new Error("A signed approval policy is required to review a catalog change");
  const local = approvalRuleForAction(policy, "SECURITY");
  const rule = managedApprovalRule(loadManagedState(), { ...local, requiredApprovals: Math.max(2, local.requiredApprovals),
    requireDistinctUsers: true }, CONTROL_PLAN_REVIEW_TOOL, "SECURITY");
  return { approvalPolicySha256: sha256Hex(canonicalize({ policy, rule })), required: rule.requiredApprovals };
}

export function catalogRefreshIntent(plan: CompiledPlan, binding: Omit<CatalogRefreshBinding, "requesterUserId"> & { requesterUserId?: string }) {
  const base = planReviewIntent(plan);
  // All reviewers see the same comparison. The engine's grant additionally binds
  // the requester because the legacy request digest omits its initiator field.
  const { requesterUserId, ...review } = binding;
  const comparison = { ...base.intentPayload, schema: "amc.catalog-refresh/v1", ...review };
  const intentPayload = requesterUserId ? { ...comparison, requesterUserId } : comparison;
  return { ...base, intentPayload, intentId: `catalog-refresh-${digestOf(comparison).slice(7, 39)}` };
}
