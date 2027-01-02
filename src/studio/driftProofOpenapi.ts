import type { PromptLayerProviderDriftMetadata } from "../benchmarks/promptLayerProviderDrift.js";
import type { PromptfooProviderDriftMetadata } from "../benchmarks/promptfooProviderDrift.js";
import type { HumanloopProviderDriftMetadata } from "../benchmarks/humanloopProviderDrift.js";
import type { PatronusProviderDriftMetadata } from "../benchmarks/patronusProviderDrift.js";
import type { InspectProviderDriftMetadata } from "../benchmarks/inspectProviderDrift.js";
import type { TensorZeroProviderDriftMetadata } from "../benchmarks/tensorZeroProviderDrift.js";
import type { HelmProviderDriftMetadata } from "../benchmarks/helmProviderDrift.js";
import { integer, object, stringList, text } from "./protectedOpenapi.js";

const digest = { ...text, description: "Digest of the original artifact. Omit private content." };
const shared = {
  provider: text, model: text, canaryId: text, providerVersion: text, sourceRefHash: digest,
  canaryResultHash: digest, driftStatisticHash: digest, alertOrWaiverHash: digest,
  signedEvidenceBundleHash: digest, noSourceCopyProofHash: digest, metricIds: stringList, metricCount: integer
};

type Fields<T> = Record<keyof T, object>;
const fields = {
  promptLayer: {
    ...shared, promptVersionId: text, websiteSnapshotHash: digest, docsIndexHash: digest,
    promptRegistryHash: digest, promptTemplateSetHash: digest, evaluationDatasetHash: digest,
    traceExportHash: digest, metricReportHash: digest, providerRouteId: text, replayCommandHash: digest
  } satisfies Fields<PromptLayerProviderDriftMetadata>,
  promptfoo: {
    ...shared, promptfooVersion: text, repositorySnapshotHash: digest, packageManifestHash: digest,
    benchmarksModuleHash: digest, watchModuleHash: digest, apiModuleHash: digest, providerRouteHash: digest,
    evalConfigHash: digest, replayCommandHash: digest
  } satisfies Fields<PromptfooProviderDriftMetadata>,
  humanloop: {
    ...shared, fileVersionId: text, environmentId: text, evaluationRunId: text, websiteSnapshotHash: digest,
    docsIndexHash: digest, fileVersionExportHash: digest, logsExportHash: digest, datasetHash: digest,
    evaluatorConfigHash: digest, evaluatorResultsHash: digest, providerRouteId: text
  } satisfies Fields<HumanloopProviderDriftMetadata>,
  patronus: {
    ...shared, projectId: text, evaluationRunId: text, websiteSnapshotHash: digest, docsIndexHash: digest,
    datasetHash: digest, evaluatorConfigHash: digest, traceExportHash: digest, providerRouteHash: digest
  } satisfies Fields<PatronusProviderDriftMetadata>,
  inspect: {
    ...shared, taskId: text, evalRunId: text, inspectVersion: text, providerRouteId: text,
    websiteSnapshotHash: digest, docsIndexHash: digest, taskManifestHash: digest, datasetManifestHash: digest,
    solverConfigHash: digest, scorerConfigHash: digest, evalLogManifestHash: digest, scoreReportHash: digest,
    scorerIds: stringList
  } satisfies Fields<InspectProviderDriftMetadata>,
  tensorZero: {
    ...shared, tensorZeroVersion: text, providerRouteId: text, evaluationRunId: text,
    repositorySnapshotHash: digest, licenseRefHash: digest, defaultBranchHash: digest, releaseTagHash: digest,
    benchmarkModuleHash: digest, watchModuleHash: digest, apiModuleHash: digest, routingConfigHash: digest,
    canaryDatasetHash: digest, evaluatorConfigHash: digest, inferenceTraceHash: digest
  } satisfies Fields<TensorZeroProviderDriftMetadata>,
  helm: {
    ...shared, helmVersion: text, scenarioSuiteId: text, runId: text, providerRouteId: text,
    websiteSnapshotHash: digest, benchmarkCatalogHash: digest, scenarioSuiteManifestHash: digest,
    modelRegistrySnapshotHash: digest, runSpecHash: digest, adapterConfigHash: digest, metricSuiteHash: digest,
    leaderboardSnapshotHash: digest
  } satisfies Fields<HelmProviderDriftMetadata>
};

export function driftProof(key: keyof typeof fields, version?: string) {
  const required = ["provider", "model", "canaryId", "providerVersion"];
  if (version) required.push(version);
  const properties = fields[key];
  return { ...object(properties, required),
    description: "Supply all listed fields for a complete proof. The version must match this side of the comparison. A missing or mismatched digest can block evaluation even when the request is accepted.",
    "x-amc-complete-proof-fields": Object.keys(properties) };
}
