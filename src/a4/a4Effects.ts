/**
 * A4 effects (P1-57 slice A; design §6.1, §6.5). An effect gate is a second, separately decided approval-engine
 * request that the owner opens explicitly; `complete` consumes the documentary gate and writes GATE_CONSUMED +
 * EFFECT_STARTED + the a4_effects liveness row in one transaction after re-checking every counted engine decision
 * against A4's separation of duties and the project's membership (the engine request is decidable from
 * /console/approvals by any APPROVER, so its own fold is not trusted). The executor runs after commit, outside the
 * project lock: step 0 consumes the engine grant (for `consumes: "A4"`), then the shared preamble re-reads the freeze
 * and read-only facts and recomputes every bound resource slot before anything is touched. Orphans are swept by
 * owner liveness and heartbeat, never by a wall-clock bound alone. Stage lanes register the executors; none lives here.
 * An effect registered with `consumes: "gate"` has no effect gate: `complete` journals it on the documentary gate's
 * own quorum (GATE_CONSUMED + EFFECT_STARTED in one transaction), and the same preamble, settlement and retry apply.
 */
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { DEFAULT_ACTION_STALE_AFTER_MS } from "../actions/actionRecovery.js";
import { approvalDecisionSchema, approvalRequestBindingDigest, listApprovalDecisions, loadApprovalConsumed, loadApprovalRequestRecord, type ApprovalDecisionRecord } from "../approvals/approvalChainStore.js";
import { approvalStatusPayload, consumeApprovedExecution, createApprovalForIntent, verifyApprovalForExecution, type ApprovalRequestInput } from "../approvals/approvalEngine.js";
import { assertOwnerMode } from "../mode/mode.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import {
  A4_RUNTIME, assertAllowed, autoHold, consumeGate, driftedSlots, effectOwnerLost, engineRiskTier, evaluateFor, gateRowOf, governed, livePrincipal, loadA4State,
  signedA4Floor, withFullIntegrity, type A4Call } from "./a4Gates.js";
import { assertMember, liveRolesFor, memberCandidates } from "./a4Identity.js";
import { gateStatus, isRegulated, redoneStages, roleRefusals, type A4GateRow, type A4ReadinessState } from "./a4Readiness.js";
import type { A4ChainLink, A4Principal, A4RefKind, A4Stage } from "./a4Schema.js";
import { buildersOf, evaluateSod, type SodDecision } from "./a4SoD.js";
import { assertEffectResumable, reconcileBeforeRetry } from "./a4EffectResume.js";
import { ensureA4Stages } from "./a4Stages.js";
import { ACTIVATE_PLAN_EFFECT_ID } from "./spec/adapt.js";
import { A4StoreError, refreshVolatileFacts, type A4Store, type A4TransitionResult } from "./a4Store.js";

const HEARTBEAT_MS = 5_000;

export interface A4EffectContext {
  readonly workspace: string;
  readonly state: A4ReadinessState;
  readonly gate: A4GateRow;
  readonly executionId: string;
  readonly approvalRequestId: string;
  /** Extra heartbeat for long steps; the runner already beats every 5 s. */
  readonly heartbeat: () => void;
  /** The live principal whose request runs an `inline` effect's attempt; null for one run after the response. */
  readonly principal: A4Principal | null;
}
export interface A4EffectOutcome {
  /** Recorded on EFFECT_FINISHED as an implementation-lane, self_reported ref. */
  readonly receipt?: { readonly refKind: A4RefKind; readonly refId: string; readonly sha256: string; readonly label: string };
  /** `consumes: "executor"` only: the engine's consumed record's executionId (design §6.1). */
  readonly consumedExecutionId?: string;
  /** Signed onto EFFECT_FINISHED (an id projection, never a credential). */
  readonly record?: Record<string, unknown>;
  /** `inline` effects only: answered once in the response that ran the attempt (a lease token), never stored or journaled. */
  readonly deliver?: Record<string, unknown>;
}
/** One effect a stage lane registers (design §6.1 table). */
export interface A4EffectDef {
  readonly id: string;
  readonly toolName: string;
  readonly actionClass: ActionClass;
  /**
   * "A4": the runner consumes the engine grant as step 0. "executor": the executor consumes it itself and is never retried.
   * "gate": no effect gate and no engine request; the documentary gate's own quorum, consumed by GATE_CONSUMED in the same
   * transaction, authorizes it (a workspace write its approvers saw in the bound spec, design §10.1 Aspire completion);
   * above WRITE_LOW, never for a `complete` or retry caller that quorum counted (plan rule 9).
   */
  readonly consumes: "A4" | "executor" | "gate";
  /**
   * The documentary gate whose consumption runs this effect: the only gate it may be opened on, and `complete` refuses to
   * consume that gate without it. An effect without one cannot be opened.
   */
  readonly completes?: `${A4Stage}.${"direction" | "completion"}`;
  /**
   * Run only when an owner opened it on that gate before `complete`; `complete` consumes the gate plainly otherwise (a
   * stage's readiness may still require it), and it can no longer be opened on that consumed gate.
   */
  readonly optional?: boolean;
  /**
   * Runs inside the request that started the attempt (complete or retry), which answers its `deliver` once, so a
   * credential it mints is never delivered to nobody. That request's replay row keeps the attempt id only (the store
   * never sees the delivery), and a replay answers the attempt's outcome from the chain (src/a4/a4RouterStages.ts): token
   * null with TOKEN_ALREADY_DELIVERED once it finished, its failure code otherwise. Every other effect runs after the response.
   */
  readonly inline?: boolean;
  /**
   * A caller-specific refusal known before anything is consumed (Activate's lease principal, P1-78): run inside the
   * transaction that would write GATE_CONSUMED or EFFECT_STARTED, before either and before the engine grant is verified,
   * so a throw writes and consumes nothing. The executor checks again (a TOCTOU backstop).
   */
  readonly preflight?: (workspace: string, principal: A4Principal, agentId: string) => void;
  /** Deterministic from the rows, e.g. `a4-apply-<manifestId>`. */
  readonly executionId: (state: A4ReadinessState, gate: A4GateRow) => string;
  /** The engine intent; the default binds the documentary gate's binding digest and the execution id. */
  readonly intent?: (state: A4ReadinessState, gate: A4GateRow, workspace: string) => Record<string, unknown>;
  /** Opens the engine request when createApprovalForIntent does not fit (activate_plan: signPlan({ requestReview, quorumFloor })). */
  readonly openRequest?: (ctx: { workspace: string; state: A4ReadinessState; gate: A4GateRow; intentPayload: Record<string, unknown>;
    quorumFloor: ApprovalRequestInput["quorumFloor"] }) => string;
  readonly run: (ctx: A4EffectContext) => Promise<A4EffectOutcome>;
}

const EFFECTS = new Map<string, A4EffectDef>();
export function registerA4Effect(def: A4EffectDef): void {
  if (EFFECTS.has(def.id)) throw new Error(`A4 effect ${def.id} is already registered`);
  EFFECTS.set(def.id, def);
}

const fail = (status: number, code: string, message: string, detail?: unknown): A4StoreError => new A4StoreError(status, code, message, detail);
const randomId = (prefix: string): string => `${prefix}_${randomBytes(16).toString("hex")}`;
/** A registered effect, after the stage lanes registered theirs. */
const lookupEffect = (id: string): A4EffectDef | undefined => {
  ensureA4Stages();
  return EFFECTS.get(id);
};
/**
 * Before `retryEffect`, outside the project lock: P2-12's reconcile-first step for the attempt's execution (P2-37;
 * src/a4/a4EffectResume.ts). An unknown attempt or effect does nothing here; retryEffect refuses it.
 */
