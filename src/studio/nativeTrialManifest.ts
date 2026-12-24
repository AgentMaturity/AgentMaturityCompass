import { sha256Hex } from "../utils/hash.js";
import { replyFileTarget } from "../attest/runManifestSchema.js";
import { exportRunManifest } from "../attest/runManifest.js";
import { verifyRunWithReply, verifyRunManifest } from "../attest/runManifestVerification.js";
import { readReplyCheck } from "../attest/replyLedger.js";
import type { ReplyProof } from "../attest/replyCheckSchema.js";
import { finishReplyCheck } from "./nativeReplyCheck.js";
import { practiceWindow } from "../diagnostic/practice/receipts.js";
import { completePractice, readPractice } from "../diagnostic/practice/recorder.js";
import { verifyNativeTaskEvidence } from "./nativeTaskVerdict.js";
import { observeStudioPractice, settledTrialHistory, whenSettled } from "./nativePractice.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

/** The owner check and signature validation on the descriptor precede this call.
 * Bind to the recorded task even if its original draft has since advanced. */
function trialRecord(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext, { proof, recordedOnly = false }: { proof?: ReplyProof; recordedOnly?: boolean } = {}) {
  if (task.sessionId !== sessionId || task.trial?.projectId !== projectId || !task.principalId.startsWith("session:LOCAL_USER:"))
    throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "No matching example was found.");
  if (!task.closed || task.pendingTurn || task.lastFailure)
    throw new NativeTaskServiceError("TRIAL_UNFINISHED", 409, "Finish the example and verify its record first.");
  const { reviewDigest, headDigest, answersDigest, packDigest, connection, checksDigest, approvedPlan } = task.trial;
  const approval = approvedPlan && { planDigest: approvedPlan.planDigest, entrySha256: approvedPlan.entrySha256,
    registrySha256: approvedPlan.registrySha256, approvalRequestSha256: sha256Hex(approvedPlan.approvalRequestId) };
  const stored = checksDigest ? readReplyCheck(workspace, trust, reviewDigest, checksDigest) : undefined;
  if (recordedOnly && !stored?.recordedManifest)
    throw new NativeTaskServiceError("TRIAL_UNFINISHED", 409, "The original signed reply check is unavailable.");
  const check = stored && { ...stored.check, ...(proof ? { proof } : {}) };
  const exported = exportRunManifest(workspace, sessionId, trust, { recordedManifest: stored?.recordedManifest, studio: {
    agentId: task.agentId, provider: task.provider, model: task.model, principalId: task.principalId, practice: !!task.trial.practice,
    trial: { reviewDigest, headDigest, answersDigest, packDigest, connection, ...(approval ? { approval } : {}), ...(check ? { check } : {}) }
  } });
  return exported;
}

/** A reservation stays incomplete if reconstruction fails or the verified snapshot changes. */
export async function finalizeReviewedTrial(workspace: string, task: NativeTaskDescriptor, trust: TrustContext) {
  const { sessionId, trial } = task;
  if (!sessionId || !trial || Date.now() - task.createdAt > 30 * 60_000) return;
  try {
    const before = await settledTrialHistory(workspace, task, trust);
    const verdict = await verifyNativeTaskEvidence(before.workspace, sessionId, trust);
    if (verdict.verification !== "externally-anchored" && verdict.verification !== "anchored-prefix") return;
    const { manifest, keyFingerprint } = await whenSettled(() => trialRecord(before.workspace, task, sessionId, trial.projectId, trust));
    if (trial.checksDigest) {
      await finishReplyCheck(workspace, task, { manifest, keyFingerprint }, before, trust,
        proof => whenSettled(() => trialRecord(before.workspace, task, sessionId, trial.projectId, trust, { proof }).manifest));
      return;
    }
    const { selection, observation } = observeStudioPractice(workspace, task, verifyRunManifest(manifest, keyFingerprint), trust, before);
    completePractice(before.workspace, trust, selection, observation);
  } catch { /* Keep the reservation as a visible gap. The signed task is verified separately. */ }
}

export function signedTrial(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext, options: { recordedOnly?: boolean } = {}) {
  const record = trialRecord(workspace, task, sessionId, projectId, trust, options);
  const { run, verdict } = verifyRunWithReply(record.manifest, record.keyFingerprint);
  const replyTextSha256 = replyFileTarget(run, verdict)?.digest;
  const exported = { ...record, ...(replyTextSha256 ? { replyTextSha256 } : {}) };
  if (task.trial?.checksDigest) return { ...exported, replyCheck: verdict,
    ...(verdict && run.trial?.check ? { replyRulesSha256: run.trial.check.setup.checksDigest } : {}) };
  if (!task.trial?.practice) return exported;
  if (Date.now() - run.startedAt > practiceWindow) return { ...exported, practiceStatus: "expired" as const };
  try {
    const { selection, observation } = observeStudioPractice(workspace, task, run, trust);
    return { ...exported, practiceStatus: "available" as const, practice: readPractice(workspace, trust, selection, observation, record.keyFingerprint) };
  } catch { return { ...exported, practiceStatus: "unavailable" as const }; }
}
