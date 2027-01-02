import type { ReplyVerdict } from "./replyCheckSchema.js";
import type { RunManifest } from "./runManifestSchema.js";

type CheckedRun = { run: RunManifest; verdict?: ReplyVerdict | null };

/**
 * Both callers verify the two run signatures and separate reply proofs first.
 * The recorded hashes cover the request body and reply text. They do not
 * identify a provider account, server implementation, or model revision.
 */
export function compareGuidedRuns(first: CheckedRun, second: CheckedRun) {
  const a = first.run, b = second.run;
  const before = first.verdict, after = second.verdict;
  if (!before || !after || !a.trial?.check?.proof || !b.trial?.check?.proof ||
      a.trial.approval?.planDigest !== b.trial.approval?.planDigest || a.trial.approval?.entrySha256 !== b.trial.approval?.entrySha256 ||
      a.trial.approval?.registrySha256 !== b.trial.approval?.registrySha256 ||
      a.trial.approval?.approvalRequestSha256 !== b.trial.approval?.approvalRequestSha256 ||
      a.trial.connection === "sample" || a.trial.connection !== b.trial.connection ||
      a.sessionSha256 === b.sessionSha256 || a.sessionRoot === b.sessionRoot ||
      a.trial.reviewDigest === b.trial.reviewDigest || a.endedAt > b.startedAt ||
      a.monitorFingerprint !== b.monitorFingerprint || a.identity.agentId !== b.identity.agentId ||
      a.identity.trigger?.kind !== "studio" || b.identity.trigger?.kind !== "studio" ||
      a.identity.credential !== "studio-session" || b.identity.credential !== "studio-session" ||
      a.identity.trigger.provider !== b.identity.trigger.provider ||
      a.identity.trigger.subjectSha256 !== b.identity.trigger.subjectSha256 ||
      a.trial.answersDigest !== b.trial.answersDigest || a.trial.packDigest !== b.trial.packDigest ||
      a.trial.check.setup.artifactFingerprint !== b.trial.check.setup.artifactFingerprint ||
      a.trial.check.setup.checksDigest !== b.trial.check.setup.checksDigest) return;
  // Guided manifests contain exactly one completed turn and one tool-free request.
  const left = a.requests[0]!, right = b.requests[0]!;
  if (left.providerId !== right.providerId || left.model !== right.model ||
      left.systemPromptSha256 !== right.systemPromptSha256 || left.settingsSha256 !== right.settingsSha256 ||
      before.detector !== after.detector || before.rules.length !== after.rules.length ||
      before.rules.some((rule, i) => rule.kind !== after.rules[i]!.kind)) return;
  const changed = (passed: boolean) => after.rules
    .filter((rule, i) => rule.passed === passed && before.rules[i]!.passed !== passed)
    .map(rule => rule.kind);
  return {
    request: left.requestSha256 === right.requestSha256 ? "same" : "changed",
    replyText: before.textDigest === after.textDigest ? "same" : "changed",
    rulesLost: changed(false), rulesGained: changed(true)
  } as const;
}
