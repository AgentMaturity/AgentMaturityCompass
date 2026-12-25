import { taskBodyHash, type NativeTaskDescriptor, type NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { approvedTrialMatches, matchesTrialConnection, trialContext, trialReview } from "../studio/nativeTrial.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { approvedExampleTransport, onDeviceTransport, ON_DEVICE_ORIGIN, ON_DEVICE_PATH } from "../llm/providers/onDevice.js";
import { checkEgress } from "../residency/checkEgress.js";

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
  let submitted: string | null = null, sent = false;

  // The parent changes the session id once after session/new. A resumed connection cannot re-arm the guard.
  const current = (sessionId: string) => {
    const pending = descriptors.read(taskId);
    if (!pending || !sessionId || opened !== sessionId || pending.sessionId !== sessionId ||
        !pending.pendingTurn || pending.closed || pending.archivedAt !== undefined || pending.validation ||
        pending.agentId !== agentId || pending.principalId !== principalId || pending.provider !== provider ||
        pending.model !== model || pending.dispatchSession?.digest !== task.dispatchSession?.digest || !pending.trial || taskBodyHash(pending.trial) !== taskBodyHash(trial) ||
        taskBodyHash(pending.submissions) !== taskBodyHash(task.submissions)) refused();
    checkContext();
  };
  const dispatch = (sessionId: string) => {
    if (!submitted || sent) refused();
    current(sessionId);
    sent = true;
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
          trialReview({ principalId, agentId, demo: false }, input, binding, task.dispatchSession).reviewDigest !== reviewDigest) refused();
      submitted = taskBodyHash(text);
    },
    dispatch,
    transport(sessionId: string, base: HttpTransport): HttpTransport {
      if (!trial.approvedPlan) return request => { dispatch(sessionId); return base(request); };
      if (base !== onDeviceTransport || !task.dispatchSession || !approvedTrialMatches(trial, provider, model)) return refused();
      const transport = approvedExampleTransport(async (text, system) => {
        if (taskBodyHash(text) !== submitted || system !== review.systemPrompt) return refused();
        dispatch(sessionId);
        const { verifyApprovedExample } = await import("../a4/a4DeviceReview.js");
        const confirm = () => {
          current(sessionId);
          if (!verifyApprovedExample(workspace, agentId, review.initiator, trial, submission.clientRequestId, task.dispatchSession)) refused();
          checkEgress({ workspace, channel: "provider", url: ON_DEVICE_ORIGIN + ON_DEVICE_PATH, providerId: provider }, transport);
        };
        confirm();
        return confirm;
      });
      return transport;
    }
  };
}
export type TrialGuard = ReturnType<typeof bindTrialWorker>;