export async function reconcileForRetry(store: A4Store, projectId: string, attemptId: string): Promise<void> {
  const started = store.readChain(projectId).find((link) => link.kind === "EFFECT_STARTED" && link.body.effectId === attemptId);
  const def = started === undefined ? undefined : lookupEffect(String(started.body.effect));
  if (def !== undefined) await reconcileBeforeRetry(store.ledger, def, String(started!.body.executionId));
}
/** Whether effect `id` runs inline (inside the request that started its attempt; A4EffectDef.inline). */
export const inlineEffect = (id: string): boolean => lookupEffect(id)?.inline === true;
export const effectDef = (id: string): A4EffectDef => {
  const def = lookupEffect(id);
  if (def === undefined) throw fail(404, "A4_EFFECT_UNKNOWN", `no A4 effect ${id} is registered`);
  return def;
};
const effectIntent = (def: A4EffectDef, state: A4ReadinessState, gate: A4GateRow, workspace: string): Record<string, unknown> =>
  def.intent?.(state, gate, workspace) ?? { schema: "amc.a4-effect-intent/v1", projectId: state.project.project_id, gateId: gate.gate_id, effect: def.id,
    bindingDigest: gate.binding_digest, executionId: def.executionId(state, gate) };
const latestOpened = (state: A4ReadinessState, gateId: string, effect: string): A4ChainLink | undefined =>
  [...state.chain].reverse().find((link) => link.kind === "EFFECT_GATE_OPENED" && link.body.gateId === gateId && link.body.effect === effect);
/** The resource slots the gate's intent bound, `group.slot` → value. */
const boundSlots = (gate: A4GateRow): Record<string, string | null> => (JSON.parse(gate.intent_json) as { resourceDigests: Record<string, string | null> }).resourceDigests;
/** The EFFECT_FAILED (or `kind`) rows of `effect`'s attempts on `gateId`, in chain order. */
const failuresOf = (chain: readonly A4ChainLink[], gateId: string, effect: string, kind: "EFFECT_FAILED" | "EFFECT_FINISHED" = "EFFECT_FAILED"): A4ChainLink[] => {
  const attempts = new Set(chain.filter((link) => link.kind === "EFFECT_STARTED" && link.body.gateId === gateId && link.body.effect === effect).map((link) => link.body.effectId));
  return chain.filter((link) => link.kind === kind && attempts.has(link.body.effectId));
};
const startedLink = (chain: readonly A4ChainLink[], attemptId: string): A4ChainLink => {
  const link = chain.find((candidate) => candidate.kind === "EFFECT_STARTED" && candidate.body.effectId === attemptId);
  if (link === undefined) throw fail(404, "A4_EFFECT_NOT_FOUND", `no effect attempt ${attemptId}`);
  return link;
};
/**
 * 409 A4_GATE_STALE once a REOPEN, TUNE or new revision since the failed attempt started (while it ran counts too) sends
 * `stage` back through its gates: readiness has cleared that failure (effectsItem), and retry, re-open and re-run refuse
 * it by the same rule.
 */
function assertNotRedone(state: A4ReadinessState, stage: A4Stage, failure: A4ChainLink | undefined): void {
  if (failure === undefined) return;
  const since = startedLink(state.chain, String(failure.body.effectId)).seq;
  if (state.chain.some((link) => link.seq > since && redoneStages(link)?.(stage) === true)) {
    throw fail(409, "A4_GATE_STALE", "the effect's stage was redone since the failed attempt started; its gates complete again", { moved: ["revision"] });
  }
}

/**
 * Whether a DENIED engine request closed on decisions A4 never counts (/console/approvals lets any workspace APPROVER
 * decide it): every DENY is from a principal that does not resolve or is no project approver or owner. One valid
 * member's DENY keeps it closed, whatever approvals came before.
 */
function deniedOnlyByNonMembers(store: A4Store, state: A4ReadinessState, approvalRequestId: string): boolean {
  const denies = listApprovalDecisions({ workspace: store.workspace, agentId: state.project.agent_id, approvalRequestId })
    .filter((decision) => decision.decision === "DENY");
  // No readable DENY behind a DENIED status stays closed (fail closed).
  return denies.length > 0 && denies.every((decision) => {
    const approver = resolveApprover(store.workspace, decision.userId);
    return approver === null || !isProjectApprover(state, approver);
  });
}

/**
 * Whether a principal live now who may `complete` the gate cast no APPROVE_EXECUTE on the engine request: a `complete`
 * caller's own key joins the SoD exclusions, so a voter can never consume it. Completing takes `progress` on the stage
 * (an owner at Adapt and Activate) while the documentary gate is open, and `retryEffect` (an owner) once it is consumed,
 * where `complete` re-runs an executor that consumes its own grant. An unreadable population counts as such a caller
 * (re-open never stands on a guess).
 * ponytail: "live now" leaves out a host principal with no live session who could sign in later and complete; count
 * the host's membership once A4 can read it.
 */
function nonVoterMayComplete(store: A4Store, state: A4ReadinessState, gate: A4GateRow, approvalRequestId: string): boolean {
  const action = state.chain.some((link) => link.kind === "GATE_CONSUMED" && link.body.gateId === gate.gate_id) ? "retryEffect" : "progress";
  const { candidates, limited } = memberCandidates(store.workspace, false);
  if (limited) return true;
  const voters = new Set(listApprovalDecisions({ workspace: store.workspace, agentId: state.project.agent_id, approvalRequestId })
    .filter((decision) => decision.decision === "APPROVE_EXECUTE").map((decision) => resolveApprover(store.workspace, decision.userId)?.key));
  return candidates.some((candidate) => !voters.has(candidate.principalKey)
    && roleRefusals(state, gate.stage, action, { key: candidate.principalKey, roles: liveRolesFor(store.workspace, candidate) }).length === 0);
}

/** After a journal failure the project has advanced, but another signed review must still name the consumed Adapt gate. */
export function failedActivationGate(state: A4ReadinessState) {
  if (state.project.stage !== "activate") return undefined;
  const opened = [...state.chain].reverse().find(row => row.kind === "EFFECT_GATE_OPENED" && row.body.effect === ACTIVATE_PLAN_EFFECT_ID);
  if (!opened) return undefined;
  const gate = gateRowOf(state, String(opened.body.gateId));
  const failure = failuresOf(state.chain, gate.gate_id, ACTIVATE_PLAN_EFFECT_ID).at(-1);
  if (!failure || failuresOf(state.chain, gate.gate_id, ACTIVATE_PLAN_EFFECT_ID, "EFFECT_FINISHED").length) return undefined;
  try { assertNotRedone(state, "adapt", failure); } catch { return undefined; }
  if (state.chain.some(row => row.seq > failure.seq && row.kind === "EFFECT_STARTED" && row.body.gateId === gate.gate_id)) return undefined;
  return { gate, opened, needsNewVote: opened.seq < failure.seq };
}

/** Read-only preview. Compare the declaration already read by Studio. Actual opens always recheck admission. */
export function canRenewPlan(store: A4Store, state: A4ReadinessState, gateId: string, displayedIntent: Record<string, unknown>): boolean {
  try {
    const def = { ...effectDef(ACTIVATE_PLAN_EFFECT_ID), intent: () => displayedIntent };
    assertReopenable(store, state, gateRowOf(state, gateId), def, isRegulated(state, signedA4Floor(store.workspace)));
    return true;
  } catch { return false; }
}

