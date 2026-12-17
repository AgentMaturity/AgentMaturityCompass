/**
 * Pure A4 readiness evaluator (P1-57, design §7). GET, decide and complete use the same rows and live facts (C-26).
 * Unreadable sources become NOT_EVALUATED or source_unavailable. The weakest resolved evidence or self-reported
 * decision sets the claim envelope. Integrity items carry no claim and sit outside every lane.
 */
import type { z } from "zod";
import { approvalDecisionSchema, approvalRequestSchema, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import type { ApprovalA4Floor, ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { evaluateApprovalQuorum } from "../approvals/approvalQuorum.js";
import type { UserRole } from "../auth/roles.js";
import { envelopeForUnboundResult } from "../claims/eligibility/adapters.js";
import { envelopeForAggregate } from "../claims/eligibility/adapters/results.js";
import { evaluateClaimEligibility } from "../claims/eligibility/evaluate.js";
import type { ClaimEnvelope, ClaimEvidenceTier, ClaimMethod } from "../claims/eligibility/types.js";
import type { VerifierReportV1 } from "../trust/verifierReport.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { A4_STEPS } from "../contracts/v1/a4Project.js";
import type { A4ResolvedRef } from "./a4Evidence.js";
import {
  A4_BOUND_ITEMS, A4_STAGES, deriveSelfApprovalAllowed, storedBoundItems, gatePolicyFloorViolations, gatePolicyOf, gateSupersededBy, ratchetedFromChain, type A4_BLOCKER_KINDS,
  type A4ChainLink, type A4GatePolicyV1, type A4Member, type A4Principal, type A4ProjectRow, type A4ReadinessV1, type A4Stage, type A4Step,
  type a4DecisionRowSchema, type a4EffectRowSchema, type a4GateRowSchema, type a4ReadinessItemSchema, type a4RevisionRowSchema
} from "./a4Schema.js";
import { SOD_SENTENCE } from "./a4SoD.js";
import { ASSEMBLE_REVIEW, REDO_PROPOSAL, STEP_NEXT } from "./a4StepLabels.js";
import { addApprovers } from "./a4Words.js";

export { A4_BOUND_ITEMS };
/** P2-22's blocker vocabulary plus the A4-only kinds; P2-22's blocker inbox imports it from here (design §7 rule 3). */
export type BlockerKind = (typeof A4_BLOCKER_KINDS)[number];
export type A4ReadinessItem = z.infer<typeof a4ReadinessItemSchema>;
export type A4GateRow = z.infer<typeof a4GateRowSchema>;
type A4DecisionRow = z.infer<typeof a4DecisionRowSchema>;
type A4RevisionRow = z.infer<typeof a4RevisionRowSchema>;
export type A4EffectRow = z.infer<typeof a4EffectRowSchema>;
export type A4RequiredReview = A4GatePolicyV1["gates"]["policy"]["requiredReviews"][number];

const A4_ACTIONS = [
  "ask", "understand", "explain", "propose", "requestGate", "decide", "requestChanges", "build", "review", "progress", "hold", "resume",
  "reopen", "tune", "retire", "addMember", "changeGatePolicy", "acknowledge", "openEffect", "retryEffect", "release", "recordDeployment",
  "verifyDeployment", "rollback", "observeHypothesis"
] as const;
export type A4Action = (typeof A4_ACTIONS)[number];

/** Items an owner may acknowledge (D-21 pattern, design §7 item 6): they stay WAITING, labelled, for 90 days. */
export const ACKNOWLEDGEABLE_ITEMS: readonly string[] = ["lineage.independent_approvals", "sod.self_provisioned", "regulatory_sources_status",
  "deployment.amc_check", "plan_unresolved",
  // Assemble (P1-60): an unsupported path or plan item stays listed; the owner records it out of scope with a reason (design §13).
  "path_supported", "unsupported_acknowledged",
  // Adapt (P1-61): only on a JSONL session store, where the context probe cannot be recorded (src/a4/adaptContextPlugin.ts).
  "context_probe_unavailable",
  // Adapt (P1-61): only from Review on while it carries PLAN_ACTIVATION_DEFERRED (acknowledgeable below), never while activation is due.
  "plan_activated"];
export const ACKNOWLEDGEMENT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/**
 * Adapt's plan_activated code for a regulated project whose activation activateControlPlan is certain to refuse as a
 * weakening of another profile's active plan: the one state of that item an owner acknowledges (src/a4/spec/adapt.ts).
 */
export const PLAN_ACTIVATION_DEFERRED = "PLAN_ACTIVATION_DEFERRED";

/**
 * Whether an owner acknowledgement counts for `candidate` as evaluated now (and may be recorded): a WAITING item of
 * ACKNOWLEDGEABLE_ITEMS, except `plan_unresolved` while the project is regulated (it activates only a ready plan) and
 * `plan_activated` in any state but PLAN_ACTIVATION_DEFERRED while mandatory (from Review on: every earlier step records
 * a new revision, and an acknowledgement counts only on its own). Activate's two that the deployment approval reads count
 * from Review on too: `regulatory_sources_status` at Activate (D-21; Adapt carries its own), and `deployment.amc_check`
 * only once it names a receipt (one recorded with none would never match the receipt the approval binds). The evaluator
 * and acknowledgeItem both decide by it, at the stage evaluated.
 */
export function acknowledgeable(candidate: Pick<A4ReadinessItem, "id" | "status" | "reasonCodes" | "mandatory">, regulated: boolean, stage?: A4Stage): boolean {
  return candidate.status === "WAITING" && ACKNOWLEDGEABLE_ITEMS.includes(candidate.id) && !(regulated && candidate.id === "plan_unresolved")
    && (candidate.id !== "plan_activated" || (candidate.mandatory && candidate.reasonCodes.includes(PLAN_ACTIVATION_DEFERRED)))
    && (candidate.id !== "regulatory_sources_status" || stage !== "activate" || candidate.mandatory)
    && (candidate.id !== "deployment.amc_check" || (candidate.mandatory && candidate.reasonCodes.some((code) => code.startsWith("RECEIPT:"))));
}
/** Decided by this gate's own votes; never bound (design §7 item 7), so a first APPROVE never stales the second. */
const GATE_DERIVED = new Set(["gate.direction", "gate.completion", "gate.required_reviews", "approvals.fresh", "sod"]);
const EXPIRING_GUARD_MS = 60_000;

/** The rows one evaluation reads; loaded by the caller (inside the write transaction for writes). */
export interface A4ReadinessState {
  readonly project: A4ProjectRow;
  readonly chain: readonly A4ChainLink[];
  readonly members: readonly A4Member[];
  readonly revisions: readonly A4RevisionRow[];
  readonly gates: readonly A4GateRow[];
  readonly decisions: readonly A4DecisionRow[];
  /** Every chain-named ref, resolved at load: tier recomputed, lane re-derived (src/a4/a4Evidence.ts). */
  readonly refs: readonly (A4ResolvedRef & { readonly revisionNo: number })[];
  readonly effects: readonly A4EffectRow[]; readonly practice?: boolean; // a4Schema.practiceNow and still one person (a4Identity.onePersonSince); absent reads false
}
/** Live facts the caller gathered (a4Gates.collectFacts); null = could not be read. */
export interface A4LiveFacts {
  readonly activeLocal: string[] | null;
  /** The ACTIVE local users holding the workspace role OWNER, by user id (implicit project owners); null when unreadable, absent when not read. */
  readonly localOwners?: readonly string[] | null;
  /** From the same verified read as activeLocal. Never returned as part of the readiness response. */
  readonly localRoles?: ReadonlyMap<string, readonly UserRole[]> | null;
  readonly hostPrincipals: number | null;
  readonly hostedRouter: boolean;
  readonly hostMode: boolean;
  readonly freeze: { readonly active: boolean; readonly incidentIds: string[] } | null;
  readonly readOnly: boolean | null;
  readonly storageHold?: { reason: import("./a4Store.js").A4StorageHold; nativeBuild: boolean };
  readonly approvalPolicy: "valid" | "missing" | "unsigned";
  readonly vaultUnlocked: boolean | null;
  readonly signingRoute: "vault" | "notary" | null;
  readonly notaryReachable: boolean | null;
  /** `report` is verifyA4Chain's full report (GET, complete, verify); incremental writes carry none. */
  readonly integrity: { readonly valid: boolean; readonly problems: readonly string[]; readonly report?: VerifierReportV1 | null };
  /** Slots of the head revision whose live recomputation differs; null when they could not be recomputed. */
  readonly driftedSlots: readonly string[] | null;
  /** users.yaml records (any status) created since the project's CREATED transition; null when unreadable. */
  readonly usersAddedSinceCreated: number | null;
  /** WORKSPACE_ROUTER session records (any state) issued since the project's CREATED transition; null when unreadable. */
  readonly hostSessionsSinceCreated: number | null;
  /** Running effect attempts whose owner is lost under the sweeper's liveness rule (a4Gates.effectOwnerLost). */
  readonly lostEffects: readonly string[];
  /** The agent's outcome_unknown executions blocking its journaled calls (read at Assemble only); null when unread or unreadable. */
  readonly blockingExecutions: readonly string[] | null;
  /** Resolutions the journal settled under this project's request that the project never recorded, `<execution>:<request>` (Assemble only); null when unread or unreadable. */
  readonly unrecordedResolutions: readonly string[] | null;
  /** The engine status of the effect gates' requests and the open executions' resolution requests, by request id (read at Assemble only); null when unread. */
  readonly engineRequests: Readonly<Record<string, string>> | null;
  /**
   * Adapt's signed control results rechecked by controlResultsNow. Null when Review recorded none, absent when unread.
   */
  readonly controlResults?: { readonly status: "verified" | "not_evaluated" | "failed"; readonly reason: string | null } | null;
  /** P2-36: the A4 and action tables the ledger backend does not carry (a4LedgerBackend.ts); absent or empty when it carries them. */
  readonly ledgerBackendGap?: readonly string[];
  /** Adapt only: the workspace's session store backend (a JSONL store cannot record the context probe); absent when not read. */
  readonly sessionStore?: "sqlite" | "jsonl" | "postgres";
  /** Adapt only: P2-26's regime retention floor for logs (`floor: null` when no regime sets one); null when the plan cannot be read. */
  readonly retentionFloor?: { readonly floor: { readonly days: number; readonly regimeIds: readonly string[] } | null } | null;
  readonly deploymentAssuranceIssue?: "ASSURANCE_POLICY_UNAVAILABLE" | "ASSURANCE_EVIDENCE_UNAVAILABLE" | "ASSURANCE_THRESHOLD_FAILED";
  /** Activate only: who signs A4_PACKAGE (null: the trust config does not verify); absent when not read. */
  readonly packageSigningRoute?: "vault" | "notary" | null;
  /** Activate only: each release's transparency entry in the log now (release id → entry hash, null for none); null when the log does not read. */
  readonly packageTransparency?: Readonly<Record<string, string | null>> | null;
  /**
   * Activate only: whether the verified active plan's identity-binding requires a principal (planRequiresPrincipal,
   * L0-IDN-01; a plan that does not verify reads true), so the release's leases must name an active users.yaml user (P1-78).
   */
  readonly leasePrincipalRequired?: boolean;
  /**
   * Activate only: how many active users.yaml users hold the workspace role OWNER, the role the release and the
   * production-lease effects take (null: users.yaml does not read); absent when not read.
   */
  readonly activeLocalOwners?: number | null;
}
export interface A4ReadinessQuery {
  readonly stage: A4Stage;
  readonly principal: A4Principal | null;
  readonly policy: ApprovalPolicy;
  readonly gatePolicy: A4GatePolicyV1;
  readonly floor: ApprovalA4Floor;
  readonly now: number;
  readonly live: A4LiveFacts;
}

/**
 * Stage lanes (P1-59…P1-62) append their item builders here through `register(registry)` in src/a4/stages/*.ts, which
 * src/a4/a4Stages.ts runs before the first evaluation (a4Gates.evaluateFor); governance items are built below.
 */
export const STAGE_ITEMS: Record<A4Stage, Array<(state: A4ReadinessState, query: A4ReadinessQuery) => A4ReadinessItem[]>> = {
  aspire: [], assemble: [], adapt: [], activate: []
};
/**
 * The lifecycle bridge (design §7 item 9): the only controls A4 evidence may satisfy, and what satisfies each. Every
 * other control stays not_evaluated. `a4Lifecycle.advance` (P1-62) computes `controlsSatisfied` from this table only.
 */
export const LIFECYCLE_BRIDGE: ReadonlyArray<{ readonly target: "testing" | "staging" | "production"; readonly controlId: string; readonly satisfiedBy: string }> = [
  { target: "testing", controlId: "owner_charter_defined", satisfiedBy: "Aspire completion gate consumed" },
  { target: "testing", controlId: "unit_tests_passing", satisfiedBy: "executed_test validation result, every check passed, non-stub provider" },
  { target: "testing", controlId: "risk_assessment_documented", satisfiedBy: "brief revision with a populated misuse/failure-modes section" },
  { target: "staging", controlId: "integration_tests_passing", satisfiedBy: "executed_test result crossing a component boundary, non-stub provider" },
  { target: "staging", controlId: "security_review_signed", satisfiedBy: "review_record entry satisfied by an admitted external record" },
  { target: "staging", controlId: "deployment_plan_approved", satisfiedBy: "Activate direction gate (release approval) consumed" },
  { target: "production", controlId: "assurance_pack_passing", satisfiedBy: "assurance run artifact with a non-inconclusive VALID result" },
  { target: "production", controlId: "rollback_plan_validated", satisfiedBy: "rollback drill receipt plus a staging rollback row with amc_check_status passed" },
  { target: "production", controlId: "monitoring_slo_enabled", satisfiedBy: "monitor ref carrying an SLO measurement of this agent since its deploy receipt (the SLO report labels no agent yet)" },
  { target: "production", controlId: "operator_handoff_acknowledged", satisfiedBy: "OWNER deployment approval with a deploy row whose amc_check_status is passed" }
];

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};
const gateRequestOf = (row: A4GateRow): ApprovalRequestRecord => approvalRequestSchema.parse(JSON.parse(row.request_json));
const decisionRecordOf = (row: A4DecisionRow): ApprovalDecisionRecord | null => {
  const parsed = approvalDecisionSchema.safeParse(parseJson(row.decision_json));
  return parsed.success ? parsed.data : null;
};

export interface A4GateStatus {
  readonly row: A4GateRow;
  readonly request: ApprovalRequestRecord;
  readonly requestedSeq: number;
  readonly status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED" | "CONSUMED" | "STALE" | "CHANGES_REQUESTED";
  readonly supersededBy: A4ChainLink | null;
  /** Decisions that count: bound to this gate's binding digest (a digest-less decision counts for nothing, design §6.4). */
  readonly counted: readonly A4DecisionRow[];
  readonly approvals: number;
  readonly required: number;
}

/**
 * One gate's state from the chain and its decisions; the inner quorum EXPIRED surfaces as the gate's status. An open gate
 * that a later request of the same gate (stage, kind, revision) replaced is superseded by that GATE_REQUESTED and reads
 * STALE for good: requestGate replaces an open gate only once its bound readiness moved, and readiness moving back must
 * not revive it beside its replacement (one live gate per stage, kind and revision, the one readiness shows).
 */
export function gateStatus(state: A4ReadinessState, row: A4GateRow, policy: ApprovalPolicy, now: number): A4GateStatus {
  const request = gateRequestOf(row);
  const requestedSeq = state.chain.find((link) => link.kind === "GATE_REQUESTED" && link.body.gateId === row.gate_id)?.seq ?? Number.MAX_SAFE_INTEGER;
  const superseding = gateSupersededBy(state.chain, { gateId: row.gate_id, revisionNo: row.revision_no, requestedSeq,
    stage: row.stage, boundItemIds: storedBoundItems(row.bound_items_json) });
  const counted = state.decisions.filter((decision) => decision.gate_id === row.gate_id && decision.request_digest === row.binding_digest
    && decisionRecordOf(decision)?.requestDigestSha256 === row.binding_digest);
  const quorum = evaluateApprovalQuorum({ request, decisions: counted.map((decision) => decisionRecordOf(decision)!), policy, now });
  const sameGate = new Set(state.gates.filter((other) => other.stage === row.stage && other.gate === row.gate && other.revision_no === row.revision_no)
    .map((other) => other.gate_id));
  // Only an open status is replaced: DENIED (terminal for the revision), EXPIRED and CONSUMED read as they are.
  const replacedBy = superseding === null && (quorum.status === "PENDING" || quorum.status === "QUORUM_MET")
    ? state.chain.find((link) => link.kind === "GATE_REQUESTED" && link.seq > requestedSeq && sameGate.has(String(link.body.gateId))) ?? null : null;
  const supersededBy = superseding ?? replacedBy;
  const status = supersededBy === null ? (["PENDING", "QUORUM_MET", "DENIED", "EXPIRED"].includes(quorum.status) ? quorum.status : "STALE")
    : supersededBy.kind === "GATE_CONSUMED" ? "CONSUMED" : supersededBy.kind === "CHANGES_REQUESTED" ? "CHANGES_REQUESTED" : "STALE";
  return { row, request, requestedSeq, status: status as A4GateStatus["status"], supersededBy, counted, approvals: quorum.received, required: quorum.required };
}

/**
 * The `requiredReviews` entries of the rule in force when the gate was requested that it does not satisfy yet (design
 * §6.3): a `role_vote` by a counted APPROVE whose recorded roles hold that role (an acknowledgement, never a review); a
 * `review_record` by a verified-lane ref on the gate's revision (an admitted external record, re-admitted at every read).
 */
export function pendingReviews(state: A4ReadinessState, gate: A4GateStatus): A4RequiredReview[] {
  const key = gate.row.gate === "policy" ? "policy" : `${gate.row.stage}.${gate.row.gate}` as `${A4Stage}.${"direction" | "completion"}`;
  const rule = gatePolicyOf(state.chain.filter((link) => link.seq < gate.requestedSeq)).gates[key];
  const roles = gate.counted.map(decisionRecordOf).flatMap((record) => record?.decision === "APPROVE_EXECUTE" ? record.roles : []);
  const reviewed = state.refs.some((ref) => ref.revisionNo === gate.row.revision_no && ref.lane === "verified");
  return rule.requiredReviews.filter((entry) => entry.kind === "role_vote" ? entry.role === undefined || !roles.includes(entry.role) : !reviewed);
}

/** The newest gate of a kind at a stage (side rows arrive in chain order). */
export const latestGate = (state: A4ReadinessState, stage: string, gate: string): A4GateRow | null =>
  state.gates.filter((row) => row.stage === stage && row.gate === gate).at(-1) ?? null;
const latestRevision = (state: A4ReadinessState, stage: A4Stage): A4RevisionRow | null =>
  state.revisions.filter((revision) => revision.stage === stage).at(-1) ?? null;

/**
 * The brief's risk tier from the newest Aspire revision (`riskTier`, `brief.riskTier`); null when none states one, when
 * one is not a string, or when the two disagree (fail closed: neither may hide the other).
 */
export function riskTierOf(state: A4ReadinessState): string | null {
  const brief = latestRevision(state, "aspire");
  const spec = brief ? parseJson(brief.spec_json) as { riskTier?: unknown; brief?: { riskTier?: unknown } } | null : null;
  const declared = [spec?.riskTier, spec?.brief?.riskTier].filter((tier) => tier !== undefined);
  const tier = declared[0];
  return typeof tier === "string" && declared.every((other) => other === tier) ? tier : null;
}

/** Risk tiers by rank, in every spelling A4 meets (C-25); a tier not listed ranks as high (unknown risk is not low risk). */
export const TIER_RANK: Readonly<Record<string, number>> = { low: 0, med: 1, medium: 1, high: 2, critical: 3 };
/** Adapt's plan activation (src/a4/stages/adapt.ts): its finish makes the project regulated (isRegulated). */
const ACTIVATE_PLAN_EFFECT = "a4.adapt.activate_plan";

/**
 * D-21 default, re-evaluated per decision: the workspace `a4.regulated` floor, a brief risk tier other than low or
 * medium (an unstated, unknown or differently spelled tier counts: unknown risk is not low risk, as engineRiskTier maps
 * it to high), a brief tier below the agent's own tier before it (`brief.priorRiskTier`, recorded by Aspire's Propose:
 * a lowering is decided under the rules of the tier it lowers), or an active compiled plan: any active plan makes the
 * workspace regulated, so a revision of any stage that records the plan journal's head (every revision binds that slot)
 * counts, and so does this project's own activation (EFFECT_FINISHED of Adapt's a4.adapt.activate_plan), whose Adapt
 * revisions all predate it. A plan is never deactivated, so once either holds it holds for good.
 */
export function isRegulated(state: A4ReadinessState, floor: ApprovalA4Floor): boolean {
  if (floor.regulated === true) return true;
  const tier = riskTierOf(state);
  if (tier !== "low" && tier !== "med" && tier !== "medium" && state.practice !== true) return true; // a practice project, still one person: a4Gates.stateOf
  const brief = latestRevision(state, "aspire");
  const prior = brief ? (parseJson(brief.spec_json) as { brief?: { priorRiskTier?: unknown } } | null)?.brief?.priorRiskTier : undefined;
  if (prior !== undefined && prior !== null && (typeof prior !== "string" || (TIER_RANK[prior] ?? 2) > (TIER_RANK[tier ?? ""] ?? 2))) return true;
  if (state.chain.some((link) => link.kind === "EFFECT_FINISHED" && link.body.effect === ACTIVATE_PLAN_EFFECT)) return true;
  return state.revisions.some((revision) => {
    const digests = parseJson(revision.resource_digests_json) as { plan?: { journalEntrySha256?: unknown } } | null;
    return typeof digests?.plan?.journalEntrySha256 === "string";
  });
}

/**
 * The single-user facts of design §5.3, derived now for `principal`; recorded on CREATED and on every decision row. A
 * user added, or a host session issued, since the project was created ratchets too (null: unreadable, which is not
 * "none"), so an add and a revoke, or a host sign-in that expires, with no A4 write between them gain nothing.
 */
export function selfApprovalFacts(state: A4ReadinessState, query: A4ReadinessQuery, principal: A4Principal | null) {
  const regulated = isRegulated(state, query.floor);
  const ratcheted = ratchetedFromChain(state.chain) || query.live.usersAddedSinceCreated !== 0 || query.live.hostSessionsSinceCreated !== 0;
  const { activeLocal, hostPrincipals, hostedRouter } = query.live;
  const selfApprovalAllowed = deriveSelfApprovalAllowed({ activeLocal, hostPrincipals, hostedRouter, regulated,
    workspaceFloor: query.floor.allowSelfApproval, ratcheted, decidingPrincipal: principal });
  return { activeUserCount: activeLocal?.length ?? null, hostPrincipals, hostedRouter, ratcheted, regulated, selfApprovalAllowed };
}

/** sha256 over exactly `ids`, in that order; an id with no item binds as NOT_EVALUATED (design §7 item 7). */
export function readinessBindingDigest(items: readonly A4ReadinessItem[], ids: readonly string[]): string {
  return sha256Hex(canonicalize(ids.map((id) => {
    const item = items.find((candidate) => candidate.id === id);
    return item ? { id, status: item.status, reasonCodes: item.reasonCodes, acknowledged: item.acknowledged,
      evidence: item.evidence.map((ref) => ref.sha256), dimensions: item.claim?.statusDimensions ?? null } : { id, status: "NOT_EVALUATED", missing: true };
  })));
}

/**
 * An open gate whose bound items moved with no superseding transition (a trust-config switch between vault and notary
 * moves `signing.notary_route`): decide and complete refuse it (a4Gates.assertIntentUnchanged), so readiness reads it
 * STALE and requestGate may replace it.
 */
export const readinessMoved = (items: readonly A4ReadinessItem[], gate: A4GateStatus): boolean =>
  (gate.status === "PENDING" || gate.status === "QUORUM_MET")
  && readinessBindingDigest(items, (parseJson(gate.row.bound_items_json) as string[] | null) ?? []) !== gate.row.readiness_sha256;

const METHODS = new Set<ClaimMethod>(["synthetic", "numeric_self_answer", "keyword_match", "unkeyed_checksum", "path_presence",
  "runtime_observation", "executed_test", "human_review"]);
const TIERS = new Set<string>(["OBSERVED", "OBSERVED_HARDENED", "ATTESTED", "SELF_REPORTED", "UNVERIFIED"]);

/**
 * A resolved ref's envelope, through the eligibility service: the method is the referenced row's, and so is the tier
 * only on a lane the ref earned at this read (observed or verified). A ref resolveRefs downgraded (dangling, unsigned) or
 * stored as self_reported never lends its row's OBSERVED tier to the claim.
 */
function refEnvelope(ref: A4ResolvedRef, regulated: boolean, now: number): ClaimEnvelope {
  const method: ClaimMethod = ref.claimKind === "synthetic_example" ? "synthetic"
    : ref.method !== null && METHODS.has(ref.method as ClaimMethod) ? ref.method as ClaimMethod : "human_review";
  const earned = ref.lane === "observed" || ref.lane === "verified";
  return evaluateClaimEligibility({
    producer: `a4-ref:${ref.refKind}:${ref.refId}`, method, regulated, proposed: { result: "not_evaluated", level: null },
    evidence: { eventCount: ref.status === "dangling" ? 0 : 1,
      tiers: [(earned && ref.trustTier !== null && TIERS.has(ref.trustTier) ? ref.trustTier : "UNVERIFIED") as ClaimEvidenceTier],
      newestTs: null, boundToControl: true, sameScope: true, contradictory: false,
      signatureValid: ref.status === "unsigned" ? false : ref.status === "dangling" ? null : true, issuerPinned: ref.lane === "verified" ? true : null },
    evidenceRefs: [ref.sha256], review: ref.lane === "verified" ? { state: "approved", independent: true } : undefined, now
  });
}

/** A gate decision's own envelope: always self_reported (review.independent = false, REVIEW_NOT_INDEPENDENT). */
function decisionEnvelope(decision: A4DecisionRow, regulated: boolean, now: number): ClaimEnvelope {
  const record = decisionRecordOf(decision);
  return evaluateClaimEligibility({
    producer: `a4-decision:${decision.decision_id}`, method: "human_review", regulated, proposed: { result: "not_evaluated", level: null },
    evidence: { eventCount: 1, tiers: ["SELF_REPORTED"], newestTs: decision.ts, boundToControl: true, sameScope: true, contradictory: false,
      signatureValid: null, issuerPinned: null },
    evidenceRefs: [decision.decision_id], review: { state: record?.decision === "DENY" ? "rejected" : "approved", independent: false }, now
  });
}

type ItemFields = Partial<Omit<A4ReadinessItem, "id" | "status">>;
/**
 * The item builders of one readiness section: `item` (every field not given is its empty default, the item mandatory)
 * and `waiting`, a WAITING item with evidence missing under `codes`. Each stage's spec module takes the pair for its section.
 */
export function readinessItemBuilders(section: A4ReadinessItem["section"]) {
  const item = (id: string, status: A4ReadinessItem["status"], fields: ItemFields = {}): A4ReadinessItem => ({
    id, status, kind: null, reasonCodes: [], section, evidence: [], claim: null, report: null, acknowledged: null,
    nextAction: null, mandatory: true, bound: false, ...fields
  } as A4ReadinessItem);
  const waiting = (id: string, codes: string[], fields: ItemFields = {}): A4ReadinessItem => item(id, "WAITING", { kind: "evidence_missing", reasonCodes: codes, ...fields });
  return { item, waiting };
}
const { item } = readinessItemBuilders("governance");

/**
 * A-3: a Propose item's next action. Before Explain the step's own action leads (the evaluator's fallback), so the guide
 * never names a Propose the routes refuse; past it a new proposal needs a new revision.
 */
export function proposeNextAction(state: A4ReadinessState, stage: A4Stage, label: string): A4ReadinessItem["nextAction"] {
  if (state.project.stage !== stage) return null;
  const at = A4_STEPS.indexOf(state.project.step), explained = A4_STEPS.indexOf("explained");
  return at === explained ? { label } : at > explained ? { label: REDO_PROPOSAL } : null;
}
function projectDeciders(state: A4ReadinessState): Set<string> {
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
}): { eligible: number | null; missingRoleVotes: UserRole[] } {
  const { excluded, rolesAllowed, requiredReviews, gate, regulated } = options;
  // A regulated project needs explicit members. The local check cannot speak for host sessions on other projects.
  const candidates = regulated ? projectDeciders(state) : localDeciders(state, live);
  // A request that already has a host vote stays bound to that source even after the host session ends.
  if (!candidates || !live.localRoles || gate?.counted.some((row) => row.auth_source !== "LOCAL_USER"))
    return { eligible: null, missingRoleVotes: [] };
  const missing = new Set<UserRole>();
  for (const review of requiredReviews) if (review.kind === "role_vote" && review.role) missing.add(review.role);
  const voted = new Set(gate ? state.decisions.filter((decision) => decision.gate_id === gate.row.gate_id).map((decision) => decision.approver_key) : []);
  const permitted: readonly string[] = ROLE_CLASSES.approver[1];
  let eligible = gate?.approvals ?? 0;
  for (const key of candidates) {
    if (excluded.has(key) || voted.has(key)) continue;
    const roles = live.localRoles.get(key);
    if (!roles?.some((role) => permitted.includes(role)) || !roles.some((role) => rolesAllowed.includes(role))) continue;
    eligible++;
    for (const role of roles) missing.delete(role);
  }
  return { eligible, missingRoleVotes: [...missing] };
}

