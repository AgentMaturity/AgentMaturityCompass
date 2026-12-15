/**
 * A local workspace whose old catalog no longer matches cannot admit a normal
 * storage write. Read the original project through the diagnostic, read-only
 * ledger. Only the existing signed approval files and control journal can change.
 * No profile, agent, principal, tools, permissions or plan come from the caller.
 */
import { join } from "node:path";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { approvalRequestBindingDigest, listApprovalRequests } from "../approvals/approvalChainStore.js";
import { approvalStatusPayload, createApprovalForIntent, decideApprovalForIntent, verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { loadAdmittedCatalog } from "../catalog/admission/gate.js";
import { compileInputs } from "../catalog/compileInputs.js";
import { activateControlPlan, activeControlSnapshot } from "../catalog/compiler/activate.js";
import { assertCatalogRefresh, catalogApprovalRules, catalogRefreshIntent, changedSourceReferences } from "../catalog/compiler/catalogRefresh.js";
import { compilePlan, parseDeploymentProfile } from "../catalog/compiler/compile.js";
import { signPlan } from "../catalog/compiler/sign.js";
import { signingRoute } from "../crypto/signing/signer.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { assertOwnerMode } from "../mode/mode.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { assertEffectVoteAllowed, boundMemberApprovalKeys, checkedEffectApprovers } from "./a4Effects.js";
import { gateRowOf, livePrincipal, loadA4State } from "./a4Gates.js";
import { assertMember, liveRolesFor } from "./a4Identity.js";
import { a4Fail, assertQuery, callOf, readJson, type A4Route } from "./a4Router.js";
import { A4StoreError, refreshVolatileFacts } from "./a4Store.js";
import { verifyA4Chain } from "./a4Verify.js";
import { activationExecutionId, activationStorage, boundPlanOf } from "./adaptPolicy.js";
import { ACTIVATE_PLAN_EFFECT_ID, profileIdOf } from "./spec/adapt.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("request"), reviewDigest: hash }),
  z.strictObject({ action: z.enum(["approve", "deny", "apply"]), reviewDigest: hash,
    approvalRequestId: z.string().min(1).max(200), requestDigest: hash })
]);
type Input = z.infer<typeof inputSchema>;
const unavailable = () => a4Fail(409, "CATALOG_REFRESH_UNAVAILABLE",
  "This plan needs a full review. Keep work paused and ask a workspace owner to compare the original plan with this catalog.");
const stale = () => a4Fail(409, "CATALOG_REFRESH_STALE", "The plan or its review changed. Open the latest comparison before continuing.");
const forbidden = () => a4Fail(403, "CATALOG_REFRESH_FORBIDDEN", "This action needs a different eligible person signed in to this workspace.");

function validGrant(store: A4Route["store"], state: ReturnType<typeof loadA4State>, gate: ReturnType<typeof gateRowOf>,
  request: ReturnType<typeof listApprovalRequests>[number], intent: ReturnType<typeof catalogRefreshIntent>) {
  const approvalId = request.approvalRequestId;
  const verified = verifyApprovalForExecution({ workspace: store.workspace, approvalId, expectedAgentId: state.project.agent_id,
    expectedIntentId: intent.intentId, expectedIntentHash: sha256Hex(canonicalize(intent.intentPayload)),
    expectedToolName: intent.toolName, expectedActionClass: intent.actionClass });
  if (!verified.ok || !verified.approval || approvalRequestBindingDigest(verified.approval) !== approvalRequestBindingDigest(request)) return false;
  try {
    checkedEffectApprovers(store, state, { gate, approvalRequestId: approvalId, callerKey: `LOCAL_USER:${request.initiator}`, regulated: true }, verified.approval);
    return true;
  } catch (error) {
    if (!(error instanceof A4StoreError)) throw error;
    return false;
  }
}

