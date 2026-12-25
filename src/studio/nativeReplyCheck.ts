import { realpathSync } from "node:fs";
import jcs from "canonicalize";
import { openReplyChecker, type ReplyChecker } from "../attest/replyChecker.js";
import { checkerLifetime, type ReplyProof } from "../attest/replyCheckSchema.js";
import { recorderScope, saveReplyCheck } from "../attest/replyLedger.js";
import { verifyRunManifest } from "../attest/runManifestVerification.js";
import type { SessionEventHistory } from "../session/sessionEventHistory.js";
import type { TrustContext } from "../trust/trustContext.js";
import { commitStudioPractice, readClosingReply, settledTrialHistory } from "./nativePractice.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import type { TrialLaunch } from "./nativeTrial.js";

const pending = new Map<string, { worker: ReplyChecker; active: () => boolean; dispose: () => void }>();
const scope = (workspace: string, task: NativeTaskDescriptor) => JSON.stringify([workspace, task.taskId, task.trial?.reviewDigest]);

export async function reserveTrialCheck(workspace: string, task: NativeTaskDescriptor, trust: TrustContext,
  trial: TrialLaunch, signal: AbortSignal) {
  if (task.trial?.practice) return commitStudioPractice(workspace, task, trust);
  if (!task.trial?.checksDigest) return;
  const canonical = realpathSync(workspace);
  const id = scope(canonical, task);
  if (signal.aborted || pending.has(id) || pending.size >= 4)
    throw new NativeTaskServiceError("CHECK_BUSY", 409, "Finish the previous check before trying again.");
  const { checksDigest, reviewDigest } = task.trial;
  let worker: ReplyChecker | undefined;
  try {
    worker = await openReplyChecker(recorderScope(canonical, trust, reviewDigest, checksDigest), trial.checks);
    if (signal.aborted || pending.has(id) || pending.size >= 4) throw new Error("Checker unavailable.");
    trial.assertCurrent();
    if (realpathSync(workspace) !== canonical) throw new Error("Trial workspace changed.");
    saveReplyCheck(canonical, worker.setup);
    const expiresAt = worker.setup.issuedAt + checkerLifetime;
    let disposed = false;
    const active = () => !disposed && !signal.aborted && Date.now() < expiresAt;
    const timer = setTimeout(dispose, Math.max(0, expiresAt - Date.now()));
    timer.unref();
    function dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", dispose);
      worker?.close();
      if (pending.get(id)?.worker === worker) pending.delete(id);
    }
    signal.addEventListener("abort", dispose, { once: true });
    pending.set(id, { worker, active, dispose });
  } catch {
    worker?.close();
    throw new NativeTaskServiceError("CHECK_UNAVAILABLE", 409, "AMC could not start the reply checker. The model did not run. Check the recorder and restart Studio.");
  }
}

/** A lost process cannot be recreated after the fact. A later download can only verify what was recorded. */
export async function finishReplyCheck(workspace: string, task: NativeTaskDescriptor, exported: { manifest: unknown; keyFingerprint: string },
  before: SessionEventHistory, trust: TrustContext, sign: (proof: ReplyProof) => Promise<unknown>) {
  const id = scope(before.workspace, task);
  const reserved = pending.get(id);
  if (!reserved || !task.sessionId) return;
  pending.delete(id);
  try {
    const { worker } = reserved;
    const run = verifyRunManifest(exported.manifest, exported.keyFingerprint);
    if (jcs(run.trial?.check?.setup) !== jcs(worker.setup) || run.trial?.check?.proof) return;
    const { history, textBlocks } = await readClosingReply(workspace, task, run, trust, before);
    if (run.replies.length !== textBlocks.length) return;
    const { proof } = await worker.finish(exported.manifest, textBlocks);
    const checked = await settledTrialHistory(workspace, task, trust, history);
    // The one-use worker has exited. Cancellation or expiry during the final
    // history read must still prevent the operator recording its result.
    if (!reserved.active() || realpathSync(workspace) !== checked.workspace) return;
    const manifest = await sign(proof);
    if (!reserved.active() || realpathSync(workspace) !== checked.workspace) return;
    saveReplyCheck(checked.workspace, worker.setup, { proof, manifest });
  } finally { reserved.dispose(); }
}
