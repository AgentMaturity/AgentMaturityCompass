import { verifyRunManifest } from "../attest/runManifestVerification.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskView } from "../studio/nativeTaskTypes.js";
import type { TrialBinding } from "../studio/nativeTrial.js";
import { a4Fail } from "./a4Router.js";

type Setup = Pick<NativeTaskView, "provider" | "model">;
type Result = Awaited<ReturnType<NonNullable<NativeTaskService["trialManifest"]>>>;

function changed(): never {
  throw a4Fail(409, "A4_REPEAT_CHANGED", "This saved setup no longer matches a verified run. Open the draft to review the job, connection and checks again.");
}

/** The shortcut carries no authority. Reopen the original owner's signed task and verify its run.
 * A new account session may be used after a fresh review. No account binding, key or reply is copied. */
export async function checkTrialReference(service: NativeTaskService, actor: NativeTaskActor, setup: Setup, trial: TrialBinding) {
  if (!trial.repeatOf) return;
  try {
    if (!service.trialManifest || trial.practice || trial.connection === "sample") return changed();
    const { task } = service.poll(actor, trial.repeatOf);
    const prior = task.trial;
    if (!prior || prior.practice || !task.sessionId || task.archived || task.state !== "closed" || task.turnEndReason !== "complete" ||
        task.agentId !== actor.agentId || task.tools !== "none" || task.taskId !== trial.repeatOf ||
        task.provider !== setup.provider || task.model !== setup.model || prior.projectId !== trial.projectId ||
        prior.answersDigest !== trial.answersDigest || prior.packDigest !== trial.packDigest || prior.connection !== trial.connection ||
        prior.contextDigest !== trial.contextDigest || prior.checksDigest !== trial.checksDigest) return changed();
    const source = await service.trialManifest(actor, task.taskId, task.sessionId, trial.projectId);
    const run = verifyRunManifest(source.manifest, source.keyFingerprint);
    if (run.trial?.reviewDigest !== prior.reviewDigest || run.endings.length !== 1 || run.endings[0] !== "complete" ||
        run.requests.length !== 1 || run.requests[0]?.offeredTools?.length !== 0 || run.identity.agentId !== actor.agentId ||
        (prior.checksDigest && outcome(source) !== "passed")) return changed();
    return { taskId: task.taskId, earlier: outcome(source) };
  } catch { return changed(); }
}

function outcome(result: Result) {
  return "replyCheck" in result && result.replyCheck ? result.replyCheck.status : "no-automatic-check" as const;
}

/** This comparison is derived from two records. Failure to reopen an older record never blocks export of the new one. */
export async function trialComparison(service: NativeTaskService, actor: NativeTaskActor, taskId: string, current: Result) {
  try {
    const { task } = service.poll(actor, taskId);
    if (!task.trial?.repeatOf) return;
    const earlier = await checkTrialReference(service, actor, task, task.trial);
    if (earlier) return { ...earlier, now: outcome(current) };
  } catch { return { earlier: "unavailable" as const, now: outcome(current) }; }
}