/**
 * Re-open is allowed only while the previous engine request is EXPIRED or CANCELLED, after an executor that consumes its
 * own grant failed (activateControlPlan: the only path after its failure), when it is DENIED only by principals A4 never
 * counts, or when it is QUORUM_MET on a grant `complete` would refuse (an uncounted or digest-less vote, too few bound
 * keys, a moved intent, a project regulated since the open) or that only its own voters could complete (a lone owner
 * who voted at Adapt or Activate): either would otherwise lock the effect until its TTL, or for good on a DENY. Never
 * over a live or consumed grant some caller could consume, and never while an attempt of the effect on this gate is
 * still running (409 EFFECT_RUNNING): a re-open must not race its executor. `complete` always reads the latest opened request.
 */
function assertReopenable(store: A4Store, state: A4ReadinessState, gate: A4GateRow, def: A4EffectDef, regulated: boolean): void {
  const attempts = new Set(state.chain.filter((link) => link.kind === "EFFECT_STARTED" && link.body.gateId === gate.gate_id && link.body.effect === def.id)
    .map((link) => link.body.effectId));
  if (state.effects.some((row) => row.state === "running" && attempts.has(row.effect_id))) {
    throw fail(409, "EFFECT_RUNNING", "An attempt of this effect is still running; re-open it once that attempt has settled.");
  }
  const opened = latestOpened(state, gate.gate_id, def.id);
  if (opened === undefined) return;
  const approvalId = String(opened.body.approvalRequestId);
  const status = approvalStatusPayload({ workspace: store.workspace, agentId: state.project.agent_id, approvalId }).status;
  // A changed storage declaration can supersede an unfinished request. Never override a member’s denial.
  if (status === "PENDING" && def.id === ACTIVATE_PLAN_EFFECT_ID && opened.body.intentHash !==
    sha256Hex(canonicalize(effectIntent(def, state, gate, store.workspace)))) return;
  if (status === "EXPIRED" || status === "CANCELLED") return;
  if (def.consumes === "executor" && state.chain.some((link) => link.kind === "EFFECT_FAILED" && link.body.approvalRequestId === approvalId)) return;
  if (status === "DENIED" && deniedOnlyByNonMembers(store, state, approvalId)) return;
  if (status === "QUORUM_MET") {
    // A dry run of consumption (it only reads; consumeGate consumes). The requester is already excluded, so the dry run
    // adds no exclusion of its own; a caller adds only their own key, so the grant is consumable exactly when it passes
    // and some live principal who may complete did not vote on it.
    try {
      verifyAndConsumeEffect(store, state, { def, gate, approvalRequestId: approvalId, callerKey: gate.requested_by_key, regulated });
    } catch (error) {
      if (error instanceof A4StoreError) return;
      throw error;
    }
    if (!nonVoterMayComplete(store, state, gate, approvalId)) return;
  }
  throw fail(409, "EFFECT_GATE_OPEN", `the effect's engine request is ${status}`, { approvalRequestId: approvalId });
}

/**
 * Settles the lost attempts of `effect` on `gateId` (the sweeper's liveness rule, as retryEffect settles them first), so
 * a re-open's EFFECT_RUNNING refusal names only an attempt that may still be running; returns how many rows that wrote.
 */
function sweepGateAttempts(store: A4Store, projectId: string, gateId: string, effect: string): number {
  const executions = new Set(store.readChain(projectId).filter((link) => link.kind === "EFFECT_STARTED" && link.body.gateId === gateId && link.body.effect === effect)
    .map((link) => String(link.body.executionId)));
  return [...executions].reduce((count, executionId) => count + sweepA4Effects(store, DEFAULT_ACTION_STALE_AFTER_MS, { projectId, executionId }).length, 0);
}

/**
 * Opens (or re-opens) an effect gate (owner): a second engine request, created with `quorumFloor { requiredApprovals: 2,
 * requireDistinctUsers: true }` when the project is regulated, and an EFFECT_GATE_OPENED transition naming it. Only on
 * the gate the effect `completes`, named under its own stage: `complete` runs whatever effect is opened on the gate, so
 * any other effect would stand in for the stage's own (409 A4_STEP_ORDER). Lost attempts of the effect on the gate are
 * settled first (process_lost), so a crashed executor never holds the re-open path shut; the head the client saw moves
 * by exactly those rows. Who may open and the documentary gate's quorum are checked on the rows read before the engine
 * request is written (openRequest signs and files it), and again inside the transaction.
 * ponytail: the engine request is written before the project lock (files and a signature); one whose transition then
 * fails stays PENDING until it expires and is never consumed.
 */
export function openEffectGate(store: A4Store, projectId: string, input: A4Call & { stage: A4Stage; effectId: string; gateId: string;
  expectedHeadSeq: number; expectedRegistrySha256?: string }): A4TransitionResult {
  const def = effectDef(input.effectId);
  const principal = livePrincipal(store, input);
  assertOwnerMode(store.workspace, "a4 complete");
  const swept = sweepGateAttempts(store, projectId, input.gateId, def.id);
  const now = Date.now();
  const state0 = loadA4State(store, projectId, now);
  const gate0 = gateRowOf(state0, input.gateId);
  if (gate0.stage !== input.stage || def.completes !== `${gate0.stage}.${gate0.gate}`) {
    throw fail(409, "A4_STEP_ORDER", `effect ${def.id} is not opened on the ${gate0.stage} ${gate0.gate} gate`);
  }
  if (def.consumes === "gate") throw fail(409, "A4_STEP_ORDER", `effect ${def.id} runs on the documentary gate's quorum; complete runs it`);
  assertEffectOpenable(store, state0, principal, input, gate0, def, now);
  const regulated0 = isRegulated(state0, signedA4Floor(store.workspace));
  assertReopenable(store, state0, gate0, def, regulated0);
  const intentPayload = effectIntent(def, state0, gate0, store.workspace);
  if (input.expectedRegistrySha256 && input.expectedRegistrySha256 !== intentPayload.storageRegistrySha256) throw fail(409, "A4_STORAGE_CHANGED", "It changed while you were reading. Open it again.");
  const quorumFloor = regulated0 ? { requiredApprovals: 2, requireDistinctUsers: true } : undefined;
  const approvalRequestId = def.openRequest?.({ workspace: store.workspace, state: state0, gate: gate0, intentPayload, quorumFloor })
    ?? createApprovalForIntent({ workspace: store.workspace, agentId: state0.project.agent_id, intentId: `a4-${projectId}-${def.id}-${gate0.gate_id}`,
      toolName: def.toolName, actionClass: def.actionClass, requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: engineRiskTier(state0),
      intentPayload, quorumFloor }).approval.approvalRequestId;
  // The digest an approver binds a decision to from the A4 card (decideApprovalInStudio's bound path), read back verified.
  const openedRequest = loadApprovalRequestRecord({ workspace: store.workspace, agentId: state0.project.agent_id,
    approvalRequestId, requireValidSignature: true });
  const requestDigestSha256 = approvalRequestBindingDigest(openedRequest);
  const intentHash = sha256Hex(canonicalize(intentPayload));
  if (openedRequest.boundHashes.intentHash !== intentHash) throw fail(409, "A4_GATE_STALE", "The approval request differs from the settings reviewed.");
  const published = governed(store, projectId, principal, { ...input, expectedHeadSeq: input.expectedHeadSeq + swept }, (_ts, load) => {
    const state = load(now);
    const row = gateRowOf(state, input.gateId);
    const { readiness, query } = assertEffectOpenable(store, state, principal, input, row, def, now);
    assertReopenable(store, state, row, def, isRegulated(state, query.floor));
    return { readiness, specs: { kind: "EFFECT_GATE_OPENED", stage: row.stage, revisionNo: row.revision_no,
      payload: { gateId: row.gate_id, effect: def.id, approvalRequestId, requestDigestSha256, intentHash } } };
  });
  void import("../integrations/connectionNotices.js").then(m => m.reconcileNotices(store.workspace, "projects")).catch(() => {}); return published;
}

