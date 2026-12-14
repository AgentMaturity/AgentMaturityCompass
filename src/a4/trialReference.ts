import { verifyReplyCheck, verifyRunManifest } from "../attest/runManifestVerification.js";
import { compareGuidedRuns } from "../attest/compareGuidedRuns.js";
import { replyRules } from "../attest/replyCheckSchema.js";
import { z } from "zod";
import type { NativeTaskActor, NativeTaskService, NativeTaskView } from "../studio/nativeTaskTypes.js";
import { trialChecksDigest, type TrialBinding } from "../studio/nativeTrial.js";
import { projectComments } from "./a4Comments.js";
import { a4Fail, type A4Route } from "./a4Router.js";

type Setup = Pick<NativeTaskView, "provider" | "model">;
type Result = Awaited<ReturnType<NonNullable<NativeTaskService["trialManifest"]>>>;

function changed(): never {
  throw a4Fail(409, "A4_REPEAT_CHANGED", "This saved setup no longer matches a verified run. Open the draft to review the job, connection and checks again.");
}

const shortcut = "trial-shortcut-v1";
// The flag controls an extra reminder in Studio only. Authorization still
// requires the original run, its exact rules and the owner's current decision.
const note = z.strictObject({ taskId: z.string(), checks: replyRules.optional(), fromStarter: z.boolean().optional() })
  .refine(value => value.fromStarter === undefined || !!value.checks?.include);

/** Only the creator's latest assessment and later opt-in are eligible.
 * Withdrawing either blocks new requests without rewriting earlier comparisons. */
export function requireActiveShortcut(route: A4Route, creator: string, trial: TrialBinding) {
  if (!trial.repeatOf) return;
  const decision = "trial-" + trial.repeatOf;
  const comments = projectComments(route, trial.projectId, [decision, shortcut])
    .filter(row => row.authorKey === creator && row.via === "studio");
  const latest = comments.at(-1);
  const assessment = comments.filter(row => row.cardId === decision).at(-1);
  if (latest?.cardId !== shortcut || !latest.body ||
      assessment?.body !== `My assessment of trial ${trial.repeatOf} — Meets my check`) return changed();
  try {
    const saved = note.parse(JSON.parse(latest.body));
    if (saved.taskId === trial.repeatOf && trialChecksDigest(saved.checks) === trial.checksDigest) return;
  } catch { /* Removed, unavailable or invalid notes are not reusable. */ }
  return changed();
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
    return { taskId: task.taskId, earlier: outcome(source), run, key: source.keyFingerprint };
  } catch { return changed(); }
}

function outcome(result: Result) {
  return "replyCheck" in result ? result.replyCheck?.status ?? "unavailable" as const : "no-automatic-check" as const;
}

/** This comparison is derived from two records. Failure to reopen an older record never blocks export of the new one. */
export async function trialComparison(service: NativeTaskService, actor: NativeTaskActor, taskId: string, current: Result) {
  try {
    const { task } = service.poll(actor, taskId);
    if (!task.trial?.repeatOf) return;
    const source = await checkTrialReference(service, actor, task, task.trial);
    if (!source) return;
    const run = verifyRunManifest(current.manifest, current.keyFingerprint);
    if (run.trial?.reviewDigest !== task.trial.reviewDigest) return;
    const changes = compareGuidedRuns(
      { run: source.run, verdict: verifyReplyCheck(source.run, source.key) },
      { run, verdict: verifyReplyCheck(run, current.keyFingerprint) });
    return { taskId: source.taskId, earlier: source.earlier, now: outcome(current), ...(changes ? { changes } : {}) };
  } catch { return { earlier: "unavailable" as const, now: outcome(current) }; }
}