function comparison(route: A4Route) {
  const { workspace, store } = route;
  if (store.storageHold !== "ACTIVE_PLAN_LOCK_MISMATCH") throw unavailable();
  const principal = livePrincipal(store, callOf(route));
  if (principal.authSource !== "LOCAL_USER") throw forbidden();
  assertOwnerMode(workspace, "catalog compile");
  if (signingRoute(workspace, "CONTROL_PLAN") !== "vault") throw unavailable();
  const snapshot = activeControlSnapshot(workspace);
  const before = snapshot?.signed.plan;
  const projectId = before?.profile.deployment?.deploymentId;
  if (!snapshot || !before || !projectId || before.profile.profileId !== profileIdOf(projectId)) throw unavailable();
  const state = loadA4State(store, projectId, Date.now());
  assertMember(state.members, principal, ["owner", "approver"]);
  const { project, chain } = state;
  const live = refreshVolatileFacts(workspace, project);
  if (live.readOnly !== false || live.freeze?.active !== false || project.hold || project.stage === "retired" ||
    state.effects.some(row => row.state === "running") || state.practice) throw unavailable();
  const { approvalPolicySha256, required } = catalogApprovalRules(workspace);
  const verification = verifyA4Chain(store.ledger, projectId, undefined, undefined, { mirror: false });
  if (verification.integrity.status !== "pass") throw unavailable();
  const finished = chain.find(link => link.kind === "EFFECT_FINISHED" && link.body.effect === ACTIVATE_PLAN_EFFECT_ID &&
    link.body.executionId === activationExecutionId(before) && link.body.approvalRequestId === snapshot.signed.approvalRequestId);
  const started = finished && chain.find(link => link.kind === "EFFECT_STARTED" && link.body.effectId === finished.body.effectId &&
    link.body.effect === ACTIVATE_PLAN_EFFECT_ID && link.body.executionId === finished.body.executionId);
  if (typeof started?.body.gateId !== "string") throw unavailable();
  const gate = gateRowOf(state, started.body.gateId);
  if (boundPlanOf(state, gate).plan.digest !== before.digest) throw unavailable();
  const revision = state.revisions.find(row => row.revision_no === gate.revision_no);
  if (!revision) throw unavailable();
  const profile = parseDeploymentProfile((JSON.parse(revision.spec_json) as { profile: unknown }).profile);
  if (profile.exceptions.length || profile.mergeExceptions?.length) throw unavailable();
  const catalog = loadAdmittedCatalog();
  const next = compilePlan({ profile, catalog, asOf: new Date().toISOString(), ...compileInputs(workspace, profile) });
  assertCatalogRefresh(before, next);
  const refresh = { projectId, projectHead: project.head_digest, gateId: gate.gate_id, previousPlanDigest: before.digest,
    previousEntrySha256: snapshot.entrySha256, storageRegistrySha256: activationStorage(workspace, next, "held-comparison"), approvalPolicySha256 };
  const intent = catalogRefreshIntent(next, refresh);
  const reviewDigest = sha256Hex(canonicalize(intent.intentPayload));
  const agentId = project.agent_id;
  const request = listApprovalRequests({ workspace, agentId }).find(row => row.agentId === agentId && row.intentId === intent.intentId &&
    row.toolName === intent.toolName && row.actionClass === intent.actionClass &&
    row.requireDistinctUsers && row.requiredApprovals >= required && !!row.initiator && row.boundHashes.intentHash ===
      sha256Hex(canonicalize(catalogRefreshIntent(next, { ...refresh, requesterUserId: row.initiator }).intentPayload)));
  const current = request && approvalStatusPayload({ workspace, agentId, approvalId: request.approvalRequestId });
  const requestDigest = request ? approvalRequestBindingDigest(request) : null;
  const requester = request?.initiator === principal.userId;
  const owner = principal.roles.includes("OWNER");
  let invalid = false;
  if (request && current && (current.status === "PENDING" || current.status === "QUORUM_MET")) {
    const userId = request.initiator;
    const requesterLive = userId && liveRolesFor(workspace, { authSource: "LOCAL_USER", userId }).includes("OWNER");
    invalid = !requesterLive || (current.status === "QUORUM_MET" ? current.nextStep === "STOP" ||
      !validGrant(store, state, gate, request, catalogRefreshIntent(next, { ...refresh, requesterUserId: userId })) :
      boundMemberApprovalKeys(workspace, state, { approvalRequestId: request.approvalRequestId,
        bindingDigest: approvalRequestBindingDigest(request), excludedKeys: [gate.requested_by_key, `LOCAL_USER:${userId}`],
        regulated: true }).length !== current.quorum.received);
  }
  let canVote = false;
  if (request && !invalid && !requester && current?.status === "PENDING" && request.rolesAllowed.some(role => principal.roles.includes(role))) {
    try { assertEffectVoteAllowed(workspace, state, gate, request.approvalRequestId, principal, true); canVote = true; }
    catch (error) { if (!(error instanceof A4StoreError)) throw error; }
  }
  const view = {
    projectId, projectName: project.name, before: before.lock.catalog.version, after: next.lock.catalog.version,
    originalPlan: before.digest, updatedPlan: next.digest, policyDigest: before.runtimePolicy.policyDigest, reviewDigest,
    sourceChanges: changedSourceReferences(before, next), approvalPolicySha256, storageRegistrySha256: refresh.storageRegistrySha256,
    changedControls: next.requirements.filter((row, index) => row.controlDigest !== before.requirements[index]?.controlDigest)
      .map(row => ({ id: row.controlId, title: catalog.controls.get(row.controlId)?.title, applies: row.applicability })),
    requirementCount: next.requirements.length,
    canRequest: owner && (!current || !!invalid || ["EXPIRED", "DENIED", "CANCELLED", "CONSUMED"].includes(current.status)),
    canVote, canApply: owner && requester && !invalid && current?.status === "QUORUM_MET",
    requester, approvalRequestId: request?.approvalRequestId ?? null, requestDigest,
    status: invalid ? "STALE" : current?.status ?? "NEW", required: current?.quorum.required ?? required, received: invalid ? 0 : current?.quorum.received ?? 0,
    expiresAt: request?.expiresTs ?? null
  };
  const bound = { ...refresh, requesterUserId: principal.userId };
  return { view, refresh: bound, next, intent: catalogRefreshIntent(next, bound), state, gate, principal, agentId, request };
}

