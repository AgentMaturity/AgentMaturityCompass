import { exportRunManifest } from "../attest/runManifest.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

/** The owner check and signature validation on the descriptor precede this call.
 * Bind to the recorded task even if its original draft has since advanced. */
export function signedTrial(workspace: string, task: NativeTaskDescriptor, sessionId: string, projectId: string, trust: TrustContext) {
  if (task.sessionId !== sessionId || task.trial?.projectId !== projectId || !task.principalId.startsWith("session:LOCAL_USER:"))
    throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "No matching example was found.");
  if (!task.closed || task.pendingTurn || task.lastFailure)
    throw new NativeTaskServiceError("TRIAL_UNFINISHED", 409, "Finish the example and verify its record first.");
  const { reviewDigest, headDigest, answersDigest, packDigest, connection } = task.trial;
  return exportRunManifest(workspace, sessionId, trust, { studio: {
    agentId: task.agentId, provider: task.provider, model: task.model, principalId: task.principalId,
    trial: { reviewDigest, headDigest, answersDigest, packDigest, connection }
  } });
}
