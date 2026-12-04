import type { MetricValidationCiGate, MetricValidationRow, QuestionScoreSignedEvidenceRef } from "../types.js";
import { collectObservabilityMetricProof, type ObservabilityMetricEvidence } from "./observabilityMetricProof.js";

interface ObservabilityProofOptions {
  evidence: ObservabilityMetricEvidence | undefined;
  required: boolean | undefined;
  minSampleSize: number;
}

/** Apply evidence to the rows before they are hashed and return the signed references for replay. */
export function applyObservabilityMetricProof(
  rows: MetricValidationRow[],
  agentId: string,
  { evidence, required, minSampleSize }: ObservabilityProofOptions
): QuestionScoreSignedEvidenceRef[] {
  const proof = evidence ? collectObservabilityMetricProof(evidence.events, agentId, evidence.verifyRow, evidence.reader) : [];
  const proofRefs: QuestionScoreSignedEvidenceRef[] = [];
  for (const row of rows) {
    const claims = proof.filter(claim => claim.metricId === row.metricId);
    if (!claims.length && !(required && row.metricId === "overall_maturity_score")) continue;
    const claim = claims.length === 1 ? claims[0] : undefined;
    const missing = claim ? [...claim.missingSignals] : [claims.length ? "ambiguousMetricClaim" : "signedMetricClaim"];
    row.observabilityEvaluationCoverage = claim?.coverage ?? 0;
    row.observabilityEvaluationSampleSize = claim?.sampleSize ?? 0;
    if (row.observabilityEvaluationSampleSize < minSampleSize) missing.push("minimumSampleSize");
    row.observabilityEvaluationMissingSignals = missing;
    if (row.observabilityEvaluationCoverage < 1 || missing.length > 0) {
      row.status = "fail";
      row.warnings.push(`observability evaluation proof incomplete: ${missing.join(", ")}`);
    }
    if (claim) {
      proofRefs.push(...claim.refs);
      row.evidenceRefs = [...new Set([...row.evidenceRefs, ...claim.refs.map(ref => ref.evidenceId)])].sort();
    }
  }
  return proofRefs;
}

export function buildMetricValidationCiGate(
  rows: MetricValidationRow[],
  mode: "ci" | "lifecycle",
  evalPackReplayable: boolean
): MetricValidationCiGate {
  const rowFailedMetricIds = rows.filter((row) => row.status === "fail").map((row) => row.metricId);
  const failedMetricIds = evalPackReplayable
    ? rowFailedMetricIds
    : [...new Set([...rowFailedMetricIds, ...rows.map((row) => row.metricId)])];
  const attentionMetricIds = rows.filter((row) => row.status === "attention").map((row) => row.metricId);
  const failClosed = failedMetricIds.length > 0;
  return {
    mode,
    passed: !failClosed,
    failClosed,
    failedMetricIds,
    attentionMetricIds,
    summary: failClosed
      ? evalPackReplayable
        ? `${failedMetricIds.length} metric validation gate(s) failed closed`
        : `${failedMetricIds.length} metric validation gate(s) failed closed because the eval pack is not replayable`
      : attentionMetricIds.length > 0
        ? `${attentionMetricIds.length} metric validation gate(s) need attention`
        : "all metric validation gates passed"
  };
}