function act(route: A4Route, input: Input) {
  const { workspace, store } = route;
  const { view, refresh, next, intent, state, gate, principal, agentId, request } = comparison(route);
  if (input.reviewDigest !== view.reviewDigest) throw stale();
  route.assertAuthority?.();
  if (input.action === "request") {
    if (!view.canRequest) throw forbidden();
    createApprovalForIntent({
      workspace, agentId, ...intent, initiator: principal.userId, requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
      leaseConstraints: { scopes: [], routeAllowlist: [], modelAllowlist: [] },
      quorumFloor: { requiredApprovals: view.required, requireDistinctUsers: true }
    });
  } else {
    if (!request || input.approvalRequestId !== view.approvalRequestId || input.requestDigest !== view.requestDigest) throw stale();
    const approvalId = request.approvalRequestId;
    if (input.action === "apply") {
      if (!view.canApply) throw forbidden();
      if (!validGrant(store, state, gate, request, intent)) throw stale();
      const { signed } = signPlan({ workspace, plan: next, previous: null });
      const result = activateControlPlan({ workspace, signed, approvalRequestId: approvalId, reviewAgentId: agentId, refresh });
      return { ...view, status: "APPLIED", revision: result.revision, canApply: false };
    }
    if (!view.canVote) throw forbidden();
    decideApprovalForIntent({ workspace, agentId, approvalId, decision: input.action === "approve" ? "APPROVED" : "DENIED",
      mode: "EXECUTE", reason: `Catalog ${view.before} to ${view.after}, comparison ${view.reviewDigest}`,
      userId: principal.userId, username: principal.username, userRoles: [...principal.roles],
      expectedRequestDigestSha256: input.requestDigest, reviewerAuthentication: "authenticated", reviewedProjectPlan: true });
  }
  return comparison(route).view;
}

export async function handleCatalogRefresh(route: A4Route): Promise<void> {
  assertQuery(route.params, []);
  const input = route.method === "POST" ? (await readJson(route, inputSchema)).body : null;
  if (route.store.storageHold !== "ACTIVE_PLAN_LOCK_MISMATCH") throw unavailable();
  route.assertAuthority?.();
  try {
    const data = input ? withControlFileLock({ root: join(route.workspace, ".amc", "control-plan"), name: "catalog-review",
      operation: () => act(route, input) }) : comparison(route).view;
    apiSuccess(route.res, data);
  } catch (error) {
    if (error instanceof A4StoreError) throw error;
    throw unavailable();
  }
}