/**
 * openEffect's own refusals on `state`: the role class and the global blockers (readiness `allowed.openEffect`), then the
 * documentary gate's quorum, or a consumed gate on which an attempt of this executor (it consumes its own grant) failed,
 * none finished, and the stage was not redone. A consumed gate with no failed attempt (an optional effect the gate was
 * consumed without) or a finished one is 409 A4_GATE_STALE (consumed): `complete` could never run it (rerunExecutorEffect),
 * so nothing is filed for it.
 */
function assertEffectOpenable(store: A4Store, state: A4ReadinessState, principal: A4Principal, input: A4Call, row: A4GateRow, def: A4EffectDef,
  now: number): ReturnType<typeof evaluateFor> {
  const evaluated = evaluateFor(store, state, principal, input, row.stage, now);
  assertAllowed(evaluated.readiness, "openEffect");
  const gate = gateStatus(state, row, evaluated.query.policy, now);
  const consumedForExecutor = gate.status === "CONSUMED" && def.consumes === "executor";
  if (gate.status !== "QUORUM_MET" && !consumedForExecutor) throw fail(409, "A4_NOT_READY", `the documentary gate is ${gate.status}`, { reasonCodes: ["GATE_PENDING"] });
  if (consumedForExecutor) {
    const failures = failuresOf(state.chain, row.gate_id, def.id);
    if (failures.length === 0 || failuresOf(state.chain, row.gate_id, def.id, "EFFECT_FINISHED").length > 0) {
      throw fail(409, "A4_GATE_STALE", "consumed", { supersededBy: "GATE_CONSUMED", moved: ["consumed"] });
    }
    if (row.revision_no !== state.project.revision_no) throw fail(409, "A4_GATE_STALE", "Reopen the earlier stage to review the changed revision.", { moved: ["revision"] });
    assertNotRedone(state, row.stage, failures.at(-1));
  }
  return evaluated;
}

/** An engine decision's userId as a principal with its plane: users.yaml or a live host session, exactly one, live roles. */
function resolveApprover(workspace: string, userId: string): Pick<A4Principal, "key" | "username" | "roles" | "authSource"> | null {
  const local = liveRolesFor(workspace, { authSource: "LOCAL_USER", userId });
  const router = liveRolesFor(workspace, { authSource: "WORKSPACE_ROUTER", userId });
  if ((local.length > 0) === (router.length > 0)) return null;
  const authSource = local.length > 0 ? "LOCAL_USER" : "WORKSPACE_ROUTER";
  return { key: `${authSource}:${userId}`, username: userId, roles: local.length > 0 ? local : router, authSource };
}

const isProjectApprover = (state: A4ReadinessState, approver: Pick<A4Principal, "key" | "username" | "roles">): boolean => {
  try {
    assertMember(state.members, approver, ["approver", "owner"]);
    return true;
  } catch {
    return false;
  }
};

/** Who an engine decision names: its userId, display name and recorded roles (a decision record, or a live voter before it votes). */
type DecisionIdentity = Pick<ApprovalDecisionRecord, "userId" | "username" | "roles">;

/**
 * Design §6.1 steps 2–3 without SoD, for one engine APPROVE_EXECUTE: it resolves to one live principal and plane
 * (LOCAL_USER only when regulated, else 403 IDENTITY_CHECK_LIMITED), holds no recorded role it no longer has, and is a
 * project approver or owner (else 400 SOD_VIOLATION). Returns the refusal, or the approver.
 */
function memberApprovalOf(workspace: string, state: A4ReadinessState, decision: DecisionIdentity, regulated: boolean):
  Pick<A4Principal, "key" | "username" | "roles" | "authSource"> | A4StoreError {
  const refuse = (why: string): A4StoreError => fail(400, "SOD_VIOLATION", `${decision.username}: ${why}`);
  const approver = resolveApprover(workspace, decision.userId);
  if (approver === null) return refuse("the approver does not resolve to exactly one live principal");
  // The documentary rule (recordDecision): a session record is not a live check, so a regulated effect counts no host session.
  if (regulated && approver.authSource !== "LOCAL_USER") {
    return fail(403, "IDENTITY_CHECK_LIMITED", `${decision.username}: a regulated effect takes decisions from live-checked identities only (host sessions wait for P2-33)`);
  }
  if (!decision.roles.every((role) => approver.roles.includes(role))) return refuse("recorded roles exceed the approver's live roles");
  if (!isProjectApprover(state, approver)) return refuse("not an approver or owner of this project");
  return approver;
}

/**
 * The distinct live project approvers or owners whose APPROVE_EXECUTE on an engine request is bound to `bindingDigest`
 * (memberApprovalOf), leaving out `excludedKeys`. A decision that is unbound, digest-less, by a non-member or another
 * plane when regulated counts for nothing (design §6.1 rule 2) and refuses nothing. An outcome_unknown resolution
 * counts its dual control here: the engine's own fold counts any APPROVER's vote, bound or not.
 */
export function boundMemberApprovalKeys(workspace: string, state: A4ReadinessState, input: { approvalRequestId: string; bindingDigest: string;
  excludedKeys: readonly string[]; regulated: boolean }): string[] {
  const keys = new Set<string>();
  for (const decision of listApprovalDecisions({ workspace, agentId: state.project.agent_id, approvalRequestId: input.approvalRequestId })) {
    if (decision.decision !== "APPROVE_EXECUTE" || decision.requestDigestSha256 !== input.bindingDigest) continue;
    const approver = memberApprovalOf(workspace, state, decision, input.regulated);
    if (!(approver instanceof A4StoreError) && !input.excludedKeys.includes(approver.key)) keys.add(approver.key);
  }
  return [...keys];
}

/**
 * An APPROVE on the engine request of an effect `gate`, refused at write the way consumption would refuse it
 * (verifyAndConsumeEffect throws for the whole grant on one such vote): 400 SOD_VIOLATION or 403 IDENTITY_CHECK_LIMITED
 * for the voter, given the votes already cast that consumption would count (the `complete` caller is not known yet).
 */
export function assertEffectVoteAllowed(workspace: string, state: A4ReadinessState, gate: A4GateRow, approvalRequestId: string, voter: DecisionIdentity,
  regulated: boolean): void {
  const checked: SodDecision[] = [];
  for (const decision of listApprovalDecisions({ workspace, agentId: state.project.agent_id, approvalRequestId })) {
    if (decision.decision !== "APPROVE_EXECUTE") continue;
    const entry = effectApprovalOf(workspace, state, gate, decision, checked, [gate.requested_by_key], regulated);
    if (!(entry instanceof A4StoreError)) checked.push(entry);
  }
  const entry = effectApprovalOf(workspace, state, gate, voter, checked, [gate.requested_by_key], regulated);
  if (entry instanceof A4StoreError) throw entry;
}

