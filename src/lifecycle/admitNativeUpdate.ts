import { publishNativeConnectorEvidence } from "../integrations/connectorPublication.js";
import { admitSessionAtOpen } from "../runtime/changeEnvelope.js";
import type { SessionService } from "../session/sessionService.js";
import { manifestDigest, type AgentVersionManifest } from "./versionManifest.js";
import { AntiRollbackError } from "../keys/highWater.js";
import type { EvidenceEvent } from "../types.js";
import { admittedEarlier, CANARY_ASSIGNMENT_AUDIT, CANARY_SHADOW_AUDIT, canaryArm, canaryStreamExists, candidateRefusal, readCanaryState, type CanaryState } from "./canaryPlan.js";
import { evaluateNativeUpdate, readNativeUpdatePolicy } from "./nativeUpdatePolicy.js";
import { UPDATE_POLICY_DECISION_AUDIT, UPDATE_POLICY_REFUSED } from "./updatePolicyEvidence.js";

export class NativeUpdatePolicyRefused extends Error {
  readonly code = UPDATE_POLICY_REFUSED;
  constructor(missing: string) {
    super(`Update policy refused this session. ${missing}`);
    this.name = "NativeUpdatePolicyRefused";
  }
}

/** Update policy can add a refusal to native admission. Its evidence uses the session's own signed writer. */
export function admitNativeUpdate(input: { workspace: string; agentId: string; manifest: () => AgentVersionManifest; nowTs: number;
  record?: SessionService["recordProjectedEvidence"]; harnessDigest?: () => string | null; inheritedFromSessionId?: string }): void {
  const { workspace, agentId, nowTs } = input;
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state === "absent") return;
  if (process.env.AMC_NO_SIGN === "1" || input.record === undefined) {
    throw new NativeUpdatePolicyRefused("Start a session that can sign its update decision.");
  }
  let manifest: AgentVersionManifest | null;
  try {
    const live = input.manifest();
    manifest = live.agentId === agentId ? live : null;
  } catch {
    manifest = null; // The policy decision names the unavailable version or signature.
  }
  const decision = evaluateNativeUpdate({ workspace, agentId, policy, manifest, nowTs });
  const meta = { ...decision, auditType: UPDATE_POLICY_DECISION_AUDIT, agentId, manifest,
    harnessDigest: input.harnessDigest?.() ?? null,
    ...(input.inheritedFromSessionId === undefined ? {} : { inheritedFromSessionId: input.inheritedFromSessionId }) };
  let committed: ReturnType<SessionService["recordProjectedEvidence"]>;
  try { committed = input.record({ eventType: "audit", payload: JSON.stringify(meta), meta }); }
  catch { throw new NativeUpdatePolicyRefused("AMC could not record the signed update decision."); }
  if (decision.decision === "refuse") {
    publishNativeConnectorEvidence(workspace, agentId, "UPDATE_POLICY_REFUSED", committed, { status: "REFUSED" });
    throw new NativeUpdatePolicyRefused(decision.missing ?? "Review the update policy and the running version.");
  }
}

/** A canary refusal travels as an update policy refusal, so Studio and ACP report it the same way. */
class CanaryRefused extends NativeUpdatePolicyRefused {
  constructor(reason: string) {
    super(reason);
    this.message = `Canary refused this session. ${reason}`;
    this.name = "CanaryRefused";
  }
}

function liveDigest(agentId: string, manifest: () => AgentVersionManifest): string | null {
  try {
    const live = manifest();
    return live.agentId === agentId ? manifestDigest(live) : null;
  } catch { return null; } // The assignment names the unidentified version and refuses.
}

/**
 * HP-42 canary gate. Records one signed assignment per session start while a canary is open. It refuses only a session
 * that presents the candidate version outside the candidate arm or after a hold, rollback, expiry or cap, and a session
 * whose version cannot be identified. It never refuses the baseline.
 */
