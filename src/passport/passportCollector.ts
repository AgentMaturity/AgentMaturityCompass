import { evaluateDiagnosticEvidenceReadiness } from "../diagnostic/evidenceReadiness.js";
import { mean } from "../experiments/stats.js";
import { verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { join } from "node:path";
import YAML from "yaml";
import { defaultPromptPolicy, promptPolicySchema } from "../prompt/promptPolicySchema.js";
import { promptPolicyPath } from "../prompt/promptPolicyStore.js";
import type { LayerScore } from "../types.js";
import { readUtf8, pathExists } from "../utils/fs.js";
import { latestTrustedRun } from "../governor/actionPolicyEngine.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { loadTrustConfig } from "../trust/trustConfig.js";
import { canonPath } from "../canon/canonLoader.js";
import { diagnosticBankPath } from "../diagnostic/bank/bankLoader.js";
import { cgxLatestGraphPath, cgxLatestPackPath } from "../cgx/cgxStore.js";
import { promptLatestPackPath, loadPromptPolicy } from "../prompt/promptPolicyStore.js";
import { mechanicTargetsPath } from "../mechanic/targetsStore.js";
import { latestAssuranceCertificateSummary } from "../assurance/assuranceStore.js";
import { loadVerifiedForecastArtifact } from "../forecast/forecastStore.js";
import { listExportedBenchArtifacts } from "../bench/benchArtifact.js";
import { loadBinderCache } from "../audit/binderStore.js";
import { loadVerifiedValueSnapshot } from "../value/valueStore.js";
import { loadBridgeConfig, verifyBridgeConfigSignature } from "../bridge/bridgeConfigStore.js";
import { loadToolsConfig, verifyToolsConfigSignature } from "../toolhub/toolhubValidators.js";
import { verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { verifyLeaseRevocationsSignature } from "../leases/leaseStore.js";
import { verifyPluginWorkspace } from "../plugins/pluginApi.js";
import { questionBank } from "../diagnostic/questionBank.js";
import { buildEvalScoreExplainabilityPack } from "../diagnostic/questionScoreExplainability.js";
import { hashPassportId } from "./passportRedaction.js";
import type { PassportPolicy } from "./passportPolicySchema.js";
import { selfIssuance, passportJsonSchema, type PassportJson } from "./passportSchema.js";
import { passportRevocationBinding } from "./passportRevocationList.js";
import { computePassportExpiresTs } from "./passportConstants.js";
import { assertNotExample } from "../claims/eligibility/exampleMode.js";
import { measuredEvidence } from "../diagnostic/evidenceReadiness.js";

function fileSha(path: string): string {
  if (!pathExists(path)) {
    return "0".repeat(64);
  }
  return sha256Hex(readUtf8(path));
}

function normalizedScope(scopeType: "WORKSPACE" | "NODE" | "AGENT", scopeId?: string | null): {
  type: "WORKSPACE" | "NODE" | "AGENT";
  id: string;
  agentIdForDiagnostic: string;
} {
  if (scopeType === "AGENT") {
    const id = (scopeId ?? "").trim() || "default";
    return {
      type: "AGENT",
      id,
      agentIdForDiagnostic: id
    };
  }
  if (scopeType === "NODE") {
    const id = (scopeId ?? "").trim() || "default";
    return {
      type: "NODE",
      id,
      agentIdForDiagnostic: "default"
    };
  }
  return {
    type: "WORKSPACE",
    id: "workspace",
    agentIdForDiagnostic: "default"
  };
}

function mapTrustLabel(input: string | undefined): "LOW" | "MEDIUM" | "HIGH" {
  const text = (input ?? "").toLowerCase();
  if (text.includes("high")) return "HIGH";
  if (text.includes("med")) return "MEDIUM";
  return "LOW";
}

function readLayerValue(layers: LayerScore[] | undefined, key: "strategicOps" | "leadership" | "culture" | "resilience" | "skills"): number | null {
  if (!layers || layers.length === 0) {
    return null;
  }
  const matcher =
    key === "strategicOps"
      ? /strategic/i
      : key === "leadership"
        ? /leadership/i
        : key === "culture"
          ? /culture/i
          : key === "resilience"
            ? /resilience/i
            : /skills?/i;
  const found = layers.find((row) => matcher.test(row.layerName));
  return typeof found?.avgFinalLevel === "number" ? Number(found.avgFinalLevel.toFixed(4)) : null;
}

function avg(values: Array<number | null>): number | null {
  const filtered = values.filter((row): row is number => typeof row === "number" && Number.isFinite(row));
  return filtered.length === 0 ? null : Number(mean(filtered).toFixed(4));
}

function latestForecastRisk(
  workspace: string,
  scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }
): {
  ecosystemFocusRisk: number | null;
  clarityPathRisk: number | null;
  economicSignificanceRisk: number | null;
  riskAssuranceRisk: number | null;
  digitalDualityRisk: number | null;
  evidenceCoverage: { observedShare: number; attestedShare: number; selfReportedShare: number } | null;
} {
  const forecast = loadVerifiedForecastArtifact(workspace, scope); // an unsigned or tampered forecast is absent
  if (!forecast) {
    return {
      ecosystemFocusRisk: null,
      clarityPathRisk: null,
      economicSignificanceRisk: null,
      riskAssuranceRisk: null,
      digitalDualityRisk: null,
      evidenceCoverage: null
    };
  }
  const fromSeries = (id: keyof typeof forecast.series.indices): number | null => {
    const series = forecast.series.indices[id];
    if (!series || series.points.length === 0) {
      return null;
    }
    const last = [...series.points].sort((a, b) => a.ts - b.ts).slice(-1)[0];
    return Number(last?.value ?? null);
  };
  return {
    ecosystemFocusRisk: fromSeries("EcosystemFocusRisk"),
    clarityPathRisk: fromSeries("ClarityPathRisk"),
    economicSignificanceRisk: fromSeries("EconomicSignificanceRisk"),
    riskAssuranceRisk: fromSeries("RiskAssuranceRisk"),
    digitalDualityRisk: fromSeries("DigitalDualityRisk"),
    // A forecast built from no runs stores {0,0,0} shares (they sum to 0); that mix was never measured.
    evidenceCoverage: forecast.evidenceCoverage.observedShare + forecast.evidenceCoverage.attestedShare
      + forecast.evidenceCoverage.selfReportedShare === 0
      ? null
      : {
          observedShare: forecast.evidenceCoverage.observedShare,
          attestedShare: forecast.evidenceCoverage.attestedShare,
          selfReportedShare: forecast.evidenceCoverage.selfReportedShare
        }
  };
}

function trustRank(label: "LOW" | "MEDIUM" | "HIGH"): number {
  if (label === "HIGH") return 3;
  if (label === "MEDIUM") return 2;
  return 1;
}

function collectPassportLocalData(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId?: string | null;
  policy: PassportPolicy;
}, fixedGeneratedTs?: number, readOnly = false, recordPasses: () => boolean = () => verifyLedgerForIssuance(params.workspace).ok): {
  passport: PassportJson;
  includedEventKinds: string[];
  calculationManifest: Record<string, unknown>;
  sourceHashes: {
    policySha256: string;
    canonSha256: string;
    bankSha256: string;
    cgxPackSha256: string;
    promptPackSha256: string | null;
    assuranceCertSha256: string | null;
    benchSha256: string | null;
    auditBinderSha256: string | null;
    valueSnapshotSha256: string | null;
    mechanicTargetsSha256: string | null;
  };
} {
  const scope = normalizedScope(params.scopeType, params.scopeId);
  const truncBytes = params.policy.passportPolicy.privacy.hashTruncBytes;
  const scopeIdHash = hashPassportId(`${scope.type}:${scope.id}`, truncBytes);

  // Only the agent's trusted run is signed into a passport (WP37, run trust): sealed, this agent's, ledger-anchored and its
  // newest ledger run. Anything refused takes the null-report path (insufficient evidence), never an older sealed run.
  const report = latestTrustedRun(params.workspace, scope.agentIdForDiagnostic).run;
  assertNotExample(report, "signed into a passport");
  const trustLabel = mapTrustLabel(report?.trustLabel);
  // Not measured reads null, never 0: without a trusted run, or when that run accepted no evidence, nothing measured
  // integrity or the evidence mix, and a run whose window carried no receipted
  // trace measured no correlation.
  const measured = report ? measuredEvidence(report) : { integrityIndex: null, shares: null };
  const integrityIndex = measured.integrityIndex === null ? null : Number(measured.integrityIndex.toFixed(4));
  const correlationRatio = typeof report?.correlationRatio === "number" ? Number(report.correlationRatio.toFixed(4)) : null;

  const reportCoverage = measured.shares
    ? {
        observedShare: Number((measured.shares.observed ?? 0).toFixed(4)),
        attestedShare: Number((measured.shares.attested ?? 0).toFixed(4)),
        selfReportedShare: Number((measured.shares.selfReported ?? 0).toFixed(4))
      }
    : null;

  const forecastRisk = latestForecastRisk(params.workspace, {
    type: scope.type,
    id: scope.id
  });
  // Neither a trusted run nor a signed forecast measured the evidence mix: null (not evaluated).
  const evidenceCoverage = reportCoverage ?? forecastRisk.evidenceCoverage;

  // A run that saw too little work has no level, only zeros. The passport holds none then, the same rule as the card Score.
  const leveled = report && evaluateDiagnosticEvidenceReadiness(report).claimEligible ? report : null;
  const layers = {
    strategicOps: readLayerValue(leveled?.layerScores, "strategicOps"),
    leadership: readLayerValue(leveled?.layerScores, "leadership"),
    culture: readLayerValue(leveled?.layerScores, "culture"),
    resilience: readLayerValue(leveled?.layerScores, "resilience"),
    skills: readLayerValue(leveled?.layerScores, "skills")
  };
  const overall = avg([layers.strategicOps, layers.leadership, layers.culture, layers.resilience, layers.skills]);
  const unknownQuestionsCount = report
    ? report.questionScores.filter((row) => !Array.isArray(row.evidenceEventIds) || row.evidenceEventIds.length === 0).length
    : questionBank.length;

  // Signed value snapshots only, verified and parsed from one read: an unsigned or tampered one leaves the dimensions unknown.
  const valueSnapshot = loadVerifiedValueSnapshot(params.workspace, { type: scope.type, id: scope.id })
    ?? loadVerifiedValueSnapshot(params.workspace, { type: "WORKSPACE", id: "workspace" });
  const valueDimensions = valueSnapshot?.valueDimensions ?? {
    emotional: null,
    functional: null,
    economic: null,
    brand: null,
    lifetime: null,
    valueScore: null
  };

  const trustConfig = loadTrustConfig(params.workspace);
  const notaryEnabled = trustConfig.trust.mode === "NOTARY";

  const cgxPackSha256 = scope.type === "AGENT"
    ? fileSha(cgxLatestPackPath(params.workspace, scope.id))
    : fileSha(
      cgxLatestGraphPath(params.workspace, {
        type: "workspace",
        id: "workspace"
      })
    );
  const promptPackSha256 = fileSha(promptLatestPackPath(params.workspace, scope.agentIdForDiagnostic));
  const promptPackPresent = promptPackSha256 !== "0".repeat(64);

  const assurance = latestAssuranceCertificateSummary(params.workspace);
  const bench = listExportedBenchArtifacts(params.workspace)[0] ?? null;
  const auditCache = loadBinderCache({
    workspace: params.workspace,
    scopeType: scope.type,
    scopeId: scope.id
  }) ?? loadBinderCache({
    workspace: params.workspace,
    scopeType: "WORKSPACE",
    scopeId: "workspace"
  });
  const auditCacheSha = auditCache ? sha256Hex(Buffer.from(canonicalize(auditCache), "utf8")) : null;
  const valueSnapshotSha = valueSnapshot ? sha256Hex(Buffer.from(canonicalize(valueSnapshot), "utf8")) : null;

  const promptPolicy = (() => {
    try {
      if (readOnly) {
        const path = promptPolicyPath(params.workspace);
        return pathExists(path) ? promptPolicySchema.parse(YAML.parse(readUtf8(path))) : defaultPromptPolicy();
      }
      return loadPromptPolicy(params.workspace);
    } catch {
      return null;
    }
  })();

  const providerSummary = (() => {
    try {
      const verify = verifyBridgeConfigSignature(params.workspace);
      if (!verify.valid) {
        return { provider: "FAIL", model: "FAIL" } as const;
      }
      const cfg = loadBridgeConfig(params.workspace);
      const providers = Object.values(cfg.bridge.providers);
      const enabled = providers.filter((row) => row.enabled);
      const provider = enabled.length > 0 ? "PASS" : "FAIL";
      const model = enabled.every((row) => row.modelAllowlist.length > 0) ? "PASS" : "FAIL";
      return { provider, model } as const;
    } catch {
      return { provider: "UNKNOWN", model: "UNKNOWN" } as const;
    }
  })();

  const toolSummary = (() => {
    try {
      const verify = verifyToolsConfigSignature(params.workspace);
      if (!verify.valid) {
        return "FAIL" as const;
      }
      const cfg = loadToolsConfig(params.workspace);
      return cfg.tools.allowedTools.length > 0 ? "PASS" as const : "FAIL" as const;
    } catch {
      return "UNKNOWN" as const;
    }
  })();

  const approvalsSummary = verifyApprovalPolicySignature(params.workspace).valid ? "PASS" : "FAIL";
  const leasesSummary = verifyLeaseRevocationsSignature(params.workspace).valid ? "PASS" : "FAIL";
  const pluginSummary = verifyPluginWorkspace({ workspace: params.workspace, readonly: readOnly }).ok ? "PASS" : "FAIL";

  const reasons = new Set<string>();
  const gates = params.policy.passportPolicy.integrityGates;
  const trustGateMet = trustRank(trustLabel) >= trustRank(gates.requireTrustLabelForVerified);
  // Not measured never meets a minimum above 0, and says so; a minimum of 0 sets no requirement.
  if (integrityIndex === null) { if (gates.minIntegrityIndexForVerified > 0) reasons.add("GATE_FAIL_INTEGRITY_NOT_MEASURED"); }
  else if (integrityIndex < gates.minIntegrityIndexForVerified) reasons.add("GATE_FAIL_LOW_INTEGRITY");
  if (correlationRatio === null) { if (gates.minCorrelationRatioForVerified > 0) reasons.add("GATE_FAIL_CORRELATION_NOT_MEASURED"); }
  else if (correlationRatio < gates.minCorrelationRatioForVerified) reasons.add("GATE_FAIL_LOW_CORRELATION");
  if (!trustGateMet) reasons.add("GATE_FAIL_LOW_TRUST_LABEL");
  if (gates.requireAssuranceCertPassForVerified && assurance?.cert.status !== "PASS") reasons.add("MISSING_ASSURANCE_CERT_PASS");
  if (gates.requireNotaryWhenEnabled && notaryEnabled && !trustConfig.trust.notary.pinnedPubkeyFingerprint) reasons.add("NOTARY_FINGERPRINT_MISSING");
  if (cgxPackSha256 === "0".repeat(64)) reasons.add("MISSING_CGX_PACK");
  // M2-5: the stored run was trusted when it was made; VERIFIED also needs the live ledger to pass a fresh verdict now.
  if (!recordPasses()) reasons.add("LEDGER_NOT_CLEAN");
  if (!promptPolicy || promptPolicy.promptPolicy.enforcement.mode !== "ENFORCE") reasons.add("PROMPT_ENFORCEMENT_OFF");

  const includedEventKinds = [
    "DIAGNOSTIC_COMPLETED",
    "CGX_PACK_UPDATED",
    ...(promptPackPresent ? ["PROMPT_PACK_CREATED", "PROMPT_PACK_ENFORCED"] : []),
    ...(assurance ? ["ASSURANCE_CERT_ISSUED"] : []),
    ...(bench ? ["BENCH_CREATED"] : []),
    ...(auditCacheSha ? ["AUDIT_BINDER_CREATED"] : []),
    ...(valueSnapshotSha ? ["VALUE_SNAPSHOT_CREATED"] : [])
  ].sort((a, b) => a.localeCompare(b));

  const maturityStatus = leveled ? "OK" : "INSUFFICIENT_EVIDENCE";
  if (!report) {
    reasons.add("MISSING_DIAGNOSTIC_REPORT");
  } else if (!leveled) reasons.add("NO_LEVEL_YET");

  const verifiedEligible =
    reasons.size === 0 &&
    maturityStatus === "OK";
  const label: "VERIFIED" | "INFORMATIONAL" | "UNTRUSTED" = verifiedEligible ? "VERIFIED" : "INFORMATIONAL";

  const questionScores = params.policy.passportPolicy.contents.includeQuestionLevelScores && report
    ? report.questionScores
      .map((row) => ({
        qIdHash: `q_${hashPassportId(row.questionId, truncBytes)}`,
        score: Math.max(0, Math.min(5, Number(row.finalLevel)))
      }))
      .sort((a, b) => a.qIdHash.localeCompare(b.qIdHash))
    : undefined;
  const evalScoreExplainabilityPack = report?.questionExplainability
    ? buildEvalScoreExplainabilityPack(report.questionExplainability)
    : null;
  const questionExplainabilityHash = report?.questionExplainability?.manifestHash;
  const questionExplainabilitySummary = evalScoreExplainabilityPack
    ? {
        replayable: evalScoreExplainabilityPack.replayable,
        failClosed: evalScoreExplainabilityPack.failClosed,
        rowCount: evalScoreExplainabilityPack.rows.length,
        signedEvidenceRowCount: evalScoreExplainabilityPack.rows.reduce((sum, row) => sum + row.signedEvidenceRows.length, 0),
        acceptedEvidenceCount: evalScoreExplainabilityPack.rows.reduce((sum, row) => sum + row.acceptedEvidenceIds.length, 0),
        rejectedEvidenceCount: evalScoreExplainabilityPack.rows.reduce((sum, row) => sum + row.rejectedEvidenceReasons.length, 0),
        rejectedEvidenceReasonCount: evalScoreExplainabilityPack.rows.reduce(
          (sum, row) => sum + row.rejectedEvidenceReasons.filter((reason) => reason.reason.trim().length > 0).length,
          0
        ),
        reproducibleEvalPackCount: evalScoreExplainabilityPack.rows.reduce((sum, row) => sum + row.reproducibleEvalPacks.length, 0),
        failClosedThresholdCount: evalScoreExplainabilityPack.rows.reduce((sum, row) => sum + row.failClosedThresholds.length, 0),
        surfaces: [...new Set(report?.questionExplainability?.rows.flatMap((row) => row.surfaces) ?? [])].sort((a, b) => a.localeCompare(b)),
        sourceRefs: evalScoreExplainabilityPack.sourceRefs,
        sourceRefCount: evalScoreExplainabilityPack.sourceRefCount,
        rows: evalScoreExplainabilityPack.rows.map((row) => ({
          questionId: row.questionId,
          acceptedEvidenceIds: row.acceptedEvidenceIds,
          rejectedEvidenceReasons: row.rejectedEvidenceReasons,
          repairHint: row.repairHint,
          status: row.status,
          rowHash: row.rowHash
        }))
      }
    : null;
  const questionExplainabilityReplayable = report?.questionExplainability?.replayable;
  const questionExplainabilityFailClosed = report?.questionExplainability?.failClosed;

  const policySha256 = fileSha(join(params.workspace, ".amc", "passport", "policy.yaml"));
  const canonSha256 = fileSha(canonPath(params.workspace));
  const bankSha256 = fileSha(diagnosticBankPath(params.workspace));
  const mechanicSha = params.policy.passportPolicy.contents.includeMechanicTargetsHashOnly
    ? fileSha(mechanicTargetsPath(params.workspace))
    : null;

  const generatedTs = fixedGeneratedTs ?? Date.now();
  const passport = passportJsonSchema.parse({
    v: 1,
    passportId: `pass_${hashPassportId(`${scope.type}:${scope.id}:${generatedTs}`, 16)}`,
    generatedTs,
    expiresTs: computePassportExpiresTs(generatedTs),
    scope: {
      type: scope.type,
      idHash: scopeIdHash
    },
    trust: {
      integrityIndex,
      correlationRatio,
      trustLabel,
      evidenceCoverage,
      notary: {
        enabled: notaryEnabled,
        fingerprint: notaryEnabled ? trustConfig.trust.notary.pinnedPubkeyFingerprint : null,
        attestationAgeMinutes: null
      }
    },
    status: {
      label,
      reasons: [...reasons].sort((a, b) => a.localeCompare(b))
    },
    maturity: {
      status: maturityStatus,
      overall: params.policy.passportPolicy.contents.includeMaturity ? overall : null,
      byFiveLayers: params.policy.passportPolicy.contents.includeMaturity
        ? layers
        : {
            strategicOps: null,
            leadership: null,
            culture: null,
            resilience: null,
            skills: null
      },
      unknownQuestionsCount,
      ...(questionExplainabilityHash ? { questionExplainabilityHash } : {}),
      ...(questionExplainabilitySummary ? { questionExplainabilitySummary } : {}),
      ...(questionExplainabilityReplayable !== undefined ? { questionExplainabilityReplayable } : {}),
      ...(questionExplainabilityFailClosed !== undefined ? { questionExplainabilityFailClosed } : {}),
      ...(questionScores ? { questionScores } : {})
    },
    strategyFailureRisks: params.policy.passportPolicy.contents.includeFiveStrategyRisks
      ? {
          ecosystemFocusRisk: forecastRisk.ecosystemFocusRisk,
          clarityPathRisk: forecastRisk.clarityPathRisk,
          economicSignificanceRisk: forecastRisk.economicSignificanceRisk,
          riskAssuranceRisk: forecastRisk.riskAssuranceRisk,
          digitalDualityRisk: forecastRisk.digitalDualityRisk
        }
      : {
          ecosystemFocusRisk: null,
          clarityPathRisk: null,
          economicSignificanceRisk: null,
          riskAssuranceRisk: null,
          digitalDualityRisk: null
        },
    valueDimensions: params.policy.passportPolicy.contents.includeFiveValueDims
      ? {
          emotionalValue: valueDimensions.emotional,
          functionalValue: valueDimensions.functional,
          economicValue: valueDimensions.economic,
          brandValue: valueDimensions.brand,
          lifetimeValue: valueDimensions.lifetime,
          valueScore: valueDimensions.valueScore
        }
      : {
          emotionalValue: null,
          functionalValue: null,
          economicValue: null,
          brandValue: null,
          lifetimeValue: null,
          valueScore: null
        },
    checkpoints: {
      cgxPackSha256,
      promptPackSha256: promptPackPresent ? promptPackSha256 : null,
      lastAssuranceCert: {
        status: assurance?.cert.status ?? "INSUFFICIENT_EVIDENCE",
        sha256: assurance?.sha256 ?? null,
        issuedTs: assurance?.cert.issuedTs ?? null,
        riskAssuranceScore: assurance?.cert.riskAssuranceScore ?? null
      },
      lastBench: {
        sha256: bench?.sha256 ?? null,
        generatedTs: bench?.generatedTs ?? null
      },
      lastAuditBinder: {
        sha256: auditCacheSha,
        generatedTs: auditCache?.generatedTs ?? null
      },
      lastValueSnapshot: {
        sha256: valueSnapshotSha,
        generatedTs: valueSnapshot?.generatedTs ?? null
      }
    },
    governanceSummary: {
      promptEnforcement: promptPolicy
        ? promptPolicy.promptPolicy.enforcement.mode === "ENFORCE" ? "ON" : "OFF"
        : "UNKNOWN",
      truthguard: promptPolicy
        ? promptPolicy.promptPolicy.truth.enforcementMode
        : "UNKNOWN",
      providerAllowlist: providerSummary.provider,
      modelAllowlist: providerSummary.model,
      toolAllowlist: toolSummary,
      approvals: approvalsSummary,
      leases: leasesSummary,
      pluginsIntegrity: pluginSummary
    },
    bindings: {
      passportPolicySha256: policySha256,
      canonSha256,
      bankSha256,
      mechanicTargetsSha256: mechanicSha,
      trustMode: trustConfig.trust.mode,
      notaryFingerprint: trustConfig.trust.mode === "NOTARY" ? trustConfig.trust.notary.pinnedPubkeyFingerprint : null
    },
    proofBindings: {
      transparencyRootSha256: "0".repeat(64),
      merkleRootSha256: "0".repeat(64),
      includedEventProofIds: [],
      calculationManifestSha256: "0".repeat(64)
    },
    issuance: selfIssuance(passportRevocationBinding(params.workspace))
  });

  const calculationManifest = {
    v: 1,
    scope,
    sourceHashes: {
      policySha256,
      canonSha256,
      bankSha256,
      cgxPackSha256,
      promptPackSha256: promptPackPresent ? promptPackSha256 : null,
      assuranceCertSha256: assurance?.sha256 ?? null,
      benchSha256: bench?.sha256 ?? null,
      auditBinderSha256: auditCacheSha,
      valueSnapshotSha256: valueSnapshotSha,
      mechanicTargetsSha256: mechanicSha
    },
    reportRunId: report?.runId ?? null,
    questionExplainabilityHash: questionExplainabilityHash ?? null,
    evalScoreExplainabilityPackHash: evalScoreExplainabilityPack?.packHash ?? null,
    evalScoreExplainabilityFailClosed: evalScoreExplainabilityPack?.failClosed ?? null,
    questionExplainabilityReplayable: questionExplainabilityReplayable ?? null,
    questionExplainabilityFailClosed: questionExplainabilityFailClosed ?? null,
    forecastGeneratedTs: loadVerifiedForecastArtifact(params.workspace, { type: scope.type, id: scope.id })?.generatedTs ?? null,
    generatedTs
  };

  return {
    passport,
    includedEventKinds,
    calculationManifest,
    sourceHashes: calculationManifest.sourceHashes
  };
}

/** Existing synchronous collection/default behavior. */
export function collectPassportData(params: Parameters<typeof collectPassportLocalData>[0]) {
  return collectPassportLocalData(params);
}
/** Internal actual producer projection: fixed clock; no workspace policy/plugin initialization during rechecks. */
export function collectPassportDataForPublication(params: Parameters<typeof collectPassportLocalData>[0], generatedTs: number, recordPasses: () => boolean) {
  return collectPassportLocalData(params, generatedTs, true, recordPasses);
}
