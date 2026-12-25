import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { nativeTaskId, taskBodyHash, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { trialReview, trialContext } from "../../src/studio/nativeTrial.js";
import type { NativeTaskActor } from "../../src/studio/nativeTaskTypes.js";

// Synthetic signed admission metadata only. No live model, permission decision or prior session is implied.
export function pendingApprovedExample(root: string, who: NativeTaskActor) {
  const request = { agentId: who.agentId, clientRequestId: randomUUID(), prompt: "Fictional note", tools: "none" as const,
    provider: "ondevice" as const, model: "fixture-unavailable-on-this-host", maxSteps: 1, maxTokens: 1024 };
  const digest = "2".repeat(64);
  const dispatchSession = { digest: taskBodyHash(request.clientRequestId) };
  const binding = trialReview(who, request, { contextDigest: trialContext(root, who.agentId, request.provider).contextDigest,
    projectId: "a4p_" + "a".repeat(32), headDigest: digest, headSeq: 9, answersDigest: digest, packDigest: null, connection: "local",
    approvedPlan: { approvalRequestId: "apprreq_" + "a".repeat(32), model: request.model, registrySha256: digest,
      entrySha256: digest, planDigest: "sha256:" + digest, aspireRevision: 1 } }, dispatchSession);
  const trial = { binding, dispatchSession, assertCurrent: vi.fn() };
  const taskId = nativeTaskId(who.principalId, request.clientRequestId);
  const descriptor: NativeTaskDescriptor = { ...who, taskId, kind: "amc/studio-native-task/v1", sessionId: null, provider: request.provider,
    model: request.model, tools: "none", toolsDigest: null, maxSteps: 1, maxTokens: 1024, revision: 1, pendingTurn: true, closed: false,
    createdAt: Date.now(), updatedAt: Date.now(), trial: trial.binding, dispatchSession: trial.dispatchSession,
    submissions: [{ clientRequestId: request.clientRequestId, bodyHash: taskBodyHash(request), revision: 1 }] };
  return { descriptor, trial, request, taskId };
}
