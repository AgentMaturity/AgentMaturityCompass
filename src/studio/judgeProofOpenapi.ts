import type {
  JudgeCalibrationGraphProofInput,
  JudgeCalibrationAgentStockBenchmarkProofInput,
  JudgeCalibrationAppealInput,
  JudgeCalibrationStabilityCheckInput,
  JudgeCalibrationThresholds
} from "../eval/judgeCalibration.js";
import { flag, number, object, stringList, text } from "./protectedOpenapi.js";

const rows = (items: object) => ({ type: "array", items });
export const referenceFields = {
  evidenceRefs: stringList,
  signedEvidenceRefs: rows(object({ evidenceId: text, eventHash: text, writerSig: text, eventType: text, sessionId: text,
    ts: number, trustTier: text }, ["evidenceId", "eventHash", "writerSig", "eventType", "sessionId", "ts", "trustTier"]))
};

function input<T>(properties: Record<keyof T, object>, optional: (keyof T & string)[] = []) {
  const skip = new Set<string>(optional);
  return object(properties, Object.keys(properties).filter(key => !skip.has(key)));
}

const graphProof = input<JudgeCalibrationGraphProofInput>({
  graphId: text, graphVersion: text, nodeGraphHash: text, scanNodeHash: text, metricNodeHashes: stringList,
  aggregationNodeHash: text, reportArtifactHash: text, cacheKeyHash: text, modelRoutingHash: text,
  promptVersionHash: text, parserVersionHash: text, costEstimateHash: text, caseReportManifestHash: text,
  datasetAdapterHash: text, executionPlanHash: text, structuredOutputSchemaHash: text,
  requiredMetricBranches: stringList, executedMetricBranches: stringList, perCaseReportCoverage0to1: number,
  cacheHitRate0to1: number, estimatedCostUsd: number, actualCostUsd: number, ...referenceFields
}, ["cacheHitRate0to1"]);

const agentStockBenchmarkProof = input<JudgeCalibrationAgentStockBenchmarkProofInput>({
  benchmarkId: text, benchmarkVersion: text, sourceRepository: text, sourceCommit: text,
  sourceTreeHash: text, licenseRefHash: text, readmeBlobHash: text, pyprojectHash: text,
  accountingMetricsHash: text, leaderboardHash: text, leaderboardMarkdownHash: text,
  strategyManifestHash: text, promptsTreeHash: text, rankingsTreeHash: text, portfolioTreeHash: text,
  strategyTreeHash: text, dataRawTreeHash: text, dataParquetTreeHash: text, scriptsTreeHash: text,
  dailyDigestTreeHash: text, benchmarkDate: text, marketUniverse: text, agentRosterHash: text,
  predictionPromptHash: text, futureOutcomeWindowHash: text, groundTruthPriceDataHash: text,
  rankingResultHash: text, pnlMetricHash: text, appealWorkflowHash: text, replayCommandHash: text,
  ciReceiptHash: text, rankedAgentCount: number, tickerCount: number, tradingDayCount: number,
  futureOutcomeCoverage0to1: number, leaderboardCoverage0to1: number, appealResolutionCoverage0to1: number,
  replayPassRate0to1: number, ...referenceFields
});

const appeal = input<JudgeCalibrationAppealInput>({
  appealId: text, itemId: text, status: { ...text, enum: ["open", "upheld", "overturned", "rejected"] },
  submittedBy: text, reviewer: text, outcomeReasonHash: text, ...referenceFields
}, ["reviewer", "outcomeReasonHash"]);

const stabilityCheck = input<JudgeCalibrationStabilityCheckInput>({
  itemId: text, checkpointId: text, stage: { ...text, enum: ["pointwise", "listwise", "pairwise"] },
  subsampleCount: number, rankingStability0to1: number, percentileScore0to1: number,
  tailFailureRate0to1: number, dataQuality0to1: number, ocrReadability0to1: number, pointwiseRank: number,
  listwiseRank: number, pairwiseWinRate0to1: number, ...referenceFields
}, [
  "checkpointId", "percentileScore0to1", "tailFailureRate0to1", "dataQuality0to1",
  "ocrReadability0to1", "pointwiseRank", "listwiseRank", "pairwiseWinRate0to1"
]);

const thresholds = object({
  minCalibrationRows: number, minJudgesPerItem: number, minInterJudgeAgreement0to1: number,
  maxMeanAbsoluteError0to1: number, maxSubjectiveMeanAbsoluteError0to1: number,
  maxObjectiveMeanAbsoluteError0to1: number, maxScoreVariance0to1: number,
  minStabilitySubsampleCount: number, minRankingStability0to1: number, maxTailFailureRate0to1: number,
  minDataQuality0to1: number, minOcrReadability0to1: number, requireGraphProofForLlmJudge: flag,
  minGraphMetricBranchCoverage0to1: number, minGraphPerCaseReportCoverage0to1: number,
  maxGraphCostEstimateDriftRatio: number, minAgentStockRankedAgentCount: number,
  minAgentStockTickerCount: number, minAgentStockTradingDayCount: number,
  minAgentStockFutureOutcomeCoverage0to1: number, minAgentStockLeaderboardCoverage0to1: number,
  minAgentStockAppealResolutionCoverage0to1: number, minAgentStockReplayPassRate0to1: number,
  requireSignedEvidence: flag, requireResolvedAppealsForFailedRows: flag
} satisfies Record<keyof JudgeCalibrationThresholds, object>);

export const judgeProofInputs = {
  graphProof, agentStockBenchmarkProof, appeals: rows(appeal), stabilityChecks: rows(stabilityCheck), thresholds,
  sourceRefs: stringList
};
