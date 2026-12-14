import jcs from "canonicalize";
import { openReplyChecker, type ReplyChecker } from "../attest/replyChecker.js";
import { checkerLifetime, type ReplyProof } from "../attest/replyCheckSchema.js";
import { recorderScope, saveReplyCheck } from "../attest/replyLedger.js";
import { verifyRunManifest } from "../attest/runManifestVerification.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import type { TrustContext } from "../trust/trustContext.js";
import { commitStudioPractice, readTrialReply } from "./nativePractice.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import type { TrialLaunch } from "./nativeTrial.js";

const pending = new Map<string, { worker: ReplyChecker; dispose: () => void }>();
const scope = (workspace: string, task: NativeTaskDescriptor) => JSON.stringify([workspace, task.taskId, task.trial?.reviewDigest]);

export async function reserveTrialCheck(workspace: string, task: NativeTaskDescriptor, trust: TrustContext,
  trial: TrialLaunch, signal: AbortSignal) {
  if (task.trial?.practice) return commitStudioPractice(workspace, task, trust);
  if (!task.trial?.checksDigest) return;
  const id = scope(workspace, task);
  if (signal.aborted || pending.has(id) || pending.size >= 4)
    throw new NativeTaskServiceError("CHECK_BUSY", 409, "Finish the previous check before trying again.");
  const { checksDigest, reviewDigest } = task.trial;
  let worker: ReplyChecker | undefined;
  try {
    worker = await openReplyChecker(recorderScope(workspace, trust, reviewDigest, checksDigest), trial.checks);
    if (signal.aborted || pending.has(id) || pending.size >= 4) throw new Error("Checker unavailable.");
    trial.assertCurrent();
    saveReplyCheck(workspace, worker.setup);
    const timer = setTimeout(dispose, checkerLifetime);
    timer.unref();
    function dispose() {
      clearTimeout(timer);
      signal.removeEventListener("abort", dispose);
      worker?.close();
      if (pending.get(id)?.worker === worker) pending.delete(id);
    }
    signal.addEventListener("abort", dispose, { once: true });
    pending.set(id, { worker, dispose });
  } catch {
    worker?.close();
    throw new NativeTaskServiceError("CHECK_UNAVAILABLE", 409, "AMC could not start the reply checker. The model did not run. Check the recorder and restart Studio.");
  }
}

/** A lost process cannot be recreated after the fact. A later download can only verify what was recorded. */
export async function finishReplyCheck(workspace: string, task: NativeTaskDescriptor, exported: { manifest: unknown; keyFingerprint: string },
  before: string, sign: (proof: ReplyProof) => unknown) {
  const id = scope(workspace, task);
  const reserved = pending.get(id);
  if (!reserved || !task.sessionId) return;
  pending.delete(id);
  try {
    const { worker } = reserved;
    const run = verifyRunManifest(exported.manifest, exported.keyFingerprint);
    if (jcs(run.trial?.check?.setup) !== jcs(worker.setup) || run.trial?.check?.proof) return;
    const { head, textBlocks } = readTrialReply(workspace, task, run);
    if (head !== before || run.replies.length !== textBlocks.length) return;
    const { proof } = await worker.finish(exported.manifest, textBlocks);
    const after = loadSessionEventHistory({ workspace, sessionId: task.sessionId, agentId: task.agentId, requireSealed: true });
    if (before === after.storeHeadEventHash) saveReplyCheck(workspace, worker.setup, { proof, manifest: sign(proof) });
  } finally { reserved.dispose(); }
}