/**
 * Whether the one ACTIVE local user self-approves (design §5.3; a stage gate's exclusions then do not bar them), regulated status
 * aside: a regulated project (an unstated risk tier too) has SOD_VIOLATION, and adding a user before the tier is stated ends self-approval.
 */
function soloSelfApproval(state: A4ReadinessState, query: A4ReadinessQuery): boolean {
  const { activeLocal, hostPrincipals, hostedRouter } = query.live;
  const only = activeLocal?.length === 1 ? { authSource: "LOCAL_USER", userId: activeLocal[0]! } as A4Principal : null;
  return only !== null && deriveSelfApprovalAllowed({ activeLocal, hostPrincipals, hostedRouter, regulated: false, workspaceFloor: query.floor.allowSelfApproval,
    ratcheted: selfApprovalFacts(state, query, only).ratcheted, decidingPrincipal: only });
}
const QUORUM_UNREACHABLE = "QUORUM_UNREACHABLE"; // A-5's warning: progress never refuses on it (allowedFor)
const unread = (id: string, reason: string, mandatory = true): A4ReadinessItem =>
  item(id, "NOT_EVALUATED", { kind: "source_unavailable", reasonCodes: [reason], mandatory });

const GATE_ITEM_STATUS: Record<A4GateStatus["status"], [A4ReadinessItem["status"], string | null, BlockerKind | null]> = {
  PENDING: ["WAITING", "GATE_PENDING", "review_pending"], QUORUM_MET: ["READY", null, null], CONSUMED: ["COMPLETE", null, null],
  DENIED: ["BLOCKED", "GATE_DENIED", "review_pending"], EXPIRED: ["WAITING", "GATE_EXPIRED", "review_pending"],
  STALE: ["WAITING", "GATE_STALE", "evidence_stale"], CHANGES_REQUESTED: ["WAITING", "GATE_CHANGES_REQUESTED", "review_pending"]
};

