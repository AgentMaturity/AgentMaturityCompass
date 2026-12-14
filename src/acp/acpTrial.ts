import { taskBodyHash, type NativeTaskDescriptor, type NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { matchesTrialConnection, trialContext, trialReview } from "../studio/nativeTrial.js";

/** The parent supplies references. Authority comes from the current signed task and the exact reviewed input. */
export interface AcpReviewedTask {
  readonly digest: string;
  readonly provider: string;
  readonly model: string | null;
  readonly initiator: string;
  readonly systemPrompt: string;
}

function refused(): never {
  throw new Error("This worker no longer matches a pending reviewed Studio example. Review a new run.");
}

export function bindTrialWorker(workspace: string, descriptors: NativeTaskDescriptors, task: NativeTaskDescriptor, review: AcpReviewedTask) {
  const { agentId, principalId, provider, model, taskId, trial } = task;
  if (!trial || task.sessionId !== null || !task.pendingTurn || task.closed || task.demo || task.validation || task.detached ||
      review.digest !== trial.reviewDigest || review.provider !== provider || review.model !== model ||
      !review.initiator.startsWith("LOCAL_USER:") || principalId !== "session:" + review.initiator ||
      !matchesTrialConnection(provider, trial.connection)) return refused();
  const submission = task.submissions[0]!;
  const checkContext = () => {
    const context = trialContext(workspace, agentId, provider, trial.practice);
    if (context.contextDigest !== trial.contextDigest || context.systemPrompt !== review.systemPrompt) refused();
  };
  checkContext();
  let opened: string | null = null;
  let submitted = false, sent = false;

  // The parent changes the session id once after session/new. A resumed connection cannot re-arm the guard.
  const current = (sessionId: string) => {
    const pending = descriptors.read(taskId);
    if (!pending || !sessionId || opened !== sessionId || pending.sessionId !== sessionId ||
        !pending.pendingTurn || pending.closed || pending.archivedAt !== undefined || pending.validation ||
        pending.agentId !== agentId || pending.principalId !== principalId || pending.provider !== provider ||
        pending.model !== model || !pending.trial || taskBodyHash(pending.trial) !== taskBodyHash(trial) ||
        taskBodyHash(pending.submissions) !== taskBodyHash(task.submissions)) refused();
    checkContext();
  };
  return {
    open(sessionId: string): void {
      if (!sessionId || opened !== null) refused();
      opened = sessionId;
    },
    prompt(sessionId: string, text: string): void {
      if (submitted || !text) refused();
      current(sessionId);
      const input = { agentId, clientRequestId: submission.clientRequestId, provider, ...(model === null ? {} : { model }),
        tools: "none", maxSteps: 1, maxTokens: 1024, prompt: text } as const;
      const { reviewDigest, ...binding } = trial;
      if (taskBodyHash(input) !== submission.bodyHash ||
          trialReview({ principalId, agentId, demo: false }, input, binding).reviewDigest !== reviewDigest) refused();
      submitted = true;
    },
    dispatch(sessionId: string): void {
      if (!submitted || sent) refused();
      current(sessionId);
      sent = true;
    }
  };
}
export type TrialGuard = ReturnType<typeof bindTrialWorker>;
