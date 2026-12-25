/**
 * Show people exactly what the current Adapt gate names, without attempting
 * storage admission. A display read should never manufacture a denied action.
 */
import { planReviewIntent } from "../catalog/compiler/sign.js";
import { declaredStorageDestination } from "../residency/checkEgress.js";
import { loadDestinationRegistrySnapshot, loadPinnedDeploymentProfile } from "../residency/destinationRegistry.js";
import { declaredAis, pageList } from "../residency/allowedAis.js";
import { reviewedDeviceModel } from "../residency/deviceDestination.js";
import { OFFLINE_REHEARSAL } from "../residency/types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { A4Principal, A4ReadinessV1 } from "./a4Schema.js";
import { assertMember } from "./a4Identity.js";
import { canRenewPlan, failedActivationGate } from "./a4Effects.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import { A4StoreError, type A4Store } from "./a4Store.js";
import { boundPlanOf } from "./adaptPolicy.js";
import { ACTIVATE_PLAN_EFFECT_ID } from "./spec/adapt.js";

function canInspectRoutes(state: A4ReadinessState, viewer: A4Principal | null | undefined) {
  if (!viewer) return false;
  try { assertMember(state.members, viewer, ["owner", "approver", "reviewer"]); return true; }
  catch { return false; }
}

type Completion = A4ReadinessV1["gates"]["completion"];

export function planStorageView(workspace: string, state: A4ReadinessState, completion: Completion,
  driftedSlots: readonly string[] | null, viewer?: A4Principal | null, store?: A4Store) {
  const retry = failedActivationGate(state);
  if (state.project.stage !== "adapt" && !retry) return undefined;
  if (retry && retry.gate.revision_no !== state.project.revision_no) {
    return { status: "REVISION_CHANGED" as const, approvalRequestId: null, matchesReview: false, canRenew: false };
  }
  const revision = state.project.revision_no;
  const opened = retry?.opened ?? [...state.chain].reverse().find(row => row.kind === "EFFECT_GATE_OPENED" &&
    completion?.status === "QUORUM_MET" && row.body.gateId === completion.gateId &&
    row.revisionNo === revision && row.body.effect === ACTIVATE_PLAN_EFFECT_ID);
  if ((opened || retry) && (!driftedSlots || driftedSlots.length > 0)) {
    return { status: "RESOURCE_DRIFTED" as const, approvalRequestId: null, matchesReview: false, canRenew: false };
  }
  const binding = { approvalRequestId: opened?.body.approvalRequestId ?? null,
    retryGateId: retry?.gate.gate_id ?? null, needsNewVote: retry?.needsNewVote ?? false };
  const unavailable = { ...binding, status: "SETTINGS_UNAVAILABLE" as const, matchesReview: false };
  try {
    const snapshot = loadDestinationRegistrySnapshot(workspace);
    if (snapshot.state !== "verified") return opened ? unavailable : undefined;
    const { registry, digestSha256 } = snapshot;
    const selected = declaredStorageDestination(registry);
    if (!selected?.region) return unavailable;
    const { plan } = boundPlanOf(state, retry?.gate ?? state.project);
    const channels = [...new Set(registry.destinations.flatMap(row => [...row.channels]))].sort();
    const mayReadScope = canInspectRoutes(state, viewer);
    const providers = registry.destinations.filter(row => row.channels.includes("provider"));
    const declared = { ...binding, ais: declaredAis(registry).map(ai => {
      const basis = mayReadScope && providers.find(row => row.destinationId === ai.id)?.transferBasis;
      return basis ? { ...ai, reference: basis.reference, reviewedBy: basis.reviewedBy } : ai;
    }), byHand: !pageList(registry),
      practice: providers.some(row => row.destinationId === OFFLINE_REHEARSAL),
      deviceModel: reviewedDeviceModel(registry, selected.region.jurisdiction),
      offlineOnly: providers.length === 1 && providers[0]?.destinationId === OFFLINE_REHEARSAL,
      destinationId: selected.destinationId, jurisdiction: selected.region.jurisdiction, region: selected.region.code,
      registrySha256: digestSha256, channels, providerAccess: channels.includes("provider"),
      destinations: registry.destinations.map(row => ({ id: row.destinationId, channels: row.channels,
        jurisdiction: row.region?.jurisdiction ?? null, region: row.region?.code ?? null,
        ...(mayReadScope ? { hosts: row.match.hosts, pathPrefixes: row.match.pathPrefixes ?? ["/"] } : {}) }))
    };
    try { loadPinnedDeploymentProfile(workspace, registry, plan.profile.sha256); }
    catch { return { ...declared, status: "PROFILE_REQUIRED" as const, matchesReview: false }; }
    const intent = planReviewIntent(plan, digestSha256);
    const matchesReview = !binding.needsNewVote && opened?.body.intentHash === sha256Hex(canonicalize(intent.intentPayload));
    const canRenew = Boolean(store && opened && canRenewPlan(store, state, String(opened.body.gateId), intent.intentPayload));
    return { ...declared, canRenew, status: !opened ? "CONFIGURED" as const : binding.needsNewVote ? "RETRY_REQUIRED" as const : matchesReview ? "REVIEWED_SETTINGS" as const : "REVIEW_CHANGED" as const,
      matchesReview };
  } catch (error) {
    if (!opened && error instanceof A4StoreError && error.code === "PLAN_NOT_BOUND") return undefined;
    return unavailable;
  }
}

export function assertCurrentStorageVote(workspace: string, state: A4ReadinessState, completion: Completion,
  driftedSlots: readonly string[] | null, approvalId: string): void {
  const view = planStorageView(workspace, state, completion, driftedSlots);
  if (view?.status === "RESOURCE_DRIFTED") {
    throw new A4StoreError(409, "RESOURCE_DRIFTED", "A policy or resource changed. Review the current settings in Adapt before deciding.");
  }
  if (!view?.matchesReview || !("approvalRequestId" in view) || view.approvalRequestId !== approvalId) {
    throw new A4StoreError(409, "A4_PLAN_STORAGE_HELD", "Storage settings changed. Check them and open a new plan review.");
  }
}
