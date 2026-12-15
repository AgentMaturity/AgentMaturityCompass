/**
 * Show people exactly what the current Adapt gate names, without attempting
 * storage admission. A display read should never manufacture a denied action.
 */
import { planReviewIntent } from "../catalog/compiler/sign.js";
import { declaredStorageDestination } from "../residency/checkEgress.js";
import { loadDestinationRegistrySnapshot, loadPinnedDeploymentProfile } from "../residency/destinationRegistry.js";
import { OFFLINE_REHEARSAL } from "../residency/types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import { A4StoreError } from "./a4Store.js";
import { boundPlanOf } from "./adaptPolicy.js";
import { ACTIVATE_PLAN_EFFECT_ID } from "./spec/adapt.js";

export function planStorageView(workspace: string, state: A4ReadinessState) {
  if (state.project.stage !== "adapt") return undefined;
  const revision = state.project.revision_no;
  const opened = [...state.chain].reverse().find(row => row.kind === "EFFECT_GATE_OPENED" &&
    row.revisionNo === revision && row.body.effect === ACTIVATE_PLAN_EFFECT_ID);
  const unavailable = { status: "SETTINGS_UNAVAILABLE" as const, matchesReview: false };
  try {
    const snapshot = loadDestinationRegistrySnapshot(workspace);
    if (snapshot.state !== "verified") return undefined;
    const { registry, digestSha256 } = snapshot;
    const selected = declaredStorageDestination(registry);
    if (!selected?.region) return unavailable;
    const { plan } = boundPlanOf(state, state.project);
    const channels = [...new Set(registry.destinations.flatMap(row => [...row.channels]))].sort();
    const providers = registry.destinations.filter(row => row.channels.includes("provider"));
    const declared = {
      offlineOnly: providers.length === 1 && providers[0]?.destinationId === OFFLINE_REHEARSAL,
      destinationId: selected.destinationId, jurisdiction: selected.region.jurisdiction, region: selected.region.code,
      registrySha256: digestSha256, channels, providerAccess: channels.includes("provider"),
      destinations: registry.destinations.map(row => ({ id: row.destinationId, channels: row.channels,
        jurisdiction: row.region?.jurisdiction ?? null, region: row.region?.code ?? null }))
    };
    try { loadPinnedDeploymentProfile(workspace, registry, plan.profile.sha256); }
    catch { return { ...declared, status: "PROFILE_REQUIRED" as const, matchesReview: false }; }
    const intent = planReviewIntent(plan, digestSha256);
    const matchesReview = opened?.body.intentHash === sha256Hex(canonicalize(intent.intentPayload));
    return { ...declared, status: !opened ? "CONFIGURED" as const : matchesReview ? "REVIEWED_SETTINGS" as const : "REVIEW_CHANGED" as const,
      approvalRequestId: opened?.body.approvalRequestId ?? null, matchesReview };
  } catch (error) {
    if (!opened && error instanceof A4StoreError && error.code === "PLAN_NOT_BOUND") return undefined;
    return unavailable;
  }
}

export function assertCurrentStorageVote(workspace: string, state: A4ReadinessState, approvalId: string): void {
  const view = planStorageView(workspace, state);
  if (!view?.matchesReview || !("approvalRequestId" in view) || view.approvalRequestId !== approvalId) {
    throw new A4StoreError(409, "A4_PLAN_STORAGE_HELD", "Storage settings changed. Check them and open a new plan review.");
  }
}
