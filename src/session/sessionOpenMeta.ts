import type { SessionOpenParams } from "./sessionApiTypes.js";

/** A case may opt out of maturity evidence. It cannot choose an identity, model, trust tier or verification result. */
export function sessionRowStamp(stamp: Readonly<Record<string, unknown>>, agentId?: string) {
  const copy = Object.freeze({ ...stamp });
  const example = copy.exampleOnly === true && copy.caseExecution !== null &&
    typeof copy.caseExecution === "object" && !Array.isArray(copy.caseExecution);
  // A reviewed trial is an observed reply, but cannot stand in for live agent activity.
  if (Object.keys(copy).some(field => field !== "agentId" && field !== "caseExecution" &&
      !(field === "reviewedExample" && copy.reviewedExample === true) && !(example && field === "exampleOnly")) ||
      (agentId !== undefined && Object.hasOwn(copy, "agentId") && copy.agentId !== agentId)) {
    throw new Error("A session row stamp may only name this agent, its case execution or its use as an example.");
  }
  return copy;
}

/** Only the writer supplies these labels. Keep the execution reference byte-for-byte comparable with the judge's. */
export function recordedSessionStamp(stamp: Readonly<Record<string, unknown>>) {
  const { exampleOnly, ...fields } = sessionRowStamp(stamp);
  return Object.freeze(exampleOnly === true
    ? { ...fields, demoOnly: true, claimKind: "synthetic_example", trustTier: "SELF_REPORTED" }
    : fields);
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