/** Governance items present at every stage (design §7 item 11), plus the gate-derived ones for this stage's open gates. */
function governanceItems(state: A4ReadinessState, query: A4ReadinessQuery, gates: { direction: A4GateStatus | null; completion: A4GateStatus | null },
  regulated: boolean): A4ReadinessItem[] {
  const { live, now } = query;
  const owners = state.members.filter((member) => member.roles.includes("owner"));
  const approvers = state.members.filter((member) => member.roles.includes("approver") || member.roles.includes("owner"));
  const deciders = localDeciders(state, live), solo = soloSelfApproval(state, query);
  const items: A4ReadinessItem[] = [
    owners.length > 0 ? item("members.present", "READY") : item("members.present", "BLOCKED", { kind: "evidence_missing", reasonCodes: ["NO_OWNER"] }),
    live.activeLocal === null || live.hostPrincipals === null ? unread("members.candidates", "MEMBER_CANDIDATES_LIMITED", false)
      : deciders !== null && deciders.size < 2 && !solo ? item("members.candidates", "WAITING", { kind: "evidence_missing", mandatory: false,
        nextAction: addApprovers(state.project.project_id, "Add approvers as project members before requesting a gate (adding a member supersedes open gates, which are then requested again)"),
        reasonCodes: ["NO_SECOND_APPROVER"] })
        : item("members.candidates", "READY", { reasonCodes: live.hostMode ? ["MEMBER_CANDIDATES_LIMITED"] : [], mandatory: false }),
    live.vaultUnlocked === null ? unread("signing.available", "VAULT_LOCKED")
      : item("signing.available", live.vaultUnlocked ? "READY" : "WAITING", live.vaultUnlocked ? {} : { kind: "source_unavailable", reasonCodes: ["VAULT_LOCKED"] }),
    // At Activate the route of each kind A4 signs is named: A4_RECORD (every record) and A4_PACKAGE (the package manifest).
    live.signingRoute === null || live.packageSigningRoute === null ? item("signing.notary_route", "BLOCKED", { kind: "evidence_untrusted", reasonCodes: ["CONFIG_UNTRUSTED"] })
      : item("signing.notary_route", "READY", { reasonCodes: [...(live.signingRoute === "vault" ? ["NOTARY_ROUTE_VAULT"] : []),
        ...(live.packageSigningRoute === undefined ? [] : [`A4_RECORD:${live.signingRoute}`, `A4_PACKAGE:${live.packageSigningRoute}`])] }),
    live.signingRoute === "notary" && live.notaryReachable === false
      ? item("signing.notary_reachable", "WAITING", { kind: "source_unavailable", reasonCodes: ["NOTARY_UNREACHABLE"] }) : item("signing.notary_reachable", "READY"),
    // Integrity of bytes, checked against this workspace's own keys: a self-check, never anchored, never a claim.
    // Listed only when the backend drops A4 state (P2-36), so readiness reads exactly as before on every other backend.
    ...(live.ledgerBackendGap?.length ? [item("store.ledger_backend", "BLOCKED", { kind: "source_unavailable", reasonCodes: ["LEDGER_BACKEND_INCOMPLETE",
      ...live.ledgerBackendGap.slice(0, 8).map((table) => `NOT_MIRRORED:${table}`)], nextAction: { label: "Keep this workspace on the SQLite ledger until the Postgres mirror declares A4's tables" } })] : []),
    item("store.integrity", live.integrity.valid ? "READY" : "BLOCKED", { section: "integrity", report: live.integrity.report ?? null,
      reasonCodes: live.integrity.valid ? ["SELF_CHECK", "UNANCHORED"] : ["A4_INTEGRITY_FAILED", ...live.integrity.problems.slice(0, 8)] }),
    live.approvalPolicy === "valid" ? item("approvals.policy_signed", "READY") : item("approvals.policy_signed", "BLOCKED", {
      kind: "evidence_missing", reasonCodes: [live.approvalPolicy === "missing" ? "APPROVAL_POLICY_MISSING" : "APPROVAL_POLICY_UNSIGNED"],
      nextAction: { label: "Create and sign the workspace approval policy", command: "amc policy approval init" } }),
    gatePolicyFloorViolations(query.gatePolicy, query.floor).length > 0
      ? item("gate.policy_floor", "BLOCKED", { kind: "evidence_untrusted", reasonCodes: ["GATE_POLICY_BELOW_FLOOR"] }) : item("gate.policy_floor", "READY"),
    live.freeze === null ? unread("hold.none", "FREEZE_ACTIVE")
      : live.freeze.active ? item("hold.none", "BLOCKED", { kind: "hold", reasonCodes: ["FREEZE_ACTIVE", ...live.freeze.incidentIds] })
        : state.project.hold === 1 ? item("hold.none", "WAITING", { kind: "hold", reasonCodes: ["ON_HOLD"] }) : item("hold.none", "READY"),
    state.members.some((member) => member.authSource === "WORKSPACE_ROUTER")
      ? item("identity.check", "WAITING", { kind: "source_unavailable", reasonCodes: ["IDENTITY_CHECK_LIMITED"], mandatory: false }) : item("identity.check", "READY"),
    effectsItem(state, live.lostEffects),
    live.driftedSlots === null ? unread("resources.current", "RESOURCE_MISSING")
      : live.driftedSlots.length > 0 ? item("resources.current", "BLOCKED", { kind: "scope_changed", reasonCodes: ["RESOURCE_DRIFTED", ...live.driftedSlots] })
        : item("resources.current", "READY"),
    // A regulated project refuses WORKSPACE_ROUTER decisions until P2-33 (recordDecision, verifyAndConsumeEffect), so every
    // quorum it can count is LOCAL_USER keys, whoever the members are. Derive it from the counted quorum once that lifts.
    regulated && approvers.length > 0
      ? item("sod.self_provisioned", "WAITING", { kind: "review_pending", reasonCodes: ["SOD_DEGRADED_SELF_PROVISIONED", "REVIEW_NOT_INDEPENDENT", // alone: a4Words names the way out
        ...(deciders !== null && deciders.size < 2 ? ["NO_SECOND_APPROVER"] : [])] })
      : item("sod.self_provisioned", "READY", { mandatory: regulated })
  ];
  for (const kind of ["direction", "completion"] as const) {
    const gate = gates[kind];
    const [status, reason, blocker] = gate ? GATE_ITEM_STATUS[gate.status] : ["WAITING", "GATE_PENDING", "review_pending"] as const;
    const expiring = gate?.status === "PENDING" && now >= gate.row.expires_ts - EXPIRING_GUARD_MS;
    items.push(item(`gate.${kind}`, status, { kind: blocker, reasonCodes: [reason, expiring ? "GATE_EXPIRING" : null].filter((code): code is string => code !== null) }));
  }
  const open = [gates.direction, gates.completion].filter((gate): gate is A4GateStatus => gate !== null && (gate.status === "PENDING" || gate.status === "QUORUM_MET"));
  const pending = open.flatMap((gate) => pendingReviews(state, gate));
  items.push(pending.length > 0 ? item("gate.required_reviews", "WAITING", { kind: "review_pending",
    reasonCodes: ["REQUIRED_REVIEW_PENDING", ...pending.map((entry) => entry.role === undefined ? entry.kind : `${entry.kind}:${entry.role}`)],
    nextAction: { label: `Required on this gate: ${pending.map((entry) => entry.label).join("; ")}` } }) : item("gate.required_reviews", "READY"));
  const stale = open.some((gate) => gate.counted.length < state.decisions.filter((decision) => decision.gate_id === gate.row.gate_id).length);
  items.push(stale ? item("approvals.fresh", "WAITING", { kind: "evidence_stale", reasonCodes: ["GATE_STALE"], mandatory: false }) : item("approvals.fresh", "READY", { mandatory: false }));
  items.push(sodItem(state, open, regulated, live, solo));
  if (query.stage === "activate") items.push(lineageItem(state, query, regulated));
  return items;
}