/**
 * Design §6.1 steps 2–3 for one engine APPROVE_EXECUTE: memberApprovalOf, then A4's SoD with the gate's exclusions plus
 * `requesterKeys` and every builder of the revision, given the decisions `checked` before it (else 400 SOD_VIOLATION).
 * Returns the refusal, or the decision as SoD counts it.
 */
function effectApprovalOf(workspace: string, state: A4ReadinessState, gate: A4GateRow, decision: DecisionIdentity, checked: readonly SodDecision[],
  requesterKeys: readonly string[], regulated: boolean): SodDecision | A4StoreError {
  const refuse = (why: string): A4StoreError => fail(400, "SOD_VIOLATION", `${decision.username}: ${why}`);
  const approver = memberApprovalOf(workspace, state, decision, regulated);
  if (approver instanceof A4StoreError) return approver;
  const excludedKeys = [...(JSON.parse(gate.excluded_keys_json) as string[]), ...buildersOf(state.chain, gate.revision_no)];
  const sod = evaluateSod({ gate: { gateId: gate.gate_id, gate: gate.gate, revisionNo: gate.revision_no, requesterKeys, excludedKeys },
    decisions: checked, transitions: state.chain, regulated, selfApprovalAllowed: false, approver, effect: true });
  if (!sod.ok) return refuse(sod.violations.map((rule) => rule === "one_plane" ? "CROSS_PLANE" : rule).join(", "));
  return { approverKey: approver.key, authSource: approver.authSource, decision: "APPROVE_EXECUTE" };
}

/**
 * Design §6.1 steps 1–3, inside the consume transaction: the engine grant verifies for this exact intent; every
 * APPROVE_EXECUTE resolves to one live principal and plane, holds no recorded role it no longer has, is a project
 * approver or owner and passes A4's SoD with the gate's exclusions plus the `complete` caller and every builder of the
 * revision (else 400 SOD_VIOLATION); only decisions bound to the request's digest count, and a regulated effect needs
 * two distinct keys in one plane (else 409 EFFECT_QUORUM_INSUFFICIENT) and takes LOCAL_USER decisions only (else 403
 * IDENTITY_CHECK_LIMITED, as on documentary gates). Returns the counted keys.
 */
export function verifyAndConsumeEffect(store: A4Store, state: A4ReadinessState, input: { def: A4EffectDef; gate: A4GateRow; approvalRequestId: string;
  callerKey: string; regulated: boolean }): string[] {
  const { workspace } = store;
  const agentId = state.project.agent_id;
  const verified = verifyApprovalForExecution({ workspace, approvalId: input.approvalRequestId, expectedAgentId: agentId,
    expectedIntentHash: sha256Hex(canonicalize(effectIntent(input.def, state, input.gate, workspace))), expectedToolName: input.def.toolName, expectedActionClass: input.def.actionClass });
  if (!verified.ok || verified.approval === null) throw fail(409, "EFFECT_QUORUM_INSUFFICIENT", verified.error ?? "the effect is not approved");
  return checkedEffectApprovers(store, state, input, verified.approval);
}

/** Apply A4's membership, requester, builder and distinct-person checks to an exactly verified engine grant. */
export function checkedEffectApprovers(store: A4Store, state: A4ReadinessState,
  input: { gate: A4GateRow; approvalRequestId: string; callerKey: string; regulated: boolean },
  approval: ReturnType<typeof loadApprovalRequestRecord>): string[] {
  const { workspace } = store;
  const agentId = state.project.agent_id;
  const binding = approvalRequestBindingDigest(approval);
  const counted: SodDecision[] = [];
  const checked: SodDecision[] = [];
  for (const decision of listApprovalDecisions({ workspace, agentId, approvalRequestId: input.approvalRequestId })) {
    if (decision.decision !== "APPROVE_EXECUTE") continue;
    const entry = effectApprovalOf(workspace, state, input.gate, decision, checked, [input.gate.requested_by_key, input.callerKey], input.regulated);
    if (entry instanceof A4StoreError) throw entry;
    checked.push(entry);
    if (decision.requestDigestSha256 === binding) counted.push(entry);
  }
  const keys = [...new Set(counted.map((entry) => entry.approverKey))];
  if (keys.length < Math.max(approval.requiredApprovals, input.regulated ? 2 : 1)) {
    throw fail(409, "EFFECT_QUORUM_INSUFFICIENT", `two_person_for_effects: ${keys.length} bound approval(s) from distinct project approvers`);
  }
  return keys;
}

/**
 * Whether plan rule 9 (an effect's quorum excludes the `complete` caller) applies to `def` beyond the effect gate's own
 * count: every engine-consumed effect, and a gate-quorum effect above WRITE_LOW (the production lease, a deploy). A
 * WRITE_LOW gate-quorum write (Aspire's contracts) keeps the documentary gate's own rule.
 */
const callerExcluded = (def: A4EffectDef): boolean => def.consumes !== "gate" || (def.actionClass !== "READ_ONLY" && def.actionClass !== "WRITE_LOW");

/** Re-use only the exact voters recorded at approval. A stored role is history, never a grant after demotion. */
export function assertDeploymentVoters(workspace: string, state: A4ReadinessState, keys: unknown,
  source: { gate: A4GateRow } | { approvalRequestId: string }): void {
  const invalid = () => fail(409, "APPROVER_NO_LONGER_ELIGIBLE", "A deployment approver no longer has the recorded permissions. Request a new approval.");
  if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== "string")) throw invalid();
  const pending = new Set<string>(keys);
  const request = { workspace, agentId: state.project.agent_id, approvalRequestId: "approvalRequestId" in source ? source.approvalRequestId : "" };
  const digest = "gate" in source ? source.gate.binding_digest : approvalRequestBindingDigest(loadApprovalRequestRecord({ ...request, requireValidSignature: true }));
  const records = "gate" in source
    ? state.decisions.filter(row => row.gate_id === source.gate.gate_id && row.request_digest === digest)
      .map(row => approvalDecisionSchema.parse(JSON.parse(row.decision_json)))
    : listApprovalDecisions(request);
  for (const record of records) {
    if (record.decision !== "APPROVE_EXECUTE" || record.requestDigestSha256 !== digest) continue;
    const voter = memberApprovalOf(workspace, state, record, false);
    if (voter instanceof A4StoreError || !pending.delete(voter.key)) throw invalid();
  }
  if (pending.size) throw invalid();
}

/** A release can have two disjoint groups of voters. Recheck both, even on a grant consumed by an earlier attempt. */
function checkDeploymentGrant(workspace: string, state: A4ReadinessState, gate: A4GateRow, approvalRequestId: string | null): void {
  const body = state.chain.find(link => link.kind === "GATE_CONSUMED" && link.body.gateId === gate.gate_id)?.body;
  assertDeploymentVoters(workspace, state, body?.approverKeys, { gate });
  if (approvalRequestId !== null) assertDeploymentVoters(workspace, state, body?.effectApproverKeys, { approvalRequestId });
}
/**
 * Plan rule 9 where the quorum was counted before this caller came (a gate-quorum effect at `complete`, a retry or re-run
 * on a grant already consumed): a caller among the keys the quorum counted (`keys`, as GATE_CONSUMED or EFFECT_STARTED
 * recorded them) never runs it, since an inline attempt delivers to its caller; keys not recorded refuse too (fail
 * closed). 409 SOD_VIOLATION.
 */
