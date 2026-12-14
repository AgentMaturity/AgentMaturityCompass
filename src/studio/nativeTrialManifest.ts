import { exportRunManifest } from "../attest/runManifest.js";
import { verifyReplyCheck, verifyRunManifest } from "../attest/runManifestVerification.js";
import { readReplyCheck } from "../attest/replyLedger.js";
import type { ReplyProof } from "../attest/replyCheckSchema.js";
import { finishReplyCheck } from "./nativeReplyCheck.js";
import { practiceWindow } from "../diagnostic/practice/receipts.js";
import { completePractice, readPractice } from "../diagnostic/practice/recorder.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { verifyNativeTaskEvidence } from "./nativeTaskVerdict.js";
import { observeStudioPractice } from "./nativePractice.js";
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
  const { reviewDigest, headDigest, answersDigest, packDigest, connection, checksDigest } = task.trial;
  const stored = checksDigest ? readReplyCheck(workspace, trust, reviewDigest, checksDigest) : undefined;
  if (recordedOnly && !stored?.recordedManifest)
    throw new NativeTaskServiceError("TRIAL_UNFINISHED", 409, "The original signed reply check is unavailable.");
  const check = stored && { ...stored.check, ...(proof ? { proof } : {}) };
  const exported = exportRunManifest(workspace, sessionId, trust, { recordedManifest: stored?.recordedManifest, studio: {
    agentId: task.agentId, provider: task.provider, model: task.model, principalId: task.principalId,
    trial: { reviewDigest, headDigest, answersDigest, packDigest, connection, ...(check ? { check } : {}) }
  } });
  return exported;
}

/** A reservation stays incomplete if reconstruction fails or the verified snapshot changes. */
export async function finalizeReviewedTrial(workspace: string, task: NativeTaskDescriptor, trust: TrustContext) {
  const { sessionId, agentId, trial } = task;
  if (!sessionId || !trial || Date.now() - task.createdAt > 30 * 60_000) return;
  try {
    const before = loadSessionEventHistory({ workspace, sessionId, agentId, requireSealed: true }).storeHeadEventHash;
    const verdict = await verifyNativeTaskEvidence(workspace, sessionId, trust);
    if (verdict.verification !== "externally-anchored" && verdict.verification !== "anchored-prefix") return;
    const { manifest, keyFingerprint } = trialRecord(workspace, task, sessionId, trial.projectId, trust);
    if (trial.checksDigest) {
      await finishReplyCheck(workspace, task, { manifest, keyFingerprint }, before,
        proof => trialRecord(workspace, task, sessionId, trial.projectId, trust, { proof }).manifest);
      return;
    }
    const { selection, observation, head } = observeStudioPractice(workspace, task, verifyRunManifest(manifest, keyFingerprint));
    if (before === head) completePractice(workspace, trust, selection, observation);
  } catch { /* Keep the reservation as a visible gap. The signed task is verified separately. */ }
}

export function signedTrial(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext, options: { recordedOnly?: boolean } = {}) {
  const exported = trialRecord(workspace, task, sessionId, projectId, trust, options);
  if (task.trial?.checksDigest) {
    const run = verifyRunManifest(exported.manifest, exported.keyFingerprint);
    return { ...exported, replyCheck: verifyReplyCheck(run, exported.keyFingerprint) };
  }
  if (!task.trial?.practice) return exported;
  const run = verifyRunManifest(exported.manifest, exported.keyFingerprint);
  if (Date.now() - run.startedAt > practiceWindow) return { ...exported, practiceStatus: "expired" as const };
  try {
    const { selection, observation } = observeStudioPractice(workspace, task, run);
    return { ...exported, practiceStatus: "available" as const, practice: readPractice(workspace, trust, selection, observation) };
  } catch { return { ...exported, practiceStatus: "unavailable" as const }; }
}
