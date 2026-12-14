import { exportRunManifest } from "../attest/runManifest.js";
import { verifyRunManifest } from "../attest/runManifestVerification.js";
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
function trialRecord(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext) {
  if (task.sessionId !== sessionId || task.trial?.projectId !== projectId || !task.principalId.startsWith("session:LOCAL_USER:"))
    throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "No matching example was found.");
  if (!task.closed || task.pendingTurn || task.lastFailure)
    throw new NativeTaskServiceError("TRIAL_UNFINISHED", 409, "Finish the example and verify its record first.");
  const { reviewDigest, headDigest, answersDigest, packDigest, connection } = task.trial;
  const exported = exportRunManifest(workspace, sessionId, trust, { studio: {
    agentId: task.agentId, provider: task.provider, model: task.model, principalId: task.principalId,
    trial: { reviewDigest, headDigest, answersDigest, packDigest, connection }
  } });
  return exported;
}

/** A practice reservation stays incomplete if reconstruction fails or the verified snapshot changes.
 * Practice availability is independent of the task's own verification and export. */
export async function finalizeStudioPractice(workspace: string, task: NativeTaskDescriptor, trust: TrustContext) {
  const { sessionId, agentId, trial } = task;
  if (!sessionId || !trial?.practice || Date.now() - task.createdAt > 30 * 60_000) return;
  try {
    const before = loadSessionEventHistory({ workspace, sessionId, agentId, requireSealed: true }).storeHeadEventHash;
    const verdict = await verifyNativeTaskEvidence(workspace, sessionId, trust);
    if (verdict.verification !== "externally-anchored" && verdict.verification !== "anchored-prefix") return;
    const { manifest, keyFingerprint } = trialRecord(workspace, task, sessionId, trial.projectId, trust);
    const { selection, observation, head } = observeStudioPractice(workspace, task, verifyRunManifest(manifest, keyFingerprint));
    if (before === head) completePractice(workspace, trust, selection, observation);
  } catch { /* Keep the reservation as a visible gap. The signed task is verified separately. */ }
}

export function signedTrial(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext) {
  const exported = trialRecord(workspace, task, sessionId, projectId, trust);
  if (!task.trial?.practice) return exported;
  const run = verifyRunManifest(exported.manifest, exported.keyFingerprint);
  if (Date.now() - run.startedAt > practiceWindow) return { ...exported, practiceStatus: "expired" as const };
  try {
    const { selection, observation } = observeStudioPractice(workspace, task, run);
    return { ...exported, practiceStatus: "available" as const, practice: readPractice(workspace, trust, selection, observation) };
  } catch { return { ...exported, practiceStatus: "unavailable" as const }; }
}
