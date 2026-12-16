import type {
  QuestionScoreBenchmarkCriterionRef,
  QuestionScoreBenchmarkSubmissionLensRef,
  QuestionScoreCriterionDiagnosticRef,
  QuestionScoreEvalAiLibraryQuestionLensRef,
  QuestionScoreIncidentTriageLensRef,
  QuestionScoreLandscapeLensRef,
  QuestionScoreOpenModelRagQuestionLensRef,
  QuestionScoreOpikEvaluationQuestionLensRef,
  QuestionScoreRagFlowDiagnosticRef,
  QuestionScoreRubricLensRef,
  QuestionScoreExplainabilityRow,
  QuestionScoreTestSuiteEvaluationLensRef,
  QuestionScoreSignedEvidenceRef
} from "../types.js";
import { incidentTriageProofHashes, benchmarkSubmissionProofHashes, replayableLensStatus } from "./explainabilityContracts.js";
import { isSha256, isGitSha, hashPresent, meetsMinimum } from "./questionReplayChecks.js";
import {
  hasReplayableDeepEvalQuestionLens,
  hasReplayableAgentTrialStatisticalLens,
  hasReplayableCodeQuestQualityLens,
  hasReplayableMultiUserBenchmarkLens,
  hasReplayableProfessionalTaskLens,
  hasReplayableIotFirmwareQuestionLens,
  hasReplayableRetailSalesQuestionLens,
  hasReplayableContinualLearningBenchmarkLens,
  hasReplayableHermesTurboPerformanceLens,
  hasReplayableObsStudioDrilldownLens,
  hasReplayableScorableStudioDrilldownLens
} from "./questionEvaluationReplay.js";

export function replayableQuestionRow(row: QuestionScoreExplainabilityRow): boolean {
  return isSha256(row.rowHash) &&
    row.acceptedEvidenceIds.length > 0 &&
    row.signedEvidenceRefs.length === row.acceptedEvidenceIds.length &&
    row.evidenceWindow.eventCount === row.acceptedEvidenceIds.length &&
    row.evidenceWindow.distinctSessionCount > 0 &&
    row.signedEvidenceRefs.every(hasSignedEvidence) &&
    row.rejectedEvidence.every(hasSignedEvidence) &&
    row.criteriaDiagnostics.length > 0 &&
    row.criteriaDiagnostics.every(hasReplayableCriterion) &&
    row.rubricLens.every(hasReplayableRubricLens) &&
    row.ragFlowDiagnostics.every(hasReplayableRagFlowDiagnostic) &&
    row.landscapeLens.every(hasReplayableLandscapeLens) &&
    row.incidentTriageLens.every(hasReplayableIncidentTriageLens) &&
    row.benchmarkSubmissionLens.every(hasReplayableBenchmarkSubmissionLens) &&
    row.testSuiteEvaluationLens.every(hasReplayableTestSuiteEvaluationLens) &&
    row.evalAiLibraryQuestionLens.every(hasReplayableEvalAiLibraryQuestionLens) &&
    row.openModelRagQuestionLens.every(hasReplayableOpenModelRagQuestionLens) &&
    row.opikEvaluationQuestionLens.every(hasReplayableOpikEvaluationQuestionLens) &&
    row.deepEvalQuestionLens.every(hasReplayableDeepEvalQuestionLens) &&
    row.statisticalAgentTrialLens.every(hasReplayableAgentTrialStatisticalLens) &&
    row.codeQuestQualityLens.every(hasReplayableCodeQuestQualityLens) &&
    row.multiUserBenchmarkLens.every(hasReplayableMultiUserBenchmarkLens) &&
    row.professionalTaskLens.every(hasReplayableProfessionalTaskLens) &&
    row.iotFirmwareQuestionLens.every(hasReplayableIotFirmwareQuestionLens) &&
    row.retailSalesQuestionLens.every(hasReplayableRetailSalesQuestionLens) &&
    row.continualLearningBenchmarkLens.every(hasReplayableContinualLearningBenchmarkLens) &&
    row.hermesTurboPerformanceLens.every(hasReplayableHermesTurboPerformanceLens) &&
    row.scorableStudioDrilldownLens.every(hasReplayableScorableStudioDrilldownLens) &&
    (row.obsStudioDrilldownLens ?? []).every(hasReplayableObsStudioDrilldownLens);
}

export function hasSignedEvidence(ref: QuestionScoreSignedEvidenceRef): boolean {
  return ref.evidenceId.length > 0 && ref.eventHash.length > 0 && ref.writerSig.length > 0;
}

function hasReplayableCriterion(ref: QuestionScoreCriterionDiagnosticRef): boolean {
  if (ref.criterionId.length === 0) {
    return false;
  }
  if (ref.status === "satisfied") {
    return ref.evidenceRefs.length > 0;
  }
  if (ref.status === "failed") {
    return ref.evidenceRefs.length > 0 || ref.rejectedEvidenceRefs.length > 0;
  }
  return true;
}