export function assertCallerNotCounted(keys: unknown, principal: Pick<A4Principal, "key" | "username">): void {
  if (!Array.isArray(keys) || keys.includes(principal.key)) {
    throw fail(409, "SOD_VIOLATION", `${principal.username}: ${Array.isArray(keys) ? "an approver this effect's quorum counted"
      : "the approvers this effect's quorum counted are not recorded, so the caller"} may not run it (the caller is excluded from an effect's quorum)`);
  }
}

/**
 * `complete` for a stage whose completion triggers an effect (design §6.5): GATE_CONSUMED (with the resolved effect
 * approver keys) + EFFECT_STARTED (owner pid/host, heartbeat, engine request id, execution id) + the a4_effects row, in
 * one transaction. A gate-quorum effect above WRITE_LOW is refused to a caller the gate counted (409 SOD_VIOLATION). The
 * caller then runs `runA4Effect(store, projectId, attemptId)` after the response, outside the lock.
 */
function completeWithEffect(store: A4Store, projectId: string, input: A4Call & { stage: A4Stage; gateId: string; effectId: string;
  expectedHeadSeq: number }): { result: A4TransitionResult; attemptId: string } {
  const def = effectDef(input.effectId);
  const attemptId = randomId("a4e");
  const result = consumeGate(store, projectId, { ...input, response: { attemptId } }, ({ state, row, principal, regulated, ts, approverKeys }) => {
    def.preflight?.(store.workspace, principal, state.project.agent_id);
    const executionId = def.executionId(state, row);
    if (def.actionClass === "DEPLOY") assertDeploymentVoters(store.workspace, state, approverKeys, { gate: row });
    // A gate-quorum effect is authorized by the GATE_CONSUMED this transaction writes; it has no engine request.
    if (def.consumes === "gate") {
      if (callerExcluded(def)) assertCallerNotCounted(approverKeys, principal);
      return { payload: { effect: def.id }, specs: [{ kind: "EFFECT_STARTED", stage: row.stage, revisionNo: row.revision_no,
        payload: { effectId: attemptId, effect: def.id, gateId: row.gate_id, executionId, approvalRequestId: null, ownerPid: process.pid, ownerHost: hostname(), heartbeatTs: ts },
        startEffect: { effectId: attemptId, gateId: row.gate_id, executionId, approvalRequestId: null } }] };
    }
    const opened = latestOpened(state, row.gate_id, def.id);
    if (opened === undefined) throw fail(409, "EFFECT_GATE_NOT_OPEN", "An owner opens the effect gate before completing this stage.");
    const approvalRequestId = String(opened.body.approvalRequestId);
    const keys = verifyAndConsumeEffect(store, state, { def, gate: row, approvalRequestId, callerKey: principal.key, regulated });
    return { payload: { effect: def.id, effectApproverKeys: keys }, specs: [{ kind: "EFFECT_STARTED", stage: row.stage, revisionNo: row.revision_no,
      payload: { effectId: attemptId, effect: def.id, gateId: row.gate_id, executionId, approvalRequestId, ownerPid: process.pid, ownerHost: hostname(), heartbeatTs: ts },
      startEffect: { effectId: attemptId, gateId: row.gate_id, executionId, approvalRequestId } }] };
  });
  return { result, attemptId };
}

/**
 * `complete` on a gate already consumed, after an effect whose executor consumes its own grant failed and an owner
 * re-opened its effect gate (design §6.1: the only path after an activateControlPlan failure). The new engine request is
 * verified as at consumption (verifyAndConsumeEffect) and only EFFECT_STARTED is written: the documentary gate is never
 * consumed twice. Without a failure before that re-open, or once it has run, it is 409 A4_GATE_STALE (consumed); after a
 * REOPEN, TUNE or revision that redid the stage, 409 A4_GATE_STALE (revision); on drifted resources, 409 RESOURCE_DRIFTED.
 */
function rerunExecutorEffect(store: A4Store, projectId: string, def: A4EffectDef, input: A4Call & { stage: A4Stage; gateId: string;
  expectedHeadSeq: number }): { result: A4TransitionResult; attemptId: string } {
  const principal = livePrincipal(store, input);
  assertOwnerMode(store.workspace, "a4 complete");
  const now = Date.now();
  const attemptId = randomId("a4e");
  const call = withFullIntegrity(store, projectId, input);
  const result = governed(store, projectId, principal, { ...input, response: { attemptId } }, (ts, load) => {
    const state = load(now);
    const row = gateRowOf(state, input.gateId);
    if (row.stage !== input.stage) throw fail(409, "A4_STEP_ORDER", "That gate does not complete this stage.");
    def.preflight?.(store.workspace, principal, state.project.agent_id);
    const opened = latestOpened(state, row.gate_id, def.id);
    const attempts = state.chain.filter((link) => link.kind === "EFFECT_STARTED" && link.body.gateId === row.gate_id && link.body.effect === def.id);
    const outcomes = state.chain.filter((link) => (link.kind === "EFFECT_FINISHED" || link.kind === "EFFECT_FAILED")
      && attempts.some((start) => start.body.effectId === link.body.effectId));
    if (opened === undefined || outcomes.length < attempts.length || outcomes.some((link) => link.kind === "EFFECT_FINISHED")
      || !outcomes.some((link) => link.kind === "EFFECT_FAILED" && link.seq < opened.seq) || attempts.some((start) => start.seq > opened.seq)) {
      throw fail(409, "A4_GATE_STALE", "consumed", { supersededBy: "GATE_CONSUMED", moved: ["consumed"] });
    }
    const { readiness, query } = evaluateFor(store, state, principal, call, row.stage, now);
    assertAllowed(readiness, "retryEffect");
    if (row.revision_no !== state.project.revision_no) throw fail(409, "A4_GATE_STALE", "the gate is bound to an earlier revision", { moved: ["revision"] });
    assertNotRedone(state, row.stage, outcomes.filter((link) => link.kind === "EFFECT_FAILED").at(-1));
    // Drift is refused before anything is written, as consumeGate refuses it (design §6.5), not left to the preamble.
    const drifted = driftedSlots(store.workspace, boundSlots(row), state.project.agent_id);
    if (drifted.length > 0) throw fail(409, "RESOURCE_DRIFTED", `resources moved since the gate opened: ${drifted.join(", ")}`, { slots: drifted });
    const approvalRequestId = String(opened.body.approvalRequestId);
    const keys = verifyAndConsumeEffect(store, state, { def, gate: row, approvalRequestId, callerKey: principal.key, regulated: isRegulated(state, query.floor) });
    const executionId = def.executionId(state, row);
    return { readiness, specs: { kind: "EFFECT_STARTED", stage: row.stage, revisionNo: row.revision_no,
      payload: { effectId: attemptId, effect: def.id, gateId: row.gate_id, executionId, approvalRequestId, effectApproverKeys: keys, rerunOf: opened.seq,
        ownerPid: process.pid, ownerHost: hostname(), heartbeatTs: ts },
      startEffect: { effectId: attemptId, gateId: row.gate_id, executionId, approvalRequestId } } };
  });
  return { result, attemptId };
}

