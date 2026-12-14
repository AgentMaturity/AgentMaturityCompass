import type { RunManifest } from "../attest/runManifestVerification.js";
import { decodePicks, practiceBatch, profileDigest } from "../diagnostic/practice/profile.js";
import { commitment, practiceBatchId, type PracticeBinding } from "../diagnostic/practice/receipts.js";
import { reservePractice } from "../diagnostic/practice/recorder.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../session/eventPayload.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { foldSurfaceEntries } from "../session/surfaceProjection.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { taskBodyHash, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { trialReview } from "./nativeTrial.js";

function scope(task: NativeTaskDescriptor): PracticeBinding {
  const trial = task.trial;
  if (!trial?.practice || task.provider === "stub" || !task.model || trial.connection === "sample" || task.demo ||
      task.tools !== "none" || task.submissions.length !== 1 || !task.principalId.startsWith("session:LOCAL_USER:"))
    throw new Error("This is not a reviewed practice run.");
  const batch = practiceBatchId(task.principalId, trial.projectId, task.submissions[0]!.clientRequestId);
  if (batch !== trial.practice) throw new Error("Practice has changed. Review the new rehearsal.");
  const series = commitment(["studio", profileDigest, task.principalId, task.agentId, task.provider, task.model,
    trial.projectId, trial.headDigest, trial.answersDigest, trial.packDigest, trial.connection, trial.contextDigest]);
  return { batch, series, source: "studio", review: trial.reviewDigest };
}

export function commitStudioPractice(workspace: string, task: NativeTaskDescriptor, trust: TrustContext) {
  reservePractice(workspace, trust, scope(task));
}

/** signedTrial has verified the task and its one complete, tool-free request. Join the exact prompt and
 * assistant blocks to that sealed session. Never grade a browser event, cached display string or upload. */
export function readTrialReply(workspace: string, task: NativeTaskDescriptor, run: RunManifest) {
  const { sessionId, agentId, principalId, provider, model } = task;
  const { reviewDigest, ...binding } = task.trial!;
  if (!sessionId || task.submissions.length !== 1 || task.demo || task.tools !== "none" || !run.trial || run.trial.reviewDigest !== reviewDigest || run.sessionSha256 !== sha256Hex(sessionId) ||
      run.identity.trigger?.kind !== "studio" || run.identity.agentId !== agentId || run.requests.length !== 1 ||
      run.requests[0]?.toolSchemaSha256 !== null || run.harnesses[0]?.tools?.length !== 0)
    throw new Error("Trial identity or request changed.");
  const history = loadSessionEventHistory({ workspace, sessionId, agentId, requireSealed: true });
  const events = history.events.map(row => evidenceWithOpenedMetadata(workspace, row));
  const users = foldSurfaceEntries(events).filter(entry => entry.role === "user");
  const blocks = events.filter(row => row.event_type === "assistant/block");
  if (users.length !== 1 || events.at(-1)?.event_hash !== run.sealEventHash ||
      commitment(blocks.map(row => row.payload_sha256)) !== commitment(run.replies))
    throw new Error("Trial evidence changed.");
  const text = (row: EvidenceEvent) => {
    const data = readEventPayload(workspace, row);
    if (data.status !== "ok" || sha256Hex(data.bytes) !== row.payload_sha256) throw new Error("Missing reply content.");
    return data.bytes.toString("utf8");
  };
  const prompt = text(events.find(row => row.id === users[0]!.sourceEventId)!);
  const submission = task.submissions[0]!;
  const input = { agentId, clientRequestId: submission.clientRequestId, provider, ...(model ? { model } : {}),
    tools: "none", maxSteps: 1, maxTokens: 1024, prompt } as const;
  if (taskBodyHash(input) !== submission.bodyHash ||
      trialReview({ principalId, agentId, demo: false }, input, binding).reviewDigest !== reviewDigest)
    throw new Error("The recorded challenge differs from the reviewed one.");
  const textBlocks = blocks.filter(row => (JSON.parse(row.meta_json) as { blockKind?: string }).blockKind === "text").map(text);
  return { textBlocks, head: history.storeHeadEventHash, prompt };
}

export function observeStudioPractice(workspace: string, task: NativeTaskDescriptor, run: RunManifest) {
  const selection = scope(task);
  const { textBlocks, head, prompt } = readTrialReply(workspace, task, run);
  if (!prompt.endsWith("\n" + practiceBatch(selection.batch).prompt)) throw new Error("The practice challenge changed.");
  const reply = textBlocks.join("");
  return { selection, head, observation: {
    startedAt: run.startedAt, endedAt: run.endedAt, sourceId: run.sessionSha256,
    record: commitment(run), picks: decodePicks(selection.batch, reply)
  } };
}