function hasReplayableRubricLens(ref: QuestionScoreRubricLensRef): boolean {
  if (ref.rubricId.length === 0 || ref.rubricVersion.length === 0 || ref.checks.length === 0) {
    return false;
  }
  if (ref.deepReviewCertificateHash !== null && !isSha256(ref.deepReviewCertificateHash)) {
    return false;
  }
  return ref.checks.every((check) => {
    if (check.checkId.length === 0 || check.pillar.length === 0) {
      return false;
    }
    if (check.status === "pass" || check.status === "partial") {
      return check.evidenceRefs.length > 0;
    }
    if (check.status === "fail") {
      return check.evidenceRefs.length > 0 || check.rejectedEvidenceRefs.length > 0 || check.fixHint.length > 0;
    }
    return true;
  });
}

function validOptionalHash(value: string | null): boolean {
  return value === null || isSha256(value);
}

function hasReplayableRagFlowDiagnostic(ref: QuestionScoreRagFlowDiagnosticRef): boolean {
  if (ref.flowId.length === 0) {
    return false;
  }
  if (![
    ref.flowDagHash,
    ref.paramConfigHash,
    ref.evalSetHash,
    ref.evaluatorFlowHash,
    ref.dataMappingHash,
    ref.variantConfigHash,
    ref.deploymentArtifactHash
  ].every(validOptionalHash)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.flowDagHash !== null &&
    ref.paramConfigHash !== null &&
    ref.evalSetHash !== null &&
    ref.batchRunId !== null &&
    ref.evaluatorFlowHash !== null &&
    ref.groundTruthColumn !== null &&
    ref.dataMappingHash !== null &&
    ref.metricIds.length > 0);
}

export function hasReplayableLandscapeLens(ref: QuestionScoreLandscapeLensRef): boolean {
  if (ref.landscapeId.length === 0 || ref.sourceRef.length === 0) {
    return false;
  }
  if (!ref.datasetHashes.every(isSha256)) {
    return false;
  }
  if (ref.status === "satisfied") {
    const freshnessWithinLimit =
      ref.freshnessDays !== null &&
      ref.maxAllowedFreshnessDays !== null &&
      ref.freshnessDays <= ref.maxAllowedFreshnessDays;
    return ref.evidenceRefs.length > 0 &&
      ref.datasetRefs.length > 0 &&
      ref.datasetHashes.length > 0 &&
      ref.lastVerifiedAt !== null &&
      freshnessWithinLimit &&
      ref.cohortRefs.length > 0 &&
      (ref.benchmarkRefs.length > 0 || ref.toolOrModelRefs.length > 0);
  }
  if (ref.status === "failed") {
    return ref.evidenceRefs.length > 0 || ref.rejectedEvidenceRefs.length > 0 || ref.repairHint.length > 0;
  }
  return ref.repairHint.length > 0;
}

export function hasReplayableIncidentTriageLens(ref: QuestionScoreIncidentTriageLensRef): boolean {
  if (
    ref.environmentId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.taskId.length === 0 ||
    ref.scenarioId.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!incidentTriageProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.deterministicGrader &&
    meetsMinimum(ref.reward0to1, ref.minReward0to1) &&
    meetsMinimum(ref.rootCauseScore0to1, ref.minRootCauseScore0to1) &&
    meetsMinimum(ref.redHerringFilterScore0to1, ref.minRedHerringFilterScore0to1) &&
    meetsMinimum(ref.orderedRemediationScore0to1, ref.minOrderedRemediationScore0to1) &&
    ref.maxSteps !== null &&
    ref.stepCount !== null &&
    ref.stepCount <= ref.maxSteps);
}

function hasReplayableBenchmarkCriterion(ref: QuestionScoreBenchmarkCriterionRef): boolean {
  if (ref.criterionId.length === 0 || ref.repairHint.length === 0) {
    return false;
  }
  if (ref.score0to1 === null) {
    return false;
  }
  if (ref.status === "satisfied") {
    return ref.evidenceRefs.length > 0;
  }
  if (ref.status === "failed") {
    return ref.evidenceRefs.length > 0 || ref.rejectedEvidenceRefs.length > 0;
  }
  return ref.repairHint.length > 0;
}

