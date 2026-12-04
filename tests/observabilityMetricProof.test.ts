import { generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { hashBinaryOrPath, openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";
import { evaluateDiagnosticEvidenceReadiness } from "../src/diagnostic/evidenceReadiness.js";
import type { ParsedEvidenceEvent } from "../src/diagnostic/gates.js";
import { recomputeEventHash } from "../src/ledger/encryption/ledgerCipher.js";
import { buildMetricValidationReport, type BuildMetricValidationInput } from "../src/score/metricValidity.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";

const agentId = "agent-one";
const sampleTime = Date.now();
const metricId = "overall_maturity_score";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
function event(
  kind: string,
  payload: unknown,
  provenance = { source: "trace", trustTier: "OBSERVED" }
): ParsedEvidenceEvent {
  const text = JSON.stringify(payload);
  const meta = { agentId, metricId, observabilityEvaluationKind: kind, ...provenance };
  const row: ParsedEvidenceEvent = {
    id: kind,
    ts: sampleTime,
    session_id: "session",
    runtime: "amc",
    event_type: kind === "claim" ? "metric" : "artifact",
    payload_inline: text,
    payload_path: null,
    payload_sha256: sha256Hex(text),
    meta_json: JSON.stringify(meta),
    prev_event_hash: "GENESIS",
    event_hash: "",
    writer_sig: "",
    meta,
    text,
    trustTier: "OBSERVED",
  };
  row.event_hash = recomputeEventHash(null, row, []);
  row.writer_sig = sign(null, Buffer.from(row.event_hash, "hex"), privateKey).toString("base64");
  return row;
}
function verifyRow(row: ParsedEvidenceEvent): boolean {
  return (
    recomputeEventHash(null, row, []) === row.event_hash &&
    verify(null, Buffer.from(row.event_hash, "hex"), publicKey, Buffer.from(row.writer_sig, "base64"))
  );
}
function artifacts(sampleSize = 6) {
  const observations = Array.from({ length: sampleSize }, (_, i) => ({
    caseId: `case-${i}`,
    resultId: `result-${i}`,
    traceId: `trace-${i}`,
    attemptId: `attempt-${i}`,
    state: "completed",
  }));
  return [
    event("primarySource", { sourceRef: "source:retrieved", retrievedAt: "2026-12-01T12:00:00Z" }),
    event("evalPack", { owner: "AMC", packId: "pack" }),
    event("traceExport", { traceIds: observations.map((row) => row.traceId) }),
    event("evaluatorTask", { taskId: "task", evaluatorId: "judge" }),
    event("evaluatorConfig", { evaluatorId: "judge", version: "2" }),
    event("dataset", { datasetId: "cases", heldOutCaseIds: observations.map((row) => row.caseId) }),
    event("experiment", { experimentId: "trial", datasetId: "cases", evaluatorId: "judge", observations }),
    event("annotations", { observations }),
    event("thresholdPolicy", { metricId, failClosed: true, threshold: 0.9 }),
    event("sourceReview", { reviewId: "review", noCopyReviewed: true }),
    event("watchPolicy", { monitorId: "monitor", alertPolicyId: "alerts", metricId }),
    event("validationTable", { rows: observations.map((row) => ({ ...row, value: 0.96 })) }),
  ];
}
function evidence(rows = artifacts(), sampleSize = 6) {
  return [
    ...rows,
    event("claim", {
      metricId,
      surfaces: ["score", "watch"],
      granularity: "trace",
      metricOwner: "measurement-team",
      sampleSize,
      confidenceInterval: { level: 0.95, lower: 0.94, upper: 0.98 },
      artifacts: Object.fromEntries(rows.map((row) => [row.id, { evidenceId: row.id, sha256: row.payload_sha256 }])),
    }),
  ];
}
function report(events?: ParsedEvidenceEvent[], required = true) {
  const questions = Array.from({ length: 6 }, (_, i) => ({
    questionId: String(i),
    claimedLevel: 4,
    supportedMaxLevel: 4,
    finalLevel: 4,
    confidence: 1,
    evidenceEventIds: ["measured"],
    flags: [],
    narrative: "measured",
  }));
  const input: BuildMetricValidationInput = {
    agentId,
    runId: "score",
    ts: sampleTime,
    trustLabel: "HIGH TRUST",
    integrityIndex: 1,
    evidenceCoverage: 1,
    correlationRatio: 1,
    unsupportedClaimCount: 0,
    layerScores: [],
    questionScores: questions,
    signedEvidenceRefs: [
      {
        evidenceId: "measured",
        eventHash: "a".repeat(64),
        writerSig: "signed",
        eventType: "metric",
        sessionId: "session",
        ts: sampleTime,
        trustTier: "OBSERVED",
      },
    ],
    requireObservabilityEvaluationProof: required,
    observabilityEvaluationEvidence: events ? { events, verifyRow } : undefined,
  };
  return buildMetricValidationReport(input);
}
describe("observability evaluation evidence in scored reports", () => {
  it("accepts a complete signed claim, binds its artifacts to the eval-pack row and keeps legacy rows unchanged", () => {
    const scored = report(evidence());
    const row = scored.rows[0]!;
    expect(row.observabilityEvaluationCoverage).toBe(1);
    expect(row.observabilityEvaluationSampleSize).toBe(6);
    expect(row.observabilityEvaluationMissingSignals).toEqual([]);
    expect(row.traceEvaluationCoverage).toBeNull();
    expect(scored.ciGate.passed).toBe(true);
    const { rowHash, ...payload } = scored.evalPack.rows[0]!;
    expect(rowHash).toBe(sha256Hex(canonicalize(payload)));
    expect(payload.signedEvidenceRefs.map((ref) => ref.evidenceId)).toContain("watchPolicy");
    const previous = report(undefined, false);
    expect(previous.rows[0]).not.toHaveProperty("observabilityEvaluationCoverage");
    expect(previous.evalPack.rows[0]).not.toHaveProperty("observabilityEvaluationCoverage");
    expect(rowHash).not.toBe(previous.evalPack.rows[0]?.rowHash);
  });
  it("fails closed for absent, incomplete, ambiguous or zero-sample claims", () => {
    expect(report().rows[0]).toMatchObject({ status: "fail", observabilityEvaluationCoverage: 0 });
    const missing = report(evidence(artifacts().filter((row) => row.id !== "watchPolicy")));
    expect(missing.rows[0]?.observabilityEvaluationMissingSignals).toContain("watchPolicy");
    const zero = report(evidence(artifacts(0), 0));
    expect(zero.rows[0]).toMatchObject({ status: "fail", observabilityEvaluationCoverage: 0 });
    const tooSmall = report(evidence(artifacts(2), 2));
    expect(tooSmall.rows[0]?.observabilityEvaluationMissingSignals).toContain("minimumSampleSize");
    const duplicate = evidence();
    expect(report([...duplicate, duplicate.at(-1)!]).ciGate.passed).toBe(false);
    expect([missing, zero, tooSmall].every((item) => item.failClosed)).toBe(true);
  });
  it("preserves the operator-required gate across persisted assessments and blocks an otherwise ready claim", () => {
    const readyReport = {
      status: "VALID" as const,
      verificationPassed: true,
      trustBoundaryViolated: false,
      trustBoundaryMessage: null,
      integrityIndex: 1,
      evidenceCoverage: 1,
      trustLabel: "HIGH TRUST" as const,
      evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
    };
    const failed = JSON.parse(JSON.stringify(report()));
    expect(evaluateDiagnosticEvidenceReadiness({ ...readyReport, metricValidation: failed })).toMatchObject({
      claimEligible: false,
      reasonCodes: ["OBSERVABILITY_EVALUATION_PROOF_INCOMPLETE"],
    });
    expect(
      evaluateDiagnosticEvidenceReadiness({ ...readyReport, metricValidation: report(evidence()) }).claimEligible
    ).toBe(true);
    expect(
      evaluateDiagnosticEvidenceReadiness({ ...readyReport, metricValidation: report(undefined, false) }).claimEligible
    ).toBe(true);
  });
  it("loads signed evaluation artifacts through the pinned diagnostic ledger", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-pinned-observability-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    try {
      vi.stubEnv("AMC_VAULT_PASSPHRASE", "owned-evaluation-fixture");
      vi.stubEnv("AMC_NO_SIGN", "0");
      vi.stubEnv("AMC_HOME", join(root, "home"));
      vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "control"));
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
      vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(getPublicKeyPem(workspace, "monitor")));
      const ledger = openLedger(workspace);
      try {
        ledger.startSession({
          sessionId: "session",
          runtime: "amc",
          binaryPath: "test-capture",
          binarySha256: hashBinaryOrPath("test-capture", "1"),
        });
        for (const row of evidence()) {
          ledger.appendEvidence({
            id: row.id,
            sessionId: "session",
            runtime: "amc",
            eventType: row.event_type,
            inline: true,
            payload: row.text,
            meta: { ...row.meta, agentId: "default", source: "trace", trustTier: "OBSERVED" },
          });
        }
        ledger.sealSession("session");
      } finally {
        ledger.close();
      }
      const diagnostic = await runDiagnostic({
        workspace,
        agentId: "default",
        window: "1d",
        requireObservabilityEvaluationProof: true,
      });
      expect(diagnostic.verificationPassed).toBe(true);
      expect(diagnostic.metricValidation?.rows[0]).toMatchObject({
        observabilityEvaluationCoverage: 1,
        observabilityEvaluationSampleSize: 6,
        observabilityEvaluationMissingSignals: [],
      });
      const packRow = diagnostic.metricValidation!.evalPack.rows[0]!;
      expect(packRow.signedEvidenceRefs.filter((ref) => ref.evidenceId === "claim")).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
  it("rejects signed but unrelated observations and incomplete attempts", () => {
    for (const [kind, field] of [
      ["annotations", "observations"],
      ["validationTable", "rows"],
      ["experiment", "observations"],
    ] as const) {
      for (const change of [
        { caseId: "outside-held-out-set" },
        { resultId: "unrelated" },
        { traceId: "unrelated" },
        { attemptId: "other" },
        { state: "aborted" },
      ]) {
        const rows = artifacts();
        const index = rows.findIndex((row) => row.id === kind);
        const payload = JSON.parse(rows[index]!.text);
        Object.assign(payload[field][0], change);
        rows[index] = event(kind, payload);
        expect(report(evidence(rows)).ciGate.passed, `${kind}: ${JSON.stringify(change)}`).toBe(false);
      }
    }
  });
  it("refuses changed payloads, replaced writer signatures and signed artifacts from another agent", () => {
    const rows = evidence();
    for (const change of [
      { text: "{}" },
      { writer_sig: Buffer.alloc(64).toString("base64") },
      { meta: { ...rows[0]!.meta, agentId: "other" } },
    ]) {
      const result = report([{ ...rows[0]!, ...change }, ...rows.slice(1)]);
      expect(result.ciGate.failedMetricIds).toContain(metricId);
      expect(result.rows[0]?.observabilityEvaluationMissingSignals).toContain("primarySource");
    }
    for (const provenance of [
      { source: "manual", trustTier: "SELF_REPORTED" },
      { source: "dogfood-maturity", trustTier: "OBSERVED" },
      { source: "trace", trustTier: "ATTESTED" },
    ]) {
      const relabeled = event("primarySource", JSON.parse(rows[0]!.text), provenance);
      expect(verifyRow(relabeled)).toBe(true);
      expect(report([relabeled, ...rows.slice(1)]).rows[0]?.status).toBe("fail");
    }
    const original = rows[0]!;
    const anotherAgent = { ...original, meta_json: JSON.stringify({ ...original.meta, agentId: "other-agent" }) };
    anotherAgent.event_hash = recomputeEventHash(null, anotherAgent, []);
    anotherAgent.writer_sig = sign(null, Buffer.from(anotherAgent.event_hash, "hex"), privateKey).toString("base64");
    expect(verifyRow(anotherAgent)).toBe(true);
    expect(report([anotherAgent, ...rows.slice(1)]).rows[0]?.status).toBe("fail");
    const replaced = event("primarySource", { sourceRef: "other", retrievedAt: "2026-12-01T12:00:00Z" });
    expect(report([replaced, ...rows.slice(1)]).rows[0]?.status).toBe("fail");
  });
});