const EFFECT_KINDS = new Set(["EFFECT_STARTED", "EFFECT_FINISHED", "EFFECT_FAILED"]);
/**
 * The stages a REOPEN or TUNE (back to its target and later) or a REVISION (its own stage) sends back through their gates;
 * null for any other link. Readiness clears a settled effect outcome on it, and retry, re-open and re-run refuse with it.
 */
export function redoneStages(link: A4ChainLink): ((stage: unknown) => boolean) | null {
  if (link.kind === "REVISION") return (stage) => stage === link.body.stage;
  if (link.kind !== "REOPEN" && link.kind !== "TUNE") return null;
  const to = A4_STAGES.indexOf((link.body.headAfter as { stage?: unknown } | undefined)?.stage as A4Stage);
  return (stage) => to >= 0 && A4_STAGES.indexOf(stage as A4Stage) >= to;
}

/**
 * A failed effect blocks until it is retried or re-run, or its stage is redone; a running one keeps the project waiting
 * (BUILD_RUNNING). A later REOPEN or TUNE back to the effect's stage or earlier, or a new revision of that stage, clears
 * a settled outcome: that stage's gates, and so its effect, must complete again (design §6.5: a second failure requires
 * a new revision). One that lands while the attempt runs clears its outcome once it settles, as retry refuses it
 * (a4Effects.assertNotRedone). A revision of a later stage clears nothing, and a running attempt is never cleared. A
 * running attempt whose owner is lost is BLOCKED (PROCESS_LOST) with retry as the next action: retry settles it first,
 * since nothing else runs the sweeper. Both name the attempt (`ATTEMPT:<id>`, which Studio's Retry sends) and the retry
 * route; a failure also names its recorded error's code (`EFFECT_ERROR:<code>`).
 */