export function hasReplayableBenchmarkSubmissionLens(ref: QuestionScoreBenchmarkSubmissionLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.submissionId.length === 0 ||
    ref.taskId.length === 0 ||
    ref.taskCategory.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!benchmarkSubmissionProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.submissionVersion !== null &&
    ref.agentVersion !== null &&
    ref.submittedAt !== null &&
    (ref.taskStatus === "success" || ref.taskStatus === "warning") &&
    ref.overallScore0to100 !== null &&
    ref.categoryScore0to100 !== null &&
    ref.speedMs !== null &&
    ref.costUsd !== null &&
    ref.leaderboardMetricViews.length > 0 &&
    ref.criterionScores.length > 0 &&
    ref.criterionScores.every(hasReplayableBenchmarkCriterion));
}

export function hasReplayableTestSuiteEvaluationLens(ref: QuestionScoreTestSuiteEvaluationLensRef): boolean {
  if (
    ref.suiteId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.datasetRef.length === 0 ||
    ref.testCaseId.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (![
    ref.datasetHash,
    ref.testCaseHash,
    ref.evaluatorConfigHash,
    ref.experimentResultHash,
    ref.exportArtifactHash,
    ref.ciConfigHash,
  ].every(hashPresent)) {
    return false;
  }
  if (ref.agentBehaviorEvaluation && ![
    ref.traceArtifactHash,
    ref.toolCallValidationHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.evaluatorIds.length > 0 &&
    ref.experimentRunId !== null &&
    ref.ciRunId !== null &&
    meetsMinimum(ref.passRate0to1, ref.minPassRate0to1) &&
    meetsMinimum(ref.averageScore0to1, ref.threshold0to1));
}

function sourceHashPresent(value: string | null): boolean {
  return value !== null && (isSha256(value) || isGitSha(value));
}

function evalAiLibraryMetricsMeetThreshold(ref: QuestionScoreEvalAiLibraryQuestionLensRef): boolean {
  return ref.providerCount !== null &&
    ref.minProviderCount !== null &&
    ref.providerCount >= ref.minProviderCount &&
    ref.metricCount !== null &&
    ref.minMetricCount !== null &&
    ref.metricCount >= ref.minMetricCount &&
    ref.questionCount !== null &&
    ref.minQuestionCount !== null &&
    ref.questionCount >= ref.minQuestionCount &&
    meetsMinimum(ref.evidenceCoverage0to1, ref.minEvidenceCoverage0to1) &&
    meetsMinimum(ref.rejectedEvidenceReasonCoverage0to1, ref.minRejectedEvidenceReasonCoverage0to1) &&
    meetsMinimum(ref.repairHintCoverage0to1, ref.minRepairHintCoverage0to1) &&
    meetsMinimum(ref.regressionPassRate0to1, ref.minRegressionPassRate0to1) &&
    meetsMinimum(ref.scoreConfidence0to1, ref.minScoreConfidence0to1);
}

export function hasReplayableEvalAiLibraryQuestionLens(ref: QuestionScoreEvalAiLibraryQuestionLensRef): boolean {
  if (
    ref.frameworkId.length === 0 ||
    ref.frameworkId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.repositoryRef.length === 0 ||
    ref.repositoryRef === "unknown-repository" ||
    ref.defaultBranch.length === 0 ||
    ref.defaultBranch === "unknown-branch" ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (
    ref.licenseRef === null ||
    ref.licenseSpdxId === null ||
    ref.sourceCommitSha === null ||
    ref.sourceTreeSha === null
  ) {
    return false;
  }
  if (![
    ref.readmeArtifactHash,
    ref.licenseArtifactHash,
    ref.noticeArtifactHash,
    ref.pyprojectArtifactHash,
    ref.requirementsArtifactHash,
    ref.evalLibTreeHash,
    ref.metricsTreeHash,
    ref.agentMetricsTreeHash,
    ref.securityMetricsTreeHash,
    ref.tracingTreeHash,
    ref.dashboardArtifactHash,
    ref.evaluationSchemaHash,
    ref.testcasesSchemaHash,
    ref.metricPatternHash,
    ref.llmClientHash,
  ].every(sourceHashPresent)) {
    return false;
  }
  if (![
    ref.sourceStatusHash,
    ref.evalPackManifestHash,
    ref.datasetManifestHash,
    ref.questionSetHash,
    ref.questionTraceHash,
    ref.evaluatorConfigHash,
    ref.metricResultHash,
    ref.scoreBreakdownHash,
    ref.acceptedEvidenceLedgerHash,
    ref.rejectedEvidenceLedgerHash,
    ref.repairHintHash,
    ref.regressionThresholdHash,
    ref.ciConfigHash,
    ref.noSourceCopyBoundaryHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.metricFamily !== "custom" &&
    ref.metricIds.length > 0 &&
    ref.ciRunId !== null &&
    evalAiLibraryMetricsMeetThreshold(ref));
}

function openModelRagMetricsMeetThreshold(ref: QuestionScoreOpenModelRagQuestionLensRef): boolean {
  return ref.ragQueryCount !== null &&
    ref.minRagQueryCount !== null &&
    ref.ragQueryCount >= ref.minRagQueryCount &&
    meetsMinimum(ref.retrievalGroundingScore0to1, ref.minRetrievalGroundingScore0to1) &&
    meetsMinimum(ref.answerRelevanceScore0to1, ref.minAnswerRelevanceScore0to1) &&
    meetsMinimum(ref.evidenceCoverage0to1, ref.minEvidenceCoverage0to1) &&
    meetsMinimum(ref.rejectedEvidenceReasonCoverage0to1, ref.minRejectedEvidenceReasonCoverage0to1) &&
    meetsMinimum(ref.repairHintCoverage0to1, ref.minRepairHintCoverage0to1) &&
    meetsMinimum(ref.regressionPassRate0to1, ref.minRegressionPassRate0to1);
}

export function hasReplayableOpenModelRagQuestionLens(ref: QuestionScoreOpenModelRagQuestionLensRef): boolean {
  if (
    ref.frameworkId.length === 0 ||
    ref.frameworkId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.repositoryRef.length === 0 ||
    ref.repositoryRef === "unknown-repository" ||
    ref.defaultBranch.length === 0 ||
    ref.defaultBranch === "unknown-branch" ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (ref.sourceCommitSha === null || ref.sourceTreeSha === null) {
    return false;
  }
  if (![
    ref.licenseBoundaryHash,
    ref.sourceStatusHash,
    ref.retrievalTraceHash,
    ref.questionSetHash,
    ref.questionTraceHash,
    ref.evaluatorConfigHash,
    ref.metricResultHash,
    ref.scoreBreakdownHash,
    ref.rejectedEvidenceLedgerHash,
    ref.repairHintHash,
    ref.regressionThresholdHash,
    ref.ciConfigHash,
    ref.noSourceCopyBoundaryHash,
  ].every(hashPresent)) {
    return false;
  }
  if (![
    ref.readmeArtifactHash,
    ref.javaSourceTreeHash,
    ref.buildConfigHash,
    ref.dependencyManifestHash,
    ref.langChain4jIntegrationHash,
    ref.ollamaRuntimeConfigHash,
    ref.ragPipelineHash,
    ref.ragCorpusManifestHash,
    ref.embeddingConfigHash,
    ref.evaluationManifestHash,
  ].every(sourceHashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.ciRunId !== null &&
    ref.runtime !== "custom" &&
    ref.openModelIds.length > 0 &&
    ref.evaluationMetricIds.length > 0 &&
    openModelRagMetricsMeetThreshold(ref));
}

function opikEvaluationMetricsMeetThreshold(ref: QuestionScoreOpikEvaluationQuestionLensRef): boolean {
  return ref.traceCount !== null &&
    ref.minTraceCount !== null &&
    ref.traceCount >= ref.minTraceCount &&
    ref.questionCount !== null &&
    ref.minQuestionCount !== null &&
    ref.questionCount >= ref.minQuestionCount &&
    meetsMinimum(ref.evidenceCoverage0to1, ref.minEvidenceCoverage0to1) &&
    meetsMinimum(ref.rejectedEvidenceReasonCoverage0to1, ref.minRejectedEvidenceReasonCoverage0to1) &&
    meetsMinimum(ref.repairHintCoverage0to1, ref.minRepairHintCoverage0to1) &&
    meetsMinimum(ref.thresholdPassRate0to1, ref.minThresholdPassRate0to1) &&
    meetsMinimum(ref.scoreConfidence0to1, ref.minScoreConfidence0to1);
}

export function hasReplayableOpikEvaluationQuestionLens(ref: QuestionScoreOpikEvaluationQuestionLensRef): boolean {
  if (
    ref.lensId.length === 0 ||
    ref.lensId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.productUrl.length === 0 ||
    ref.questionIdRef.length === 0 ||
    ref.questionIdRef === "unknown-question-id" ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (![
    ref.liveRelevanceCheckHash,
    ref.datasetManifestHash,
    ref.traceExportHash,
    ref.evalPackManifestHash,
    ref.questionSetHash,
    ref.questionTraceHash,
    ref.evaluatorConfigHash,
    ref.metricResultHash,
    ref.scoreBreakdownHash,
    ref.acceptedEvidenceLedgerHash,
    ref.rejectedEvidenceLedgerHash,
    ref.repairHintHash,
    ref.thresholdPolicyHash,
    ref.signedEvidenceRowsHash,
    ref.ciConfigHash,
    ref.noParityClaimHash,
    ref.noSourceCopyBoundaryHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.metricFamily !== "custom" &&
    ref.metricIds.length > 0 &&
    ref.projectRef !== null &&
    ref.experimentRef !== null &&
    ref.ciRunId !== null &&
    opikEvaluationMetricsMeetThreshold(ref));
}
