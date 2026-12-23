/**
 * Single local, tool-free examples after a successful Adapt activation. No ability to start a release or
 * to select another provider. A URL, a checked box or a signed policy on its own grants no authority.
 */
import { dispatchSessionActive, type DispatchSession } from "../auth/dispatchSession.js";
import { activeControlSnapshot, loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { planReviewIntent } from "../catalog/compiler/sign.js";
import { openLedger } from "../ledger/ledger.js";
import { onDeviceModel } from "../llm/providers/onDevice.js";
import { declaredStorageDestination } from "../residency/checkEgress.js";
import { loadDestinationRegistrySnapshot, loadPinnedDeploymentProfile } from "../residency/destinationRegistry.js";
import { reviewedDeviceModel } from "../residency/deviceDestination.js";
import type { TrialBinding } from "../studio/nativeTrialBinding.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { driftedSlots, loadA4State, signedA4Floor } from "./a4Gates.js";
import { liveRolesFor } from "./a4Identity.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import { verifiedLocalBackend } from "./a4RouteStore.js";
import { flatSlots } from "./a4Schema.js";
import { ensureA4Stages } from "./a4Stages.js";
import { readA4Store, refreshVolatileFacts, type A4Store } from "./a4Store.js";
import { verifyA4Chain } from "./a4Verify.js";
import { activatedGateOf } from "./adaptPolicy.js";
import { ACTIVATE_PLAN_EFFECT_ID, adaptCompletionConsumed, profileIdOf } from "./spec/adapt.js";
import { aspireSpecOf } from "./spec/aspire.js";

/** Also used on the project read. Do not write denial events just to decide whether to display an offer. */
export function approvedExample(store: A4Store, state: A4ReadinessState, creator?: string) {
  const { project, chain } = state, { workspace } = store;
  if (!creator?.startsWith("LOCAL_USER:") || project.created_by_key !== creator || project.stage !== "activate" ||
      project.hold || project.deployed_release_id || state.practice || store.storageHold || state.effects.some(row => row.state === "running")) return;
  try {
    const model = onDeviceModel();
    if (!model || !liveRolesFor(workspace, { authSource: "LOCAL_USER", userId: creator.slice("LOCAL_USER:".length) }).includes("OWNER")) return;
    const live = refreshVolatileFacts(workspace, project);
    if (live.readOnly !== false || live.freeze?.active !== false) return;
    const storage = loadDestinationRegistrySnapshot(workspace);
    if (storage.state !== "verified") return;
    const location = declaredStorageDestination(storage.registry)?.region;
    if (!location || reviewedDeviceModel(storage.registry, location.jurisdiction) !== model ||
      location.code !== "local-" + verifiedLocalBackend(workspace)) return;
    const snapshot = activeControlSnapshot(workspace);
    const plan = snapshot?.signed.plan;
    if (!snapshot || !plan || plan.profile.deployment?.deploymentId !== project.project_id ||
      plan.profile.profileId !== profileIdOf(project.project_id) || loadActiveCompiledPolicy(workspace)?.entrySha256 !== snapshot.entrySha256) return;
    loadPinnedDeploymentProfile(workspace, storage.registry, plan.profile.sha256);
    const gate = activatedGateOf(state, snapshot);
    if (!gate || gate.revision_no !== project.revision_no || adaptCompletionConsumed(state, gate.revision_no)?.body.gateId !== gate.gate_id) return;
    const approvalRequestId = snapshot.signed.approvalRequestId;
    const registrySha256 = storage.digestSha256;
    const intent = planReviewIntent(plan, registrySha256);
    const hash = sha256Hex(canonicalize(intent.intentPayload));
    if (!chain.some(row => row.kind === "EFFECT_GATE_OPENED" && row.body.gateId === gate.gate_id &&
        row.body.effect === ACTIVATE_PLAN_EFFECT_ID && row.body.approvalRequestId === approvalRequestId && row.body.intentHash === hash)) return;
    const revision = state.revisions.find(row => row.revision_no === gate.revision_no);
    const aspireRevision = aspireSpecOf(state).revisionNo;
    if (!revision || !aspireRevision) return;
    const slots = flatSlots(JSON.parse(revision.resource_digests_json));
    // Applying the plan itself advances this one slot. Check the new signed journal entry and all other original inputs.
    slots["plan.journalEntrySha256"] = snapshot.entrySha256;
    ensureA4Stages();
    if (driftedSlots(workspace, slots, project.agent_id).length) return;
    return { model, aspireRevision, approvalRequestId, registrySha256, planDigest: plan.digest, entrySha256: snapshot.entrySha256 };
  } catch { return; }
}

/** The worker reloads the exact signed project, even when a change happens while the local model starts. */
export function verifyApprovedExample(workspace: string, agentId: string, creator: string, trial: TrialBinding,
  requestId: string, session: DispatchSession | undefined): boolean {
  if (!trial.approvedPlan || !session) return false;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    signedA4Floor(workspace);
    const store = readA4Store(ledger);
    const state = loadA4State(store, trial.projectId, Date.now());
    if (state.project.head_digest !== trial.headDigest || state.project.head_seq !== trial.headSeq || state.project.agent_id !== agentId ||
        verifyA4Chain(ledger, trial.projectId).integrity.status !== "pass") return false;
    const offered = approvedExample(store, state, creator);
    return offered !== undefined && canonicalize(offered) === canonicalize(trial.approvedPlan) &&
      dispatchSessionActive(workspace, creator, requestId, session);
  } finally { ledger.close(); }
}
