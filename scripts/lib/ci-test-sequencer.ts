import { createHash } from "node:crypto";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// Median file durations (seconds) of at least 90s in CI runs 46609821677, 46608438421 and 46599054215.
const slowTestSeconds = new Map([
  ["tests/a4/adaptBuildStaged.test.ts", 151],
  ["tests/a4/leases.test.ts", 207],
  ["tests/a4/p242ShippedCatalog.test.ts", 289],
  ["tests/a4/scenario06ChangedMarkets.test.ts", 128],
  ["tests/a4/scenario08FailedDeployment.test.ts", 210],
  ["tests/a4/scenario16EffectDriftCrash.test.ts", 121],
  ["tests/actions/receiptStates.test.ts", 112],
  ["tests/amcActionSuiteGate.test.ts", 142],
  ["tests/assuranceLabV2.test.ts", 151],
  ["tests/cliClaimLabels.e2e.test.ts", 662],
  ["tests/conformance/a4RecordClass.test.ts", 133],
  ["tests/evaluation/evaluatorCalibration.test.ts", 117],
  ["tests/evolve/evolveLanding.test.ts", 123],
  ["tests/evolve/evolveLoop.test.ts", 320],
  ["tests/evolve/evolveMetaRun.test.ts", 95],
  ["tests/executionApiParity.test.ts", 237],
  ["tests/federationPublisherHistoryQualification.test.ts", 117],
  ["tests/improvementLoop.test.ts", 157],
  ["tests/keys/asyncAssuranceCertificate.test.ts", 136],
  ["tests/keys/asyncBackupCreate.test.ts", 124],
  ["tests/keys/asyncVerifyRepair.test.ts", 110],
  ["tests/keys/atomicRotation.test.ts", 346],
  ["tests/lighthouse/financeOpsTools.test.ts", 159],
  ["tests/lighthouse/financeOracle.test.ts", 95],
  ["tests/lighthouse/financePaymentContext.test.ts", 131],
  ["tests/liveDriftEvidenceFieldsParity.test.ts", 181],
  ["tests/metricRowPublicContract.test.ts", 99],
  ["tests/nativeChatImageInput.test.ts", 93],
  ["tests/nativeMcpClient.test.ts", 168],
  ["tests/nativeOrderedAcpImageInput.test.ts", 103],
  ["tests/nativeOrderedImageSdk.test.ts", 113],
  ["tests/nativeRecordedReplay.test.ts", 131],
  ["tests/nativeSignedAudioPublic.test.ts", 132],
  ["tests/nativeUsdReservation.test.ts", 113],
  ["tests/nativeValidationRepair.test.ts", 115],
  ["tests/portableVerifierCliQualification.test.ts", 233],
  ["tests/postgresSessionEventStore.test.ts", 158],
  ["tests/publicDocsArtifact.test.ts", 97],
  ["tests/regulatedExamples.test.ts", 114],
  ["tests/runPrincipalLease.test.ts", 104],
  ["tests/sessionOrphanRepair.test.ts", 233],
  ["tests/sessionRewindReview.test.ts", 102],
  ["tests/sessionStoreConformance.test.ts", 235],
  ["tests/studioNativeTaskService.test.ts", 129],
  ["tests/trust/embeddedKeyForgery.test.ts", 194],
  ["tests/watchReceiptValidationParity.test.ts", 177],
  ["tests/workflowDurability.test.ts", 96],
  ["tests/wp10LessonTransfer.test.ts", 130],
]);

export function balanceTestShards<T>(files: readonly T[], count: number, pathOf: (file: T) => string): T[][] {
  const tests = files.map(file => {
    const path = pathOf(file);
    return {
      file,
      seconds: slowTestSeconds.get(path) ?? 5,
      hash: createHash("sha1").update(`/${path}`).digest("hex"),
    };
  }).sort((a, b) => b.seconds - a.seconds || a.hash.localeCompare(b.hash));

  const shards = Array.from({ length: count }, () => ({ seconds: 0, files: [] as T[] }));
  for (const test of tests) {
    const lightest = shards.reduce((a, b) => b.seconds < a.seconds ? b : a);
    lightest.files.push(test.file);
    lightest.seconds += test.seconds;
  }
  return shards.map(shard => shard.files);
}

export class CiTestSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    return balanceTestShards(files, shard.count, file => relative(root, file.moduleId).replaceAll("\\", "/"))[shard.index - 1]!;
  }
}