function effectsItem(state: A4ReadinessState, lost: readonly string[]): A4ReadinessItem {
  const latest = new Map<string, A4ChainLink>();
  const redoneWhileRunning = new Set<unknown>();
  for (const link of state.chain) {
    const executionId = link.body.executionId;
    if (EFFECT_KINDS.has(link.kind) && typeof executionId === "string") {
      if (link.kind !== "EFFECT_STARTED" && redoneWhileRunning.has(link.body.effectId)) latest.delete(executionId);
      else if (latest.get(executionId)?.kind !== "EFFECT_FINISHED") latest.set(executionId, link);
      continue;
    }
    const redone = redoneStages(link);
    if (redone === null) continue;
    for (const [executionId, outcome] of latest) {
      if (!redone(outcome.body.stage)) continue;
      if (outcome.kind === "EFFECT_STARTED") redoneWhileRunning.add(outcome.body.effectId);
      else latest.delete(executionId);
    }
  }
  const states = [...latest.values()].map((link) => link.kind);
  // A rollback (src/a4/a4Rollback.ts, execution a4-rollback-<releaseId>) is run again by its own route, any number of times.
  const rollback = (link: A4ChainLink): boolean => link.body.effect === "a4.activate.rollback";
  const retry = (link: A4ChainLink) => rollback(link)
    ? `POST /api/v1/a4/projects/${state.project.project_id}/releases/${String(link.body.executionId).replace(/^a4-rollback-/, "")}/rollback`
    : `POST /api/v1/a4/projects/${state.project.project_id}/stages/${String(link.body.stage)}/effects/${String(link.body.effect)}/retry`;
  const failed = [...latest.values()].find((link) => link.kind === "EFFECT_FAILED");
  if (failed !== undefined) {
    const code = /^[A-Za-z][A-Za-z0-9_]{0,63}/.exec(String(failed.body.error ?? ""))?.[0] ?? "UNKNOWN";
    const second = !rollback(failed) && state.chain.filter((link) => link.kind === "EFFECT_FAILED" && link.body.executionId === failed.body.executionId).length >= 2;
    return item("effects.failed", "BLOCKED", { kind: "effect_failed", reasonCodes: ["EFFECT_FAILED", `EFFECT_ERROR:${code}`, `ATTEMPT:${String(failed.body.effectId)}`],
      nextAction: second ? { label: "A second failure needs a new revision of the stage: reopen it (design §6.5)" }
        : { label: `An owner retries attempt ${String(failed.body.effectId)} (recorded error ${code}; an effect that consumes its own grant is re-opened and completed instead)`,
          route: retry(failed) } });
  }
  const lostRun = [...latest.values()].find((link) => link.kind === "EFFECT_STARTED" && lost.includes(String(link.body.effectId)));
  if (lostRun !== undefined) {
    return item("effects.failed", "BLOCKED", { kind: "outcome_unknown", reasonCodes: ["PROCESS_LOST", `ATTEMPT:${String(lostRun.body.effectId)}`], nextAction: {
      label: "Retry the effect: the retry first settles the lost attempt as process_lost (an effect that consumes its own grant is then re-opened and completed)",
      route: retry(lostRun) } });
  }
  if (states.includes("EFFECT_STARTED")) return item("effects.failed", "WAITING", { kind: "outcome_unknown", reasonCodes: ["BUILD_RUNNING"] });
  return item("effects.failed", "READY");
}

