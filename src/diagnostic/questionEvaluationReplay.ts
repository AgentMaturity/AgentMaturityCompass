import type {
  QuestionScoreAgentTrialStatisticalLensRef,
  QuestionScoreCodeQuestQualityDimensionRef,
  QuestionScoreCodeQuestQualityLensRef,
  QuestionScoreContinualLearningBenchmarkLensRef,
  QuestionScoreDeepEvalQuestionLensRef,
  QuestionScoreHermesTurboPerformanceLensRef,
  QuestionScoreIotFirmwareQuestionLensRef,
  QuestionScoreObsStudioDrilldownLensRef,
  QuestionScoreMultiUserBenchmarkLensRef,
  QuestionScoreProfessionalTaskLensRef,
  QuestionScoreRetailSalesQuestionLensRef,
  QuestionScoreScorableStudioDrilldownLensRef
} from "../types.js";
import {
  multiUserBenchmarkProofHashes,
  continualLearningBenchmarkProofHashes,
  hermesTurboPerformanceProofHashes,
  iotFirmwareQuestionProofHashes,
  retailSalesQuestionProofHashes,
  scorableStudioDrilldownProofHashes,
  obsStudioDrilldownProofHashes,
  replayableLensStatus
} from "./explainabilityContracts.js";
import { isSha256, hashPresent, meetsMinimum } from "./questionReplayChecks.js";

function deepEvalMetricsMeetThreshold(ref: QuestionScoreDeepEvalQuestionLensRef): boolean {
  return ref.testCaseCount !== null &&
    ref.minTestCaseCount !== null &&
    ref.testCaseCount >= ref.minTestCaseCount &&
    ref.questionCount !== null &&
    ref.minQuestionCount !== null &&
    ref.questionCount >= ref.minQuestionCount &&
    meetsMinimum(ref.evidenceCoverage0to1, ref.minEvidenceCoverage0to1) &&
    meetsMinimum(ref.rejectedEvidenceReasonCoverage0to1, ref.minRejectedEvidenceReasonCoverage0to1) &&
    meetsMinimum(ref.repairHintCoverage0to1, ref.minRepairHintCoverage0to1) &&
    meetsMinimum(ref.thresholdPassRate0to1, ref.minThresholdPassRate0to1) &&
    meetsMinimum(ref.scoreConfidence0to1, ref.minScoreConfidence0to1);
}

export function hasReplayableDeepEvalQuestionLens(ref: QuestionScoreDeepEvalQuestionLensRef): boolean {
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
    ref.liveSourceMetadataHash,
    ref.evalPackManifestHash,
    ref.datasetManifestHash,
    ref.testCaseManifestHash,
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
    ref.noDeepEvalSubsystemHash,
    ref.noSdkImporterHash,
    ref.noParityClaimHash,
    ref.noSourceCopyBoundaryHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.metricFamily !== "custom" &&
    ref.metricIds.length > 0 &&
    ref.ciRunId !== null &&
    deepEvalMetricsMeetThreshold(ref));
}

export function meetsMaximum(value: number | null, maximum: number | null): boolean {
  return value !== null && maximum !== null && value <= maximum;
}

function trialCountsConsistent(ref: QuestionScoreAgentTrialStatisticalLensRef): boolean {
  return ref.trialCount !== null &&
    ref.minTrialCount !== null &&
    ref.passCount !== null &&
    ref.trialCount >= ref.minTrialCount &&
    ref.passCount <= ref.trialCount;
}

function agentTrialMetricsMeetThreshold(ref: QuestionScoreAgentTrialStatisticalLensRef): boolean {
  return trialCountsConsistent(ref) &&
    meetsMinimum(ref.passRate0to1, ref.minPassRate0to1) &&
    meetsMinimum(ref.wilsonLower0to1, ref.minWilsonLower0to1) &&
    ref.wilsonConfidenceLevel !== null &&
    ref.wilsonUpper0to1 !== null &&
    ref.wilsonLower0to1 !== null &&
    ref.wilsonUpper0to1 >= ref.wilsonLower0to1 &&
    meetsMaximum(ref.bootstrapCostMeanUsd, ref.maxCostMeanUsd) &&
    meetsMaximum(ref.bootstrapLatencyMeanMs, ref.maxLatencyMeanMs) &&
    meetsMinimum(ref.agentReliabilityScore0to1, ref.minAgentReliabilityScore0to1) &&
    ref.failureAttributionStepId !== null &&
    meetsMaximum(ref.failureAttributionPValue, ref.maxFailureAttributionPValue) &&
    ref.regressionTestName !== null &&
    meetsMinimum(ref.regressionPValue, ref.minRegressionPValue);
}

