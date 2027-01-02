import { realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { RunManifest } from "../attest/runManifestVerification.js";
import { decodePicks, practiceBatch, profileDigest } from "../diagnostic/practice/profile.js";
import { commitment, practiceBatchId, type PracticeBinding } from "../diagnostic/practice/receipts.js";
import { reservePractice } from "../diagnostic/practice/recorder.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../session/eventPayload.js";
import { loadSessionEventHistory, loadSessionEventHistoryWithTrust, type SessionEventHistory } from "../session/sessionEventHistory.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { foldSurfaceEntries } from "../session/surfaceProjection.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { taskBodyHash, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { SETTLE_MS } from "./nativeTaskReads.js";
import { trialReview } from "./nativeTrial.js";

function scope(task: NativeTaskDescriptor): PracticeBinding {
  const trial = task.trial;
  if (!trial?.practice || task.provider === "stub" || !task.model || trial.connection === "sample" || task.demo ||
      task.tools !== "none" || task.submissions.length !== 1 || !task.principalId.startsWith("session:LOCAL_USER:"))
    throw new Error("This is not a reviewed practice run.");
  const batch = practiceBatchId(task.principalId, trial.projectId, task.submissions[0]!.clientRequestId);
  if (batch !== trial.practice) throw new Error("Practice has changed. Review the new rehearsal.");
  // Codex selects its account and model outside AMC. A default label cannot establish continuity between turns.
  const series = commitment(["studio", profileDigest, task.principalId, task.agentId, task.provider, task.model,
    trial.projectId, trial.headDigest, trial.answersDigest, trial.packDigest, trial.connection, trial.contextDigest,
    ...(task.provider === "codex" ? [batch] : [])]);
  return { batch, series, source: "studio", review: trial.reviewDigest };
}

export function commitStudioPractice(workspace: string, task: NativeTaskDescriptor, trust: TrustContext) {
  reservePractice(workspace, trust, scope(task));
}

/** Another task may append while the verifier or reply checker runs. Accept that growth only
 * if the entire chain verifies, the prior prefix still ends at the same position, and the exact
 * sealed session (including its lifecycle record) is unchanged. */
function trialReader(workspace: string, task: Pick<NativeTaskDescriptor, "sessionId" | "agentId">,
  trust: TrustContext, previous?: SessionEventHistory) {
  const { agentId, sessionId } = task;
  if (!sessionId) throw new Error("Trial session unavailable.");
  const canonical = realpathSync(workspace);
  if (previous && previous.workspace !== canonical) throw new Error("Trial history changed while checking the reply.");
  return () => {
    if (realpathSync(workspace) !== canonical) throw new Error("Trial history changed while checking the reply.");
    const { history, verifiedStore } = loadSessionEventHistoryWithTrust({ workspace: canonical, sessionId, agentId, requireSealed: true }, trust);
    if (history.workspace !== canonical || realpathSync(workspace) !== canonical)
      throw new Error("Trial history changed while checking the reply.");
    if (previous && (history.historySha256 !== previous.historySha256 || history.backend !== previous.backend ||
        history.verification.trustRoot.monitorFingerprint !== previous.verification.trustRoot.monitorFingerprint ||
        verifiedStore.events[previous.verification.checkedStoreEventCount - 1]?.event_hash !== previous.storeHeadEventHash))
      throw new Error("Trial history changed while checking the reply.");
    return history;
  };
}

function movingSnapshot(error: unknown): boolean {
  return error instanceof SessionHistoryRefused && error.code === "CHANGED";
}

/** Synchronous readback never waits on a writer. */
export function trialHistory(...args: Parameters<typeof trialReader>) {
  const read = trialReader(...args);
  for (let attempt = 1; ; attempt++) {
    try { return read(); }
    catch (error) { if (attempt >= 3 || !movingSnapshot(error)) throw error; }
  }
}

/** A sibling can still be appending its last turn. Give it as long as every other reader does, without
 * blocking Studio. Retry only a discarded read. No checker or model retries. */
export async function whenSettled<T>(read: () => T): Promise<T> {
  const deadline = Date.now() + SETTLE_MS;
  for (let wait = 50; ; wait = Math.min(2 * wait, 800)) {
    try { return read(); }
    catch (error) { if (!movingSnapshot(error) || Date.now() + wait > deadline) throw error; }
    await delay(wait);
  }
}
export async function settledTrialHistory(...args: Parameters<typeof trialReader>) {
  return whenSettled(trialReader(...args));
}

/** signedTrial has verified the task and its one complete, tool-free request. Join the exact prompt and
 * assistant blocks to that sealed session. Never grade a browser event, cached display string or upload. */
export function readTrialReply(workspace: string, task: NativeTaskDescriptor, run: RunManifest,
  recheck?: { trust: TrustContext; before?: SessionEventHistory }) {
  const { sessionId, agentId } = task;
  if (!sessionId) throw new Error("Trial session unavailable.");
  const history = recheck ? trialHistory(workspace, task, recheck.trust, recheck.before)
    : loadSessionEventHistory({ workspace, sessionId, agentId, requireSealed: true });
  return reconstructReply(task, run, history);
}

export async function readClosingReply(workspace: string, task: NativeTaskDescriptor, run: RunManifest,
  trust: TrustContext, before: SessionEventHistory) {
  return reconstructReply(task, run, await settledTrialHistory(workspace, task, trust, before));
}

function reconstructReply(task: NativeTaskDescriptor, run: RunManifest, history: SessionEventHistory) {
  const { sessionId, agentId, principalId, provider, model } = task;
  const { reviewDigest, ...binding } = task.trial!;
  if (!sessionId || task.submissions.length !== 1 || task.demo || task.tools !== "none" || !run.trial || run.trial.reviewDigest !== reviewDigest || run.sessionSha256 !== sha256Hex(sessionId) ||
      run.identity.trigger?.kind !== "studio" || run.identity.agentId !== agentId || run.requests.length !== 1 ||
      run.requests[0]?.toolSchemaSha256 !== null || run.harnesses[0]?.tools?.length !== 0)
    throw new Error("Trial identity or request changed.");
  const events = history.events.map(row => evidenceWithOpenedMetadata(history.workspace, row));
  const users = foldSurfaceEntries(events).filter(entry => entry.role === "user");
  const blocks = events.filter(row => row.event_type === "assistant/block");
  if (users.length !== 1 || events.at(-1)?.event_hash !== run.sealEventHash ||
      commitment(blocks.map(row => row.payload_sha256)) !== commitment(run.replies))
    throw new Error("Trial evidence changed.");
  const text = (row: EvidenceEvent) => {
    const data = readEventPayload(history.workspace, row);
    if (data.status !== "ok" || sha256Hex(data.bytes) !== row.payload_sha256) throw new Error("Missing reply content.");
    return data.bytes.toString("utf8");
  };
  const prompt = text(events.find(row => row.id === users[0]!.sourceEventId)!);
  const submission = task.submissions[0]!;
  const input = { agentId, clientRequestId: submission.clientRequestId, provider, ...(model ? { model } : {}),
    tools: "none", maxSteps: 1, maxTokens: 1024, prompt } as const;
  if (taskBodyHash(input) !== submission.bodyHash ||
      trialReview({ principalId, agentId, demo: false }, input, binding, task.dispatchSession).reviewDigest !== reviewDigest)
    throw new Error("The recorded challenge differs from the reviewed one.");
  const textBlocks = blocks.filter(row => (JSON.parse(row.meta_json) as { blockKind?: string }).blockKind === "text").map(text);
  return { textBlocks, history, prompt };
}

export function observeStudioPractice(workspace: string, task: NativeTaskDescriptor, run: RunManifest,
  trust: TrustContext, before?: SessionEventHistory) {
  const selection = scope(task);
  const { textBlocks, prompt } = readTrialReply(workspace, task, run, { trust, ...(before ? { before } : {}) });
  if (!prompt.endsWith("\n" + practiceBatch(selection.batch).prompt)) throw new Error("The practice challenge changed.");
  const reply = textBlocks.join("");
  return { selection, observation: {
    startedAt: run.startedAt, endedAt: run.endedAt, sourceId: run.sessionSha256,
    record: commitment(run), picks: decodePicks(selection.batch, reply)
  } };
}
