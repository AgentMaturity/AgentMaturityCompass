import type { SessionOpenParams } from "./sessionApiTypes.js";

/** A case execution can stamp an experiment reference, never an identity, model, tool or verification result. */
export function sessionRowStamp(stamp: Readonly<Record<string, unknown>>, agentId?: string) {
  const copy = Object.freeze({ ...stamp });
  if (Object.keys(copy).some(field => field !== "agentId" && field !== "caseExecution") ||
      (agentId !== undefined && Object.hasOwn(copy, "agentId") && copy.agentId !== agentId)) {
    throw new Error("A session row stamp may only name this agent and its case execution.");
  }
  return copy;
}

/** First-row identity and provenance, in stable hash pre-image order. */
export function buildSessionOpenMeta(params: SessionOpenParams): Record<string, unknown> {
  return {
    runtime: params.runtime ?? "amc",
    agentId: params.agentId,
    harnessVersion: params.harnessVersion,
    compositionDigest: params.compositionDigest,
    policyDigest: params.policyDigest,
    ...(params.runIdentity ? { runIdentity: params.runIdentity } : {}),
    ...(params.parent === undefined ? {} : { parentSession: { ...params.parent } }),
    ...(params.acceptedWork === undefined ? {} : { acceptedWork: { ...params.acceptedWork } })
  };
}
