import { z } from "zod";
import { readerTrustFor, type ReaderTrust } from "../claims/evidenceProvenance.js";
import { parseEvidenceEventWith, type ParsedEvidenceEvent } from "../diagnostic/gates.js";
import type { MetricValidationReport, QuestionScoreSignedEvidenceRef } from "../types.js";
import { assertNoDuplicateJsonKeys, canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

const id = z.string().trim().min(1);
const ids = z.array(id).min(1);
const observation = z.object({ caseId: id, resultId: id, traceId: id, attemptId: id, state: z.literal("completed") });
const observations = z.array(observation).min(1);
const link = z.object({ evidenceId: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const metricClaim = z.object({
  metricId: id,
  surfaces: z.array(z.enum(["score", "shield", "watch"])).min(1),
  granularity: z.enum(["trace", "session", "span"]),
  metricOwner: id,
  sampleSize: z.number().int().positive(),
  confidenceInterval: z
    .object({ level: z.number().gt(0).lt(1), lower: z.number(), upper: z.number() })
    .refine((interval) => interval.lower <= interval.upper),
  artifacts: z.record(z.string(), link),
});

// Each link names a distinct signed artifact in the same agent's verified evidence window.
const artifactSchemas = {
  primarySource: z.object({ sourceRef: id, retrievedAt: z.iso.datetime({ offset: true }) }),
  evalPack: z.object({ packId: id, owner: z.literal("AMC") }),
  traceExport: z.object({ traceIds: ids }),
  evaluatorTask: z.object({ taskId: id, evaluatorId: id }),
  evaluatorConfig: z.object({ evaluatorId: id, version: id }),
  dataset: z.object({ datasetId: id, heldOutCaseIds: ids }),
  experiment: z.object({ experimentId: id, datasetId: id, evaluatorId: id, observations }),
  annotations: z.object({ observations }),
  validationTable: z.object({ rows: z.array(observation.extend({ value: z.number() })).min(1) }),
  thresholdPolicy: z.object({ metricId: id, failClosed: z.literal(true), threshold: z.number() }),
  sourceReview: z.object({ reviewId: id, noCopyReviewed: z.literal(true) }),
  watchPolicy: z.object({ monitorId: id, alertPolicyId: id, metricId: id }),
};
type Signal = keyof typeof artifactSchemas;

function parsePayload(event: ParsedEvidenceEvent): unknown {
  try {
    if (!event.text || sha256Hex(event.text) !== event.payload_sha256) return null;
    const value: unknown = JSON.parse(event.text);
    assertNoDuplicateJsonKeys(event.text);
    return value;
  } catch {
    return null;
  }
}

function evidenceRef(event: ParsedEvidenceEvent): QuestionScoreSignedEvidenceRef {
  return {
    evidenceId: event.id,
    eventHash: event.event_hash,
    writerSig: event.writer_sig,
    eventType: event.event_type,
    sessionId: event.session_id,
    ts: event.ts,
    trustTier: event.trustTier,
  };
}

interface ClaimResult {
  metricId: string;
  coverage: number;
  sampleSize: number;
  missingSignals: string[];
  refs: QuestionScoreSignedEvidenceRef[];
}

export function hasObservabilityMetricClaim(event: ParsedEvidenceEvent): boolean {
  return event.event_type === "metric" && event.meta.observabilityEvaluationKind === "claim";
}

/** Call with the diagnostic's agent-scoped, time-windowed ledger and its trusted row verifier. */
export function collectObservabilityMetricProof(
  events: readonly ParsedEvidenceEvent[],
  agentId: string,
  verifyRow: (event: ParsedEvidenceEvent) => boolean,
  reader: () => ReaderTrust = readerTrustFor()
): ClaimResult[] {
  const byId = new Map(events.map((event) => [event.id, event]));
  const duplicateIds = new Set<string>();
  for (const event of events) if (byId.get(event.id) !== event) duplicateIds.add(event.id);
  const authenticated = (event: ParsedEvidenceEvent) => {
    if (
      duplicateIds.has(event.id) ||
      event.meta.agentId !== agentId ||
      !["OBSERVED", "OBSERVED_HARDENED", "ATTESTED"].includes(event.trustTier) ||
      !event.writer_sig
    )
      return false;
    try {
      // The parsed view supplied by an SDK caller must describe the metadata committed by the ledger writer.
      const signedMeta: unknown = JSON.parse(event.meta_json);
      assertNoDuplicateJsonKeys(event.meta_json);
      if (canonicalize(signedMeta) !== canonicalize(event.meta) || !verifyRow(event)) return false;
      // Re-derive provenance, signature-backed attestation and staleness from the authenticated row.
      const tier = parseEvidenceEventWith({ ...event }, reader).trustTier;
      return tier === event.trustTier || (tier === "OBSERVED_HARDENED" && event.trustTier === "OBSERVED");
    } catch {
      return false;
    }
  };
  return events.filter(hasObservabilityMetricClaim).map((event) => {
    const metricId = typeof event.meta.metricId === "string" ? event.meta.metricId : "overall_maturity_score";
    const invalid = { metricId, coverage: 0, sampleSize: 0, missingSignals: ["signedMetricClaim"], refs: [] };
    if (!authenticated(event)) return invalid;
    const parsed = metricClaim.safeParse(parsePayload(event));
    if (!parsed.success || parsed.data.metricId !== metricId) return invalid;
    const claim = parsed.data;
    const signals = (Object.keys(artifactSchemas) as Signal[]).filter(
      (s) => s !== "watchPolicy" || claim.surfaces.includes("watch")
    );
    const missing = new Set<string>();
    const refs = [evidenceRef(event)];
    const seen = new Set<string>();
    const values = new Map<Signal, unknown>();
    for (const signal of signals) {
      const ref = claim.artifacts[signal];
      const artifact = ref && byId.get(ref.evidenceId);
      if (
        !artifact ||
        seen.has(artifact.id) ||
        artifact.event_type !== "artifact" ||
        artifact.ts > event.ts ||
        artifact.meta.observabilityEvaluationKind !== signal ||
        artifact.payload_sha256 !== ref.sha256 ||
        !authenticated(artifact)
      ) {
        missing.add(signal);
        continue;
      }
      const result = artifactSchemas[signal].safeParse(parsePayload(artifact));
      if (!result.success) {
        missing.add(signal);
        continue;
      }
      seen.add(artifact.id);
      refs.push(evidenceRef(artifact));
      values.set(signal, result.data);
    }
    const validation = artifactSchemas.validationTable.safeParse(values.get("validationTable"));
    const traces = artifactSchemas.traceExport.safeParse(values.get("traceExport"));
    const annotations = artifactSchemas.annotations.safeParse(values.get("annotations"));
    const threshold = artifactSchemas.thresholdPolicy.safeParse(values.get("thresholdPolicy"));
    if (threshold.success && threshold.data.metricId !== metricId) missing.add("thresholdPolicy");
    const watch = artifactSchemas.watchPolicy.safeParse(values.get("watchPolicy"));
    if (watch.success && watch.data.metricId !== metricId) missing.add("watchPolicy");
    const experiment = artifactSchemas.experiment.safeParse(values.get("experiment"));
    const dataset = artifactSchemas.dataset.safeParse(values.get("dataset"));
    const task = artifactSchemas.evaluatorTask.safeParse(values.get("evaluatorTask"));
    const config = artifactSchemas.evaluatorConfig.safeParse(values.get("evaluatorConfig"));
    if (validation.success) {
      const rows = validation.data.rows;
      const identity = (row: z.infer<typeof observation>) =>
        JSON.stringify([row.caseId, row.resultId, row.traceId, row.attemptId]);
      const population = new Set(rows.map(identity));
      const samePopulation = (other: z.infer<typeof observations>) =>
        other.length === rows.length &&
        new Set(other.map(identity)).size === rows.length &&
        other.every((row) => population.has(identity(row)));
      if (
        rows.length !== claim.sampleSize ||
        new Set(rows.map((r) => r.caseId)).size !== rows.length ||
        new Set(rows.map((r) => r.resultId)).size !== rows.length ||
        new Set(rows.map((r) => r.attemptId)).size !== rows.length
      )
        missing.add("validationTable");
      const heldOut = new Set(dataset.success ? dataset.data.heldOutCaseIds : []);
      if (dataset.success && rows.some((row) => !heldOut.has(row.caseId))) missing.add("dataset");
      const traceIds = new Set(traces.success ? traces.data.traceIds : []);
      if (traces.success && rows.some((row) => !traceIds.has(row.traceId))) missing.add("traceExport");
      if (experiment.success && !samePopulation(experiment.data.observations)) missing.add("experiment");
      if (annotations.success && !samePopulation(annotations.data.observations)) missing.add("annotations");
    }
    if (experiment.success && dataset.success && experiment.data.datasetId !== dataset.data.datasetId)
      missing.add("experiment");
    if (config.success && task.success && config.data.evaluatorId !== task.data.evaluatorId)
      missing.add("evaluatorTask");
    if (config.success && experiment.success && config.data.evaluatorId !== experiment.data.evaluatorId)
      missing.add("experiment");
    return {
      metricId,
      coverage: (signals.length - missing.size) / signals.length,
      sampleSize: missing.has("validationTable") ? 0 : claim.sampleSize,
      missingSignals: [...missing],
      refs,
    };
  });
}

export interface ObservabilityMetricEvidence {
  events: readonly ParsedEvidenceEvent[];
  verifyRow: (event: ParsedEvidenceEvent) => boolean;
  reader?: () => ReaderTrust;
}

/** Qualifies the overall metric claim against its replayable, hashed score row. */
export function observabilityProofVerdict(report: MetricValidationReport | undefined) {
  const row = report?.rows.find((row) => row.metricId === "overall_maturity_score");
  const missingSignals = [...(row?.observabilityEvaluationMissingSignals ?? ["signedMetricClaim"])];
  if (row?.status === "fail" && missingSignals.length === 0) missingSignals.push("metricValidity");
  if (!report?.evalPack?.replayable) missingSignals.push("replayableEvalPack");
  const coverage = row?.observabilityEvaluationCoverage ?? 0;
  return {
    passed: coverage === 1 && missingSignals.length === 0,
    coverage,
    sampleSize: row?.observabilityEvaluationSampleSize ?? 0,
    missingSignals,
  };
}