/**
 * The gate-derived SoD view: a regulated gate that the member set cannot satisfy waits with SOD_VIOLATION (design §5.3). A-5:
 * A PENDING gate too few eligible people can approve or whose required role has no voter warns with QUORUM_UNREACHABLE.
 * This guidance never changes the decision rules or invalidates an existing approval (allowedFor).
 */
function sodItem(state: A4ReadinessState, open: readonly A4GateStatus[], regulated: boolean, live: A4LiveFacts, solo: boolean): A4ReadinessItem {
  const selfApproved = open.some((gate) => gate.counted.some((decision) => decision.self_approved === 1));
  for (const gate of open) {
    const excluded = new Set<string>(parseJson(gate.row.excluded_keys_json) as string[] ?? []);
    const shortOfMembers = regulated && [...projectDeciders(state)].filter((key) => !excluded.has(key)).length < gate.required;
    if (!shortOfMembers && gate.status !== "PENDING") continue;
    const { eligible, missingRoleVotes } = reviewerAvailability(state, live, {
      regulated, excluded: !regulated && solo ? new Set<string>() : excluded,
      gate, rolesAllowed: gate.request.rolesAllowed, requiredReviews: pendingReviews(state, gate)
    });
    // Structural separation of duties still holds. Only display counts when the live evidence supports them.
    if (!shortOfMembers && (eligible === null || (eligible >= gate.required && !missingRoleVotes.length))) continue;
    const counts = eligible === null ? [] : [`ELIGIBLE:${eligible}`, `REQUIRED:${gate.required}`];
    const need = shortOfMembers ? "Add an eligible reviewer to this project, then ask for approval again."
      : missingRoleVotes.length ? `This gate still needs a vote from ${missingRoleVotes.join(" and ")}.`
      : `This gate can reach ${eligible} of the ${gate.required} approvals it needs.`;
    return item("sod", "WAITING", { kind: "sod_violation",
      reasonCodes: [shortOfMembers ? "SOD_VIOLATION" : QUORUM_UNREACHABLE, ...counts, ...missingRoleVotes.map((role) => `ROLE_MISSING:${role}`)],
      nextAction: addApprovers(state.project.project_id, `${need} Check access in Users or add an eligible reviewer in Members. Adding someone cancels this request.`) });
  }
  return item("sod", "READY", { kind: selfApproved ? "self_approved" : null,
    reasonCodes: selfApproved ? ["SOD_DEGRADED_SINGLE_USER", "REVIEW_NOT_INDEPENDENT"] : ["REVIEW_NOT_INDEPENDENT"] });
}

/** Regulated only: a self-approved consumed gate in the lineage holds activate.direction until re-approved or acknowledged. */
function lineageItem(state: A4ReadinessState, query: A4ReadinessQuery, regulated: boolean): A4ReadinessItem {
  const latestConsumed = new Map<string, A4GateStatus>();
  for (const row of state.gates) {
    const status = gateStatus(state, row, query.policy, query.now);
    if (status.status === "CONSUMED") latestConsumed.set(`${row.stage}.${row.gate}`, status);
  }
  const selfApproved = [...latestConsumed.values()].some((gate) => gate.counted.some((decision) => decision.self_approved === 1));
  return regulated && selfApproved
    ? item("lineage.independent_approvals", "WAITING", { kind: "self_approved", reasonCodes: ["SOD_DEGRADED_SINGLE_USER"] })
    : item("lineage.independent_approvals", "READY", { mandatory: regulated });
}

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

/**
 * Per-principal permission map: role classes on live roles and membership, then the global and action-specific blockers.
 * `decide` covers approve and deny alike, so it carries every refusal recordDecision applies to both: the regulated
 * live-identity refusal and, for the stage's open gate, its own `rolesAllowed` (GATE_ROLE_NOT_ALLOWED, written as 403
 * PRINCIPAL_ROLE_INSUFFICIENT), a vote already cast (A4_DUPLICATE_DECISION) and the expiry guard (GATE_EXPIRING). It
 * leaves out the gate's SoD exclusions: an excluded requester, author or builder may still deny, and recordDecision
 * refuses their approval at write (400 SOD_VIOLATION; `selfApprovalAllowed` says whether self-approval is open).
 * A BLOCKED `lease.principal` is listed under `decide` but refuses an approval only: a DENY mints no lease, and on the
 * Activate completion gate it is what revokes the staging lease, so recordDecision lets it through.
 * At Activate under a plan that requires a principal, `progress` and `retryEffect` refuse a caller who is not an active
 * local users.yaml user (PRINCIPAL_UNRESOLVED, P1-78), since the effect they run mints a lease that must name them.
 */