/**
 * `complete` (design §6.5; the body names no effect): the effect is the one an owner opened on this gate
 * (EFFECT_GATE_OPENED), else a registered, non-optional effect that `completes` it (refused EFFECT_GATE_NOT_OPEN until
 * opened, except a `consumes: "gate"` effect, which runs on the gate's own quorum); a gate with neither is consumed plainly.
 * consumeGate re-checks the opened row inside its transaction (EFFECT_REQUIRED). On a consumed gate whose re-opened
 * effect consumes its own grant, it re-runs that effect (`rerunExecutorEffect`).
 */
export function completeStage(store: A4Store, projectId: string, input: A4Call & { stage: A4Stage; gateId: string; expectedHeadSeq: number }): {
  result: A4TransitionResult; attemptId: string | null;
} {
  const chain = store.readChain(projectId);
  const requested = chain.find((link) => link.kind === "GATE_REQUESTED" && link.body.gateId === input.gateId);
  const opened = [...chain].reverse().find((link) => link.kind === "EFFECT_GATE_OPENED" && link.body.gateId === input.gateId);
  ensureA4Stages();
  const openedDef = opened === undefined ? undefined : EFFECTS.get(String(opened.body.effect));
  if (openedDef?.consumes === "executor" && chain.some((link) => link.kind === "GATE_CONSUMED" && link.body.gateId === input.gateId)) {
    return rerunExecutorEffect(store, projectId, openedDef, input);
  }
  const effectId = opened !== undefined ? String(opened.body.effect)
    : [...EFFECTS.values()].find((def) => def.optional !== true && requested !== undefined && def.completes === `${String(requested.body.stage)}.${String(requested.body.gate)}`)?.id;
  if (effectId === undefined) return { result: consumeGate(store, projectId, input), attemptId: null };
  return completeWithEffect(store, projectId, { ...input, effectId });
}

/** EFFECT_FINISHED / EFFECT_FAILED by amc-runtime, settling the liveness row in the same transaction; once per attempt. */
export function settleEffect(store: A4Store, projectId: string, attemptId: string, kind: "EFFECT_FINISHED" | "EFFECT_FAILED", payload: Record<string, unknown>,
  receipt?: A4EffectOutcome["receipt"]): A4TransitionResult {
  return store.transition(projectId, A4_RUNTIME, ({ seq, ts }) => {
    const chain = store.readChain(projectId);
    const started = startedLink(chain, attemptId);
    if (chain.some((link) => (link.kind === "EFFECT_FINISHED" || link.kind === "EFFECT_FAILED") && link.body.effectId === attemptId)) {
      throw fail(409, "EFFECT_SETTLED", `effect attempt ${attemptId} already settled`);
    }
    const stage = started.body.stage as A4Stage;
    return { kind, stage, revisionNo: started.revisionNo,
      payload: { effectId: attemptId, effect: started.body.effect, executionId: started.body.executionId, approvalRequestId: started.body.approvalRequestId, ...payload },
      settleEffect: { effectId: attemptId, state: kind === "EFFECT_FINISHED" ? "finished" : "failed" },
      sideRows: receipt === undefined ? [] : [{ table: "a4_evidence_refs", values: { project_id: projectId, seq, revision_no: started.revisionNo, stage,
        lane: "implementation", ref_kind: receipt.refKind, ref_id: receipt.refId, sha256: receipt.sha256, claim_kind: "self_reported", trust_tier: null,
        method: null, label: receipt.label, actor_key: A4_RUNTIME.key, ts } }] };
  });
}

/**
 * The executor (design §6.5), after commit and outside the project lock: step 0 consumes the engine grant (a replay
 * whose executionId is this effect's means "already consumed by this effect"), then the preamble — freeze and read-only
 * re-read (a freeze is EFFECT_FAILED: FREEZE_ACTIVE plus the automatic hold), every bound resource slot recomputed
 * (EFFECT_FAILED: RESOURCE_DRIFTED <slot>) — then the registered executor with 5 s heartbeats, then the outcome row.
 * Only a throw before the executor resolves is EFFECT_FAILED. Once it resolved, EFFECT_FINISHED is written (one retry
 * for a transient store error); if that still throws, the attempt stays unsettled and reads as lost (PROCESS_LOST /
 * outcome_unknown), never as a definite failure of an effect that ran.
 */
export async function runA4Effect(store: A4Store, projectId: string, attemptId: string, principal: A4Principal | null = null):
  Promise<A4TransitionResult & { readonly deliver?: Record<string, unknown> }> {
  const { workspace } = store;
  const failWith = (error: string): A4TransitionResult => settleEffect(store, projectId, attemptId, "EFFECT_FAILED", { error: error.slice(0, 500) });
  let outcome: A4EffectOutcome;
  let bound: Record<string, string | null>;
  try {
    const state = loadA4State(store, projectId, Date.now());
    const started = startedLink(state.chain, attemptId);
    const executionId = String(started.body.executionId);
    const approvalRequestId = String(started.body.approvalRequestId);
    const def = lookupEffect(String(started.body.effect));
    if (def === undefined) return failWith("EFFECT_UNKNOWN");
    if (def.actionClass === "DEPLOY") {
      const gate = gateRowOf(state, String(started.body.gateId));
      checkDeploymentGrant(workspace, state, gate, def.consumes === "gate" ? null : approvalRequestId);
    }
    if (def.consumes === "A4") {
      const grant = consumeApprovedExecution({ workspace, approvalId: approvalRequestId, expectedAgentId: state.project.agent_id, executionId });
      if (grant.replay && loadApprovalConsumed({ workspace, agentId: state.project.agent_id, approvalRequestId })?.executionId !== executionId) {
        return failWith("GRANT_ALREADY_USED");
      }
    }
    const volatile = refreshVolatileFacts(workspace, state.project);
    if (volatile.freeze === null || volatile.freeze.active) {
      const result = failWith("FREEZE_ACTIVE");
      autoHold(store, projectId, volatile.freeze?.incidentIds ?? []);
      return result;
    }
    if (volatile.readOnly !== false) return failWith("READ_ONLY_MODE");
    const gate = gateRowOf(state, String(started.body.gateId));
    bound = boundSlots(gate);
    const drifted = driftedSlots(workspace, bound, state.project.agent_id);
    if (drifted.length > 0) return failWith(`RESOURCE_DRIFTED ${drifted.join(" ")}`);
    // A beat that throws (SQLITE_BUSY, a closed ledger) is a missed beat, never an uncaught timer exception that exits Studio.
    const beat = (): void => {
      try {
        store.heartbeatEffect(attemptId);
      } catch {
        // The sweeper's liveness rule decides; a pending executor of this process is never swept for a stale heartbeat.
      }
    };
    const timer = setInterval(beat, HEARTBEAT_MS);
    timer.unref();
    try {
      outcome = await def.run({ workspace, state, gate, executionId, approvalRequestId, heartbeat: beat, principal });
    } finally {
      clearInterval(timer);
    }
  } catch (error) {
    // An uncoded vault-locked throw (a lease key, an artifact signature, step 0's grant) is recorded as A4_VAULT_LOCKED, so
    // the route, a replay and readiness all answer 423 with its code.
    const text = error instanceof Error ? error.message : String(error);
    return failWith(!/^[A-Z][A-Z0-9_]{2,63}/.test(text) && /vault locked/i.test(text) ? `A4_VAULT_LOCKED: ${text}` : text);
  }
  const finish = (): A4TransitionResult => settleEffect(store, projectId, attemptId, "EFFECT_FINISHED", { consumedExecutionId: outcome.consumedExecutionId ?? null,
    receipt: outcome.receipt ?? null, slotChecks: Object.entries(bound).filter(([, value]) => value !== null).map(([slot, expected]) => ({ slot, expected, ok: true })),
    ...(outcome.record === undefined ? {} : { record: outcome.record }) }, outcome.receipt);
  let settled: A4TransitionResult;
  try {
    settled = finish();
  } catch {
    // A second throw propagates and leaves the attempt unsettled (lost), never EFFECT_FAILED.
    settled = finish();
  }
  return outcome.deliver === undefined ? settled : { ...settled, deliver: outcome.deliver };
}