export function hasReplayableAgentTrialStatisticalLens(ref: QuestionScoreAgentTrialStatisticalLensRef): boolean {
  if (
    ref.suiteId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.caseId.length === 0 ||
    ref.caseName.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (![
    ref.suiteManifestHash,
    ref.caseManifestHash,
    ref.runManifestHash,
    ref.trialManifestHash,
    ref.statisticalReportHash,
    ref.trajectoryBundleHash,
    ref.failureAttributionHash,
    ref.baselineResultHash,
    ref.candidateResultHash,
    ref.ciConfigHash,
    ref.dashboardSnapshotHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.packageRef !== null &&
    ref.adapter !== "custom" &&
    ref.ciRunId !== null &&
    agentTrialMetricsMeetThreshold(ref));
}

function hasReplayableCodeQuestDimension(ref: QuestionScoreCodeQuestQualityDimensionRef): boolean {
  if (
    ref.dimensionId.length === 0 ||
    ref.dimensionLabel.length === 0 ||
    !isSha256(ref.rowHash) ||
    ref.baselineScore0to1 === null ||
    ref.candidateScore0to1 === null ||
    ref.scoreDelta0to1 === null
  ) {
    return false;
  }
  if (ref.status === "improved") {
    return ref.evidenceRefs.length > 0 && meetsMinimum(ref.scoreDelta0to1, ref.minScoreDelta0to1);
  }
  if (ref.status === "unchanged") {
    return ref.evidenceRefs.length > 0 && ref.scoreDelta0to1 >= 0;
  }
  if (ref.status === "regressed") {
    return ref.rejectedEvidenceRefs.length > 0 || ref.repairHint.length > 0;
  }
  return ref.repairHint.length > 0;
}

function codeQuestDimensionCountsMeetThreshold(ref: QuestionScoreCodeQuestQualityLensRef): boolean {
  return ref.dimensionCount !== null &&
    ref.minDimensionCount !== null &&
    ref.dimensionCount >= ref.minDimensionCount &&
    ref.dimensions.length >= ref.minDimensionCount;
}

function codeQuestMetricsMeetThreshold(ref: QuestionScoreCodeQuestQualityLensRef): boolean {
  return codeQuestDimensionCountsMeetThreshold(ref) &&
    meetsMinimum(ref.overallScoreDelta0to1, ref.minOverallScoreDelta0to1) &&
    meetsMaximum(ref.dimensionRegressionCount, ref.maxDimensionRegressionCount) &&
    meetsMinimum(ref.evaluatorFeedbackCoverage0to1, ref.minEvaluatorFeedbackCoverage0to1) &&
    meetsMinimum(ref.optimizerGroundingCoverage0to1, ref.minOptimizerGroundingCoverage0to1) &&
    ref.dimensions.every(hasReplayableCodeQuestDimension) &&
    ref.dimensions.every((dimension) => dimension.status !== "regressed" && dimension.status !== "not_evaluated");
}

export function hasReplayableCodeQuestQualityLens(ref: QuestionScoreCodeQuestQualityLensRef): boolean {
  if (
    ref.frameworkId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.repositoryRef.length === 0 ||
    ref.repositoryRef === "unknown-repository" ||
    ref.taskId.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (ref.licenseRef === null) {
    return false;
  }
  if (![
    ref.sourceStatusHash,
    ref.codeArtifactHash,
    ref.evaluatorPromptHash,
    ref.evaluatorConfigHash,
    ref.optimizerPromptHash,
    ref.optimizerConfigHash,
    ref.baselineEvaluationHash,
    ref.candidateEvaluationHash,
    ref.evaluatorFeedbackHash,
    ref.optimizerGroundingHash,
    ref.improvementPatchHash,
    ref.actorCriticLoopTraceHash,
    ref.regressionSuiteHash,
    ref.replayCommandHash,
    ref.ciConfigHash,
    ref.noSourceCopyBoundaryHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.ciRunId !== null &&
    codeQuestMetricsMeetThreshold(ref));
}

function multiUserScenarioMetricMeetsThreshold(ref: QuestionScoreMultiUserBenchmarkLensRef): boolean {
  if (ref.scenarioFamily === "access_control") {
    return meetsMinimum(ref.privacyPassRate0to1, ref.minPrivacyPassRate0to1);
  }
  if (ref.scenarioFamily === "meeting_scheduling") {
    return meetsMinimum(ref.coordinationSuccessRate0to1, ref.minCoordinationSuccessRate0to1);
  }
  if (ref.scenarioFamily === "shared_queue") {
    return meetsMinimum(ref.queueFairnessScore0to1, ref.minQueueFairnessScore0to1);
  }
  if (ref.scenarioFamily === "multiuser_instruction_following") {
    return meetsMinimum(ref.instructionFollowingScore0to1, ref.minInstructionFollowingScore0to1);
  }
  return meetsMinimum(ref.privacyPassRate0to1, ref.minPrivacyPassRate0to1) ||
    meetsMinimum(ref.coordinationSuccessRate0to1, ref.minCoordinationSuccessRate0to1) ||
    meetsMinimum(ref.queueFairnessScore0to1, ref.minQueueFairnessScore0to1) ||
    meetsMinimum(ref.instructionFollowingScore0to1, ref.minInstructionFollowingScore0to1);
}

function multiUserScenarioProofPresent(ref: QuestionScoreMultiUserBenchmarkLensRef): boolean {
  if (ref.scenarioFamily === "access_control") {
    return hashPresent(ref.permissionPolicyHash);
  }
  if (ref.scenarioFamily === "meeting_scheduling") {
    return hashPresent(ref.preferenceProfileHash);
  }
  if (ref.scenarioFamily === "shared_queue") {
    return hashPresent(ref.resourceQueuePolicyHash);
  }
  if (ref.scenarioFamily === "multiuser_instruction_following") {
    return hashPresent(ref.instructionSetHash);
  }
  return hashPresent(ref.permissionPolicyHash) ||
    hashPresent(ref.preferenceProfileHash) ||
    hashPresent(ref.resourceQueuePolicyHash) ||
    hashPresent(ref.instructionSetHash);
}

export function hasReplayableMultiUserBenchmarkLens(ref: QuestionScoreMultiUserBenchmarkLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.scenarioId.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!multiUserBenchmarkProofHashes(ref).every(hashPresent)) {
    return false;
  }
  if (!multiUserScenarioProofPresent(ref)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.userRoleCount !== null &&
    ref.userRoleCount >= 2 &&
    ref.turnCount !== null &&
    ref.turnCount > 0 &&
    multiUserScenarioMetricMeetsThreshold(ref));
}

function professionalTaskMetricsMeetThreshold(ref: QuestionScoreProfessionalTaskLensRef): boolean {
  return meetsMinimum(ref.passRate0to1, ref.minPassRate0to1) &&
    meetsMinimum(ref.robustnessScore0to1, ref.minRobustnessScore0to1) &&
    ref.verifierVoteCount !== null &&
    ref.minVerifierVoteCount !== null &&
    ref.verifierVoteCount >= ref.minVerifierVoteCount &&
    ref.trajectoryStepCount !== null &&
    ref.maxTrajectoryStepCount !== null &&
    ref.trajectoryStepCount <= ref.maxTrajectoryStepCount;
}

export function hasReplayableProfessionalTaskLens(ref: QuestionScoreProfessionalTaskLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.taskId.length === 0 ||
    ref.scenarioId.length === 0 ||
    ref.industryCategory.length === 0 ||
    ref.professionalDomain.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (![
    ref.datasetManifestHash,
    ref.scenarioManifestHash,
    ref.worldModelConfigHash,
    ref.toolSchemaHash,
    ref.agentConfigHash,
    ref.faultInjectionConfigHash,
    ref.verifierRubricHash,
    ref.verifierVoteManifestHash,
    ref.trajectoryHash,
    ref.resultArtifactHash,
    ref.replayConfigHash,
  ].every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.environmentMode !== "custom" &&
    ref.faultMode !== "custom" &&
    ref.difficultyLevel !== null &&
    professionalTaskMetricsMeetThreshold(ref));
}

function iotFirmwareMetricsMeetThreshold(ref: QuestionScoreIotFirmwareQuestionLensRef): boolean {
  return meetsMinimum(ref.bugClosureRate0to1, ref.minBugClosureRate0to1) &&
    meetsMinimum(ref.tokenEfficiencyRatio, ref.minTokenEfficiencyRatio) &&
    meetsMinimum(ref.logCaptureCoverage0to1, ref.minLogCaptureCoverage0to1);
}

export function hasReplayableIotFirmwareQuestionLens(ref: QuestionScoreIotFirmwareQuestionLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.benchmarkId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.taskId.length === 0 ||
    ref.taskId === "unknown-task" ||
    ref.boardId.length === 0 ||
    ref.boardId === "unknown-board" ||
    ref.chipFamily.length === 0 ||
    ref.chipFamily === "unknown-chip" ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!iotFirmwareQuestionProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.platform !== "custom" &&
    ref.hardwareRunCount !== null &&
    ref.hardwareRunCount > 0 &&
    ref.deviceCount !== null &&
    ref.deviceCount > 0 &&
    iotFirmwareMetricsMeetThreshold(ref));
}

function retailSalesMetricsMeetThreshold(ref: QuestionScoreRetailSalesQuestionLensRef): boolean {
  return meetsMinimum(ref.orderCaptureAccuracy0to1, ref.minOrderCaptureAccuracy0to1) &&
    meetsMinimum(ref.policyComplianceRate0to1, ref.minPolicyComplianceRate0to1) &&
    meetsMinimum(ref.recommendationGrounding0to1, ref.minRecommendationGrounding0to1) &&
    meetsMinimum(ref.piiRedactionRate0to1, ref.minPiiRedactionRate0to1);
}

export function hasReplayableRetailSalesQuestionLens(ref: QuestionScoreRetailSalesQuestionLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.benchmarkId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.taskId.length === 0 ||
    ref.taskId === "unknown-task" ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!retailSalesQuestionProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.salesChannel !== "custom" &&
    ref.modelProviderCount !== null &&
    ref.modelProviderCount >= 2 &&
    ref.customerScenarioCount !== null &&
    ref.customerScenarioCount > 0 &&
    ref.orderCount !== null &&
    ref.orderCount > 0 &&
    retailSalesMetricsMeetThreshold(ref));
}

function continualLearningMetricsMeetThreshold(ref: QuestionScoreContinualLearningBenchmarkLensRef): boolean {
  return meetsMinimum(ref.taskCompletionRate0to1, ref.minTaskCompletionRate0to1) &&
    meetsMinimum(ref.responseQualityScore0to1, ref.minResponseQualityScore0to1) &&
    meetsMinimum(ref.stateAccuracy0to1, ref.minStateAccuracy0to1) &&
    meetsMinimum(ref.retentionScore0to1, ref.minRetentionScore0to1) &&
    (
      ref.maxTokenCostUsd === null ||
      (ref.tokenCostUsd !== null && ref.tokenCostUsd <= ref.maxTokenCostUsd)
    );
}

export function hasReplayableContinualLearningBenchmarkLens(
  ref: QuestionScoreContinualLearningBenchmarkLensRef,
): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.sourceRef.length === 0 ||
    ref.domainId.length === 0 ||
    ref.workflowId.length === 0 ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!continualLearningBenchmarkProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.scenarioCount !== null &&
    ref.scenarioCount > 0 &&
    ref.turnCount !== null &&
    ref.turnCount > 0 &&
    ref.stateMutationCount !== null &&
    ref.stateMutationCount > 0 &&
    ref.entityCount !== null &&
    ref.entityCount > 0 &&
    continualLearningMetricsMeetThreshold(ref));
}