function allowedFor(state: A4ReadinessState, query: A4ReadinessQuery, items: readonly A4ReadinessItem[],
  gates: { direction: A4GateStatus | null; completion: A4GateStatus | null }, regulated: boolean): A4ReadinessV1["allowed"] {
  const { principal, live } = query;
  const ids = (predicate: (candidate: A4ReadinessItem) => boolean): string[] => items.filter(predicate).map((candidate) => candidate.id);
  const nonGate = (candidate: A4ReadinessItem): boolean => candidate.mandatory && !GATE_DERIVED.has(candidate.id);
  const blocked = ids((candidate) => nonGate(candidate) && candidate.status === "BLOCKED");
  // Bound items that settle on their own, with no superseding transition (an effect finishing, the notary retry window):
  // a gate bound while they wait would go stale on every decision while still reading PENDING, so it waits for them.
  const transient = ids((candidate) => (candidate.id === "effects.failed" || candidate.id === "signing.notary_reachable") && candidate.status !== "READY");
  const gateList = [gates.direction, gates.completion];
  const pending = gateList.filter((gate): gate is A4GateStatus => gate?.status === "PENDING");
  const everyPending = (refuses: (gate: A4GateStatus) => boolean): boolean => pending.length > 0 && pending.every(refuses);
  // P1-78. Activate checks the local principal and current evidence before the gate or grant is consumed.
  const principalUnresolved = query.stage === "activate" && live.leasePrincipalRequired === true
    && (principal?.authSource !== "LOCAL_USER" || !(live.activeLocal ?? []).includes(principal.userId)) ? ["PRINCIPAL_UNRESOLVED"] : [];
  const deployChecks = query.stage === "activate" && live.deploymentAssuranceIssue ? ["ASSURANCE_REQUIRED", live.deploymentAssuranceIssue] : [];
  const specific: Partial<Record<A4Action, string[]>> = {
    release: deployChecks, rollback: deployChecks,
    // Acknowledge first: an acknowledgement recorded after the request supersedes the gate, so approvals would be asked for again.
    requestGate: [...blocked, ...transient, ...ids((candidate) => candidate.mandatory && candidate.acknowledged === null
      && acknowledgeable(candidate, regulated, query.stage))],
    decide: [
      ...(gateList.some((gate) => gate?.status === "PENDING") ? [] : ["GATE_NOT_OPEN"]),
      ...ids((candidate) => candidate.mandatory && candidate.bound && candidate.status === "NOT_EVALUATED"), ...blocked,
      ...ids((candidate) => (candidate.id === "signing.available" || candidate.id === "signing.notary_reachable") && candidate.status !== "READY"),
      // recordDecision's rule: a regulated project takes decisions from live-checked (users.yaml) identities only, until P2-33.
      ...(regulated && principal?.identityCheck !== "users_yaml" ? ["IDENTITY_CHECK_LIMITED"] : []),
      ...(everyPending((gate) => !principal?.roles.some((role) => gate.request.rolesAllowed.includes(role))) ? ["GATE_ROLE_NOT_ALLOWED"] : []),
      ...(everyPending((gate) => state.decisions.some((decision) => decision.gate_id === gate.row.gate_id && decision.approver_key === principal?.key))
        ? ["A4_DUPLICATE_DECISION"] : []),
      ...(everyPending((gate) => query.now >= gate.row.expires_ts - EXPIRING_GUARD_MS) ? ["GATE_EXPIRING"] : [])
    ],
    // An acknowledgement is recorded on the head revision and supersedes its gates, and readiness counts it at the
    // project's own stage: one at any other stage would not count there and would stale the current stage's gates.
    acknowledge: state.project.stage !== "retired" && query.stage !== state.project.stage ? ["A4_STEP_ORDER"] : [],
    // A retry that cannot sign fails at once and spends the attempt the stage has left before a new revision.
    retryEffect: [...ids((candidate) => (candidate.id === "signing.available" || candidate.id === "signing.notary_reachable") && candidate.status !== "READY"),
      ...principalUnresolved, ...deployChecks],
    progress: [...principalUnresolved, ...deployChecks,
      ...(gateList.some((gate) => gate?.status === "QUORUM_MET") ? [] : ["GATE_PENDING"]),
      // sod's A-5 quorum warning is advice: it never refuses (SOD_VIOLATION, the regulated view, does).
      ...ids((candidate) => (nonGate(candidate) || (candidate.id === "sod" && !candidate.reasonCodes.includes(QUORUM_UNREACHABLE))
        || candidate.id === "gate.required_reviews") && candidate.status !== "READY" && candidate.status !== "COMPLETE" && candidate.acknowledged === null)
    ]
  };
  return Object.fromEntries(A4_ACTIONS.map((action) => {
    const reasons = principal === null ? ["ADMIN_TOKEN_REFUSED"] : [
      ...roleRefusals(state, query.stage, action, principal),
      ...(live.integrity.valid ? [] : ["A4_INTEGRITY_FAILED"]),
      ...(state.project.stage === "retired" ? ["RETIRED"] : []),
      ...(live.readOnly === false ? [] : ["READ_ONLY_MODE"]),
      ...(live.storageHold ? [action === "build" && live.storageHold.nativeBuild ? "NATIVE_RESIDENCY_REFUSED" : live.storageHold.reason] : []),
      ...(live.freeze?.active === false ? [] : ["FREEZE_ACTIVE"]),
      ...(state.project.hold === 1 && action !== "resume" && action !== "addMember" ? ["ON_HOLD"] : []),
      ...(action === "resume" && state.project.hold !== 1 ? ["NOT_ON_HOLD"] : []),
      ...(specific[action] ?? [])
    ];
    return [action, { allowed: reasons.length === 0, reasonCodes: [...new Set(reasons)] }];
  }));
}

/**
 * The reason codes of an item that name a record (a deployment receipt, an AMC check): an acknowledgement is recorded
 * with them and counts only while the item names the same records, never for a receipt or check it never saw.
 */
export const acknowledgedRecords = (reasonCodes: readonly string[]): string[] => reasonCodes.filter((code) => /^(RECEIPT|CHECK):/.test(code)).sort();

/** The latest unexpired owner acknowledgement per item on the head revision (sod.self_provisioned, a workspace fact: any revision), with its records. */
function acknowledgements(state: A4ReadinessState, now: number): Map<string, { ack: NonNullable<A4ReadinessItem["acknowledged"]>; records: string }> {
  const out = new Map<string, { ack: NonNullable<A4ReadinessItem["acknowledged"]>; records: string }>();
  for (const link of state.chain) {
    const { itemId, reason, expiresTs, actorKey, ts, recordCodes } = link.body;
    if (link.kind !== "ACKNOWLEDGED" || (link.revisionNo !== state.project.revision_no && itemId !== "sod.self_provisioned") || typeof itemId !== "string" || typeof reason !== "string"
      || typeof expiresTs !== "number" || typeof actorKey !== "string" || typeof ts !== "number" || expiresTs <= now) continue;
    out.set(itemId, { ack: { by: actorKey, ts, expiresTs, reason }, records: JSON.stringify(Array.isArray(recordCodes) ? recordCodes : []) });
  }
  return out;
}

/**
 * A stage's status and next action from its items (A-3). A mandatory BLOCKED integrity item counts like any other blocker
 * (allowedFor already refuses requestGate on it); when no item names an action the current stage's own next step is
 * named, so the guide never says "nothing is waiting" while work is, nor names a step the routes refuse.
 */