/**
 * The liveness sweeper (the action-journal rule, `recoverUnsettled`; a4Gates.effectOwnerLost): a running effect of this
 * process whose executor is no longer pending, one whose owner process is gone on this host, or one whose owner's
 * liveness cannot be read (another host) and whose heartbeat is older than `staleAfterMs` is written EFFECT_FAILED:
 * process_lost. A pending executor is never swept, however long a synchronous step keeps its heartbeat from firing.
 * Returns the swept attempt ids.
 */
export function sweepA4Effects(store: A4Store, staleAfterMs = DEFAULT_ACTION_STALE_AFTER_MS, only?: { projectId: string; executionId: string }): string[] {
  const staleBefore = Date.now() - staleAfterMs;
  return store.runningEffects().filter((row) => (only === undefined || (row.project_id === only.projectId && row.execution_id === only.executionId))
    && effectOwnerLost(row, staleBefore)).flatMap((row) => {
    try {
      settleEffect(store, row.project_id, row.effect_id, "EFFECT_FAILED", { error: "process_lost" });
      return [row.effect_id];
    } catch {
      return [];
    }
  });
}

/**
 * Retry (owner; design §6.5): only for effects A4 or the gate's quorum consumes, and only when the chain has a failure
 * and no finish for this execution id, no attempt of it is still running (the retry first settles lost ones), and the engine grant, if
 * consumed, was consumed by this execution id; one not consumed yet is verified as at `complete` (verifyAndConsumeEffect:
 * an expired, denied or cancelled grant, or an approver since revoked or removed, is refused). On a grant already consumed,
 * or the gate's own quorum, a caller that quorum counted is refused (409 SOD_VIOLATION; plan rule 9, assertCallerNotCounted),
 * since an inline attempt delivers to its caller. A second failure needs a new revision (409 EFFECT_NOT_RETRYABLE), and a
 * failure whose stage was redone since its attempt started is cleared, not retried (409 A4_GATE_STALE). A new attempt with the same execution
 * id; executors that consume their own grant re-open the effect gate instead, and `complete` on the consumed gate runs
 * them again (`rerunExecutorEffect`).
 */
export function retryEffect(store: A4Store, projectId: string, input: A4Call & { attemptId: string; expectedHeadSeq: number }): { result: A4TransitionResult; attemptId: string } {
  const principal = livePrincipal(store, input);
  assertOwnerMode(store.workspace, "a4 complete");
  const now = Date.now();
  const nextAttempt = randomId("a4e");
  // A dead or silent earlier attempt of this execution is settled first, as amc-runtime under the liveness rule, so the
  // retry rule sees its failure; the head the client saw moves by exactly those rows (anything else is still stale).
  const executionId0 = String(startedLink(store.readChain(projectId), input.attemptId).body.executionId);
  const swept = sweepA4Effects(store, DEFAULT_ACTION_STALE_AFTER_MS, { projectId, executionId: executionId0 }).length;
  const result = governed(store, projectId, principal, { ...input, expectedHeadSeq: input.expectedHeadSeq + swept, response: { attemptId: nextAttempt } }, (ts, load) => {
    const state = load(now);
    const started = startedLink(state.chain, input.attemptId);
    const def = effectDef(String(started.body.effect));
    def.preflight?.(store.workspace, principal, state.project.agent_id);
    const executionId = String(started.body.executionId);
    const approvalRequestId = String(started.body.approvalRequestId);
    if (def.consumes === "executor") throw fail(409, "EFFECT_NOT_RETRYABLE", "This executor consumes its own grant; re-open the effect gate, then complete runs it again.");
    const runs = state.chain.filter((link) => link.body.executionId === executionId);
    if (!runs.some((link) => link.kind === "EFFECT_FAILED") || runs.some((link) => link.kind === "EFFECT_FINISHED")) {
      throw fail(409, "EFFECT_NOT_RETRYABLE", "Only a failed, unfinished effect is retried.");
    }
    assertEffectResumable(store.ledger, def, executionId); // P2-12's rule (P2-37): a journaled external effect is settled first
    // Lost attempts were just swept; one still running is live, or could not be settled, and either way is not retried over.
    if (state.effects.some((row) => row.execution_id === executionId && row.state === "running")) {
      throw fail(409, "EFFECT_RUNNING", "A previous attempt may still be running; the sweeper settles it first.");
    }
    const row = gateRowOf(state, String(started.body.gateId));
    const failures = failuresOf(state.chain, row.gate_id, def.id);
    if (failures.length >= 2) throw fail(409, "EFFECT_NOT_RETRYABLE", "A second failure requires a new revision of the stage (design §6.5); reopen it.");
    assertNotRedone(state, row.stage, failures.at(-1));
    const consumed = def.consumes === "gate" ? null : loadApprovalConsumed({ workspace: store.workspace, agentId: state.project.agent_id, approvalRequestId });
    if (consumed !== null && consumed.executionId !== executionId) throw fail(409, "GRANT_ALREADY_USED", "The engine grant was consumed by another execution.");
    // Counted before this caller came (the gate's quorum, or a grant already consumed): rule 9 against the keys GATE_CONSUMED recorded.
    if ((consumed !== null || def.consumes === "gate") && callerExcluded(def)) {
      const body = state.chain.find((link) => link.kind === "GATE_CONSUMED" && link.body.gateId === row.gate_id)?.body;
      assertCallerNotCounted(def.consumes === "gate" ? body?.approverKeys : body?.effectApproverKeys, principal);
    }
    if (def.actionClass === "DEPLOY") checkDeploymentGrant(store.workspace, state, row, def.consumes === "gate" ? null : approvalRequestId);
    const { readiness, query } = evaluateFor(store, state, principal, input, row.stage, now);
    assertAllowed(readiness, "retryEffect");
    // Lost before step 0, the grant is still unconsumed and step 0 will consume it (markApprovalConsumed checks no status
    // or expiry), so it is verified as `complete` verified it: status and expiry, intent, live approvers, membership, SoD.
    if (consumed === null && def.consumes === "A4") {
      verifyAndConsumeEffect(store, state, { def, gate: row, approvalRequestId, callerKey: principal.key, regulated: isRegulated(state, query.floor) });
    }
    return { readiness, specs: { kind: "EFFECT_STARTED", stage: row.stage, revisionNo: row.revision_no,
      payload: { effectId: nextAttempt, effect: def.id, gateId: row.gate_id, executionId, approvalRequestId: started.body.approvalRequestId ?? null,
        retryOf: input.attemptId, ownerPid: process.pid, ownerHost: hostname(), heartbeatTs: ts },
      startEffect: { effectId: nextAttempt, gateId: row.gate_id, executionId, approvalRequestId: def.consumes === "gate" ? null : approvalRequestId } } };
  });
  return { result, attemptId: nextAttempt };
}
