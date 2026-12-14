import { envelopeForExecutedTest } from "../claims/eligibility/adapters/results.js";

/** Only after checking the signature and applying the recorded decisions to the two boards. */
export function exerciseLabel(data: { passed: boolean; eventId?: string; runId: string; at: number }) {
  return envelopeForExecutedTest({ producer: "assurance-pilot", now: data.at, measured: 2,
    result: data.passed ? "pass" : "fail", sealVerified: true, evidenceRefs: [data.eventId ?? data.runId] });
}