export function readinessHeadline(state: Pick<A4ReadinessState, "project">, query: Pick<A4ReadinessQuery, "stage" | "live">, items: readonly A4ReadinessItem[],
  gates: { direction: A4GateStatus | null; completion: A4GateStatus | null }): Pick<A4ReadinessV1, "status" | "nextAction"> {
  const mandatory = items.filter((candidate) => candidate.mandatory && (candidate.section !== "integrity" || candidate.status === "BLOCKED"));
  const blocked = mandatory.filter((candidate) => candidate.status === "BLOCKED");
  // A mandatory BLOCKED item (a failed or lost effect, a freeze, an unsigned policy) outranks COMPLETE; once both gates are
  // consumed only a running effect or an unread freeze keeps the stage WAITING, so a past stage is not held by other waits.
  const status: A4ReadinessV1["status"] = !query.live.integrity.valid ? "BLOCKED" : state.project.hold === 1 ? "ON_HOLD"
    : blocked.length > 0 ? "BLOCKED"
      : gates.direction?.status === "CONSUMED" && gates.completion?.status === "CONSUMED"
        ? (mandatory.some((candidate) => (candidate.id === "effects.failed" && candidate.status === "WAITING")
          || (candidate.id === "hold.none" && candidate.status === "NOT_EVALUATED")) ? "WAITING" : "COMPLETE")
        : mandatory.some((candidate) => (candidate.status === "WAITING" || candidate.status === "NOT_EVALUATED") && candidate.acknowledged === null) ? "WAITING" : "READY";
  if (status === "COMPLETE") return { status, nextAction: null };
  // An acknowledged item no longer holds the stage (allowedFor), so its own action is not the next one.
  const named = mandatory.find((candidate) => candidate.status !== "READY" && candidate.status !== "COMPLETE" && candidate.acknowledged === null && candidate.nextAction !== null)?.nextAction ?? null;
  if (named !== null || state.project.stage !== query.stage) return { status, nextAction: named };
  if (status === "ON_HOLD") return { status, nextAction: { label: "On hold: an owner resumes the project" } };
  const gateName = state.project.step === "proposed" ? "direction" : state.project.step === "reviewed" ? "completion" : null;
  const gate = gateName === null ? null : gates[gateName];
  // A denied gate blocks through its own item (GATE_DENIED); unless another item blocks too, the way back is a new revision.
  if (gate?.status === "DENIED" && blocked.every((candidate) => GATE_DERIVED.has(candidate.id))) return { status, nextAction: { label: `The ${gateName} gate was denied on this revision. ${REDO_PROPOSAL}` } };
  if (status === "BLOCKED") return { status, nextAction: { label: `Blocked by ${blocked.map((candidate) => candidate.id).join(", ") || "store.integrity"}: see each item's reason codes` } };
  // Assemble's completion consumes a required effect only once its gate is open with approvals (else 409 EFFECT_GATE_NOT_OPEN / EFFECT_QUORUM_INSUFFICIENT), so effect_gate waits until then; Adapt's plan review is optional.
  const effect = gateName === "completion" && gate?.status === "QUORUM_MET" ? items.find((candidate) => candidate.id === "effect_gate" && candidate.status === "WAITING") : undefined;
  if (effect !== undefined) return { status: status === "READY" ? "WAITING" : status, nextAction: effect.nextAction ?? { label: `Approve the ${effect.id} request` } };
  if (gate?.status === "QUORUM_MET") return { status, nextAction: { label: `Complete the ${gateName} gate` } };
  if (gate?.status === "PENDING") return { status, nextAction: { label: `Approvers decide on the ${gateName} gate (${gate.approvals} of ${gate.required} approvals)` } };
  // Review refuses an open build session (BUILD_SESSION_OPEN), which readiness cannot read: the way there is named up front.
  if (state.project.step === "built" && query.stage === "assemble") return { status, nextAction: { label: ASSEMBLE_REVIEW } };
  const label = STEP_NEXT[state.project.step];
  return { status, nextAction: label === undefined ? null : { label } };
}

/** The one readiness evaluator (design §7). */
export function evaluateA4Readiness(state: A4ReadinessState, query: A4ReadinessQuery): A4ReadinessV1 {
  const { stage, now, live } = query;
  const regulated = isRegulated(state, query.floor);
  const direction = latestGate(state, stage, "direction");
  const completion = latestGate(state, stage, "completion");
  const opened = { direction: direction ? gateStatus(state, direction, query.policy, now) : null,
    completion: completion ? gateStatus(state, completion, query.policy, now) : null };
  const boundIds = A4_BOUND_ITEMS[stage];
  const acks = acknowledgements(state, now);
  const itemsFor = (gates: typeof opened): A4ReadinessItem[] => {
    const built = [...governanceItems(state, query, gates, regulated), ...STAGE_ITEMS[stage].flatMap((builder) => builder(state, query))];
    for (const id of boundIds) if (!built.some((candidate) => candidate.id === id)) built.push(item(id, "NOT_EVALUATED", { kind: "not_evaluated", reasonCodes: ["ITEM_NOT_PRODUCED"] }));
    return built.map((candidate) => {
      const ack = acks.get(candidate.id);
      const acknowledged = ack !== undefined && acknowledgeable(candidate, regulated, stage) && ack.records === JSON.stringify(acknowledgedRecords(candidate.reasonCodes));
      return { ...candidate, bound: boundIds.includes(candidate.id),
        ...(acknowledged ? { acknowledged: ack.ack, reasonCodes: [...candidate.reasonCodes, "OWNER_ACKNOWLEDGED"] } : {}) } as A4ReadinessItem;
    });
  };
  const first = itemsFor(opened);
  // A gate whose bound items moved reads STALE, as decide and complete answer it. Bound items never read a gate's
  // status (gate-derived items are never bound), so one rebuild settles.
  const staleIfMoved = (gate: A4GateStatus | null): A4GateStatus | null => gate !== null && readinessMoved(first, gate) ? { ...gate, status: "STALE" } : gate;
  const gates = { direction: staleIfMoved(opened.direction), completion: staleIfMoved(opened.completion) };
  const items = gates.direction === opened.direction && gates.completion === opened.completion ? first : itemsFor(gates);
  const { status, nextAction } = readinessHeadline(state, query, items, gates);
  const stageDecisions = state.decisions.filter((decision) => decision.gate_id === direction?.gate_id || decision.gate_id === completion?.gate_id);
  const members = [...state.refs.filter((ref) => ref.revisionNo === state.project.revision_no).map((ref) => refEnvelope(ref, regulated, now)),
    ...stageDecisions.map((decision) => decisionEnvelope(decision, regulated, now))];
  const producer = `a4:${state.project.project_id}:readiness:${stage}`;
  const claim = members.length > 0 ? envelopeForAggregate(producer, members, now) : envelopeForUnboundResult({ producer, method: "human_review", regulated, now });
  const staleApprovals = [gates.direction, gates.completion].flatMap((gate) => gate === null ? [] : state.decisions
    .filter((decision) => decision.gate_id === gate.row.gate_id && (gate.status === "STALE" || !gate.counted.includes(decision)
      || ((gate.status === "PENDING" || gate.status === "QUORUM_MET") && (live.driftedSlots?.length ?? 1) > 0)))
    .map((decision) => ({ gateId: gate.row.gate_id, decisionId: decision.decision_id,
      reasonCodes: [gate.status === "STALE" ? "GATE_STALE" : !gate.counted.includes(decision) ? "GATE_STALE" : "RESOURCE_DRIFTED"] })));
  const view = (gate: A4GateStatus | null) => gate === null ? null : { gateId: gate.row.gate_id, gate: gate.row.gate, status: gate.status,
    approvals: gate.approvals, required: gate.required, revisionNo: gate.row.revision_no, requestedSeq: gate.requestedSeq, expiresTs: gate.row.expires_ts,
    supersededBy: gate.supersededBy ? { seq: gate.supersededBy.seq, kind: gate.supersededBy.kind } : null,
    selfApproved: gate.counted.some((decision) => decision.self_approved === 1) };
  const facts = selfApprovalFacts(state, query, query.principal);
  const body = {
    schema: "amc.a4-readiness/v1" as const, status, items,
    nextAction,
    gates: { direction: view(gates.direction), completion: view(gates.completion) }, staleApprovals,
    integrity: { valid: live.integrity.valid, reasonCodes: live.integrity.valid ? [] : ["A4_INTEGRITY_FAILED"] }, claim,
    claimBoundary: `Readiness of A4 records. Gate decisions are self-reported acknowledgements, never independent reviews; ${SOD_SENTENCE}. Integrity items are about bytes, not evidence about the agent.`,
    selfApproved: stageDecisions.some((decision) => decision.self_approved === 1), selfApprovalAllowed: facts.selfApprovalAllowed,
    identityCheck: query.principal?.identityCheck ?? "users_yaml", bindingDigest: readinessBindingDigest(items, boundIds)
  };
  // The attached verifier report is timestamped per read; the digest covers the evaluation, not the report.
  const digested = { ...body, items: items.map((entry) => ({ ...entry, report: null })) };
  return { ...body, allowed: allowedFor(state, query, items, gates, regulated), evaluatedAt: new Date(now).toISOString(), fullDigest: sha256Hex(canonicalize(digested)) };
}