function admitCanary(input: { workspace: string; agentId: string; sessionId: string; manifest: () => AgentVersionManifest; nowTs: number;
  record?: SessionService["recordProjectedEvidence"]; priorRows?: () => readonly EvidenceEvent[] }): void {
  const { workspace, agentId, sessionId } = input;
  let state: CanaryState | null;
  try { state = readCanaryState(workspace, agentId); }
  catch (error) {
    // Inert for a workspace that never planned a canary; a missing or forked stream behind a recorded mark refuses.
    if (!(error instanceof AntiRollbackError) && !canaryStreamExists(workspace, agentId)) return;
    throw new CanaryRefused("The signed canary record could not be verified. An owner can check it with amc audit monitoring canary status.");
  }
  if (state === null || state.change.status === "promoted") return;
  const versionDigest = liveDigest(agentId, input.manifest);
  // A resumed session on the same version keeps the admission it was given: a hold, expiry, cap or rollback stops new
  // sessions only. A session resumed on another version is gated again.
  if (admittedEarlier(input.priorRows?.() ?? [], state.change.plan.planId, versionDigest)) return;
  if (process.env.AMC_NO_SIGN === "1" || input.record === undefined) throw new CanaryRefused("Start a session that can sign its canary assignment.");
  const { plan, status } = state.change;
  const assignedArm = canaryArm(plan, sessionId);
  const ranArm = versionDigest === null ? "unknown" : versionDigest === plan.candidateVersionDigest ? "candidate"
    : versionDigest === plan.baselineVersionDigest ? "baseline" : "other";
  const reason = ranArm === "unknown" ? "The running version could not be identified while a canary is open."
    : ranArm === "candidate" ? candidateRefusal(workspace, state, assignedArm, sessionId, input.nowTs) : null;
  const meta = { auditType: CANARY_ASSIGNMENT_AUDIT, agentId, planId: plan.planId, planSequence: state.sequence, status,
    assignedArm, ranArm, versionDigest, decision: reason === null ? "admit" : "refuse", reason };
  try { input.record({ eventType: "audit", payload: JSON.stringify(meta), meta }); }
  catch { throw new CanaryRefused("AMC could not record the signed canary assignment."); }
  if (reason !== null) throw new CanaryRefused(reason);
}

/** HP-42 shadow run: what admission must hold the live composition to. Set only by `amc audit monitoring shadow run`. */
export interface ShadowAdmission { readonly planId: string; readonly candidateVersionDigest: string; readonly baselineSessionId: string }

/**
 * A shadow session in place of a canary assignment: the live version must be exactly the planned candidate, under the
 * same active canary that allows shadow runs. It writes a shadow row and no assignment row, so it never counts toward
 * the candidate cap, and drift reports leave it out of both arms.
 */
function admitShadow(input: { workspace: string; agentId: string; manifest: () => AgentVersionManifest; shadow: ShadowAdmission;
  nowTs: number; record: SessionService["recordProjectedEvidence"] }): void {
  const { workspace, agentId, shadow } = input;
  if (process.env.AMC_NO_SIGN === "1") throw new CanaryRefused("A shadow run needs a session that can sign its admission.");
  let state: CanaryState | null;
  try { state = readCanaryState(workspace, agentId); }
  catch { throw new CanaryRefused("The signed canary record could not be verified, so the shadow run was refused."); }
  const plan = state?.change.plan;
  const versionDigest = liveDigest(agentId, input.manifest);
  const reason = state === null || plan === undefined || state.change.status !== "active" || plan.planId !== shadow.planId
    ? "The canary this shadow run was planned under is no longer active."
    : !plan.shadow.enabled || plan.candidateVersionDigest !== shadow.candidateVersionDigest ? "The canary no longer allows this shadow run."
      : input.nowTs < plan.startAt || input.nowTs >= plan.endAt ? "The canary is outside its window, so it takes no shadow runs."
      : versionDigest !== plan.candidateVersionDigest
        ? `The run options did not compose the candidate version: they composed ${versionDigest ?? "an unidentified version"}. Give the candidate's exact agent-loop run options after --.`
        : null;
  const meta = { auditType: CANARY_SHADOW_AUDIT, agentId, planId: shadow.planId, baselineSessionId: shadow.baselineSessionId,
    candidateVersionDigest: shadow.candidateVersionDigest, versionDigest, decision: reason === null ? "admit" : "refuse", reason };
  try { input.record({ eventType: "audit", payload: JSON.stringify(meta), meta }); }
  catch { throw new CanaryRefused("AMC could not record the signed shadow admission."); }
  if (reason !== null) throw new CanaryRefused(reason);
}

/** Apply the update policy before lifecycle admission, sharing one lazily resolved manifest and open time. */
export function admitNativeSessionAtOpen(input: Parameters<typeof admitSessionAtOpen>[0] & {
  recordUpdate: SessionService["recordProjectedEvidence"];
  harnessDigest: () => string | null;
  sessionId: string;
  priorRows: () => readonly EvidenceEvent[];
  shadow?: ShadowAdmission | undefined;
}): ReturnType<typeof admitSessionAtOpen> {
  const { workspace, agentId, recordUpdate, harnessDigest, sessionId, priorRows, shadow } = input;
  const now = input.now ?? Date.now();
  let live: AgentVersionManifest | undefined;
  const manifest = () => (live ??= input.manifest());
  admitNativeUpdate({ workspace, agentId, manifest, nowTs: now, record: recordUpdate, harnessDigest });
  if (shadow === undefined) admitCanary({ workspace, agentId, sessionId, manifest, nowTs: now, record: recordUpdate, priorRows });
  else admitShadow({ workspace, agentId, manifest, shadow, nowTs: now, record: recordUpdate });
  return admitSessionAtOpen({ workspace, agentId, manifest, now });
}