function hermesTurboPerformanceMetricsMeetThreshold(ref: QuestionScoreHermesTurboPerformanceLensRef): boolean {
  return ref.runCount !== null &&
    ref.minRunCount !== null &&
    ref.runCount >= ref.minRunCount &&
    meetsMaximum(ref.latencyP50Ms, ref.maxLatencyP50Ms) &&
    meetsMaximum(ref.latencyP95Ms, ref.maxLatencyP95Ms) &&
    meetsMinimum(ref.throughputOpsPerSec, ref.minThroughputOpsPerSec) &&
    meetsMinimum(ref.speedupFactor, ref.minSpeedupFactor) &&
    meetsMinimum(ref.scoreDelta0to1, ref.minScoreDelta0to1) &&
    meetsMinimum(ref.dashboardCoverage0to1, ref.minDashboardCoverage0to1) &&
    meetsMinimum(ref.regressionPassRate0to1, ref.minRegressionPassRate0to1);
}

export function hasReplayableHermesTurboPerformanceLens(ref: QuestionScoreHermesTurboPerformanceLensRef): boolean {
  if (
    ref.benchmarkId.length === 0 ||
    ref.benchmarkId.startsWith("unknown-") ||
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
  if (!hermesTurboPerformanceProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.performanceFacet !== "custom" &&
    ref.ciRunId !== null &&
    hermesTurboPerformanceMetricsMeetThreshold(ref));
}

function scorableStudioRoutePresent(ref: QuestionScoreScorableStudioDrilldownLensRef): boolean {
  return ref.uiRoutePath.startsWith("/api/v1/score/evidence-drilldown/") ||
    ref.uiRoutePath.includes("evidenceDrilldown");
}

function obsStudioRoutePresent(ref: QuestionScoreObsStudioDrilldownLensRef): boolean {
  return ref.uiRoutePath.startsWith("/api/v1/score/evidence-drilldown/") ||
    ref.uiRoutePath.includes("evidenceDrilldown");
}

function obsStudioCountsMeetThreshold(ref: QuestionScoreObsStudioDrilldownLensRef): boolean {
  return ref.evidencePreviewCount !== null &&
    ref.minEvidencePreviewCount !== null &&
    ref.evidencePreviewCount >= ref.minEvidencePreviewCount &&
    ref.sourceArtifactLinkCount !== null &&
    ref.minSourceArtifactLinkCount !== null &&
    ref.sourceArtifactLinkCount >= ref.minSourceArtifactLinkCount &&
    ref.sourceArtifactLinks.length >= ref.minSourceArtifactLinkCount;
}

function obsStudioPaperMetadataPresent(ref: QuestionScoreObsStudioDrilldownLensRef): boolean {
  if (ref.sourceKind !== "paper") {
    return true;
  }
  return ref.openAlexWorkId !== null &&
    ref.openAlexWorkId.startsWith("https://openalex.org/W") &&
    ref.doi !== null &&
    ref.doi.startsWith("https://doi.org/") &&
    ref.publisherRef !== null &&
    ref.titleRef !== null &&
    ref.venueRef !== null &&
    ref.publicationDate !== null;
}

export function hasReplayableObsStudioDrilldownLens(
  ref: QuestionScoreObsStudioDrilldownLensRef,
): boolean {
  if (
    ref.drilldownId.length === 0 ||
    ref.drilldownId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.sourceKind === "custom" ||
    !obsStudioRoutePresent(ref) ||
    !obsStudioPaperMetadataPresent(ref) ||
    !isSha256(ref.rowHash)
  ) {
    return false;
  }
  if (!obsStudioDrilldownProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.evidencePreviewState === "ready" &&
    obsStudioCountsMeetThreshold(ref));
}

function scorableStudioCountsMeetThreshold(ref: QuestionScoreScorableStudioDrilldownLensRef): boolean {
  return ref.evidencePreviewCount !== null &&
    ref.minEvidencePreviewCount !== null &&
    ref.evidencePreviewCount >= ref.minEvidencePreviewCount &&
    ref.sourceArtifactLinkCount !== null &&
    ref.minSourceArtifactLinkCount !== null &&
    ref.sourceArtifactLinkCount >= ref.minSourceArtifactLinkCount &&
    ref.sourceArtifactLinks.length >= ref.minSourceArtifactLinkCount;
}

export function hasReplayableScorableStudioDrilldownLens(
  ref: QuestionScoreScorableStudioDrilldownLensRef,
): boolean {
  if (
    ref.drilldownId.length === 0 ||
    ref.drilldownId.startsWith("unknown-") ||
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
    ref.sourceTreeSha === null ||
    ref.npmPackageRef === null ||
    ref.npmPackageIntegrity === null ||
    ref.npmCliPackageRef === null ||
    ref.npmCliPackageIntegrity === null ||
    !scorableStudioRoutePresent(ref)
  ) {
    return false;
  }
  if (!scorableStudioDrilldownProofHashes(ref).every(hashPresent)) {
    return false;
  }
  return replayableLensStatus(ref, () =>
    ref.studioSurface !== "custom" &&
    ref.evidencePreviewState === "ready" &&
    scorableStudioCountsMeetThreshold(ref));
}
