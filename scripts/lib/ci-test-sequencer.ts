import { createHash } from "node:crypto";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// Median file durations (at least 90s) from main CI runs 46816164585 through 47467034032.
const slowTestSeconds = new Map([
  ["tests/a4/adaptBuildStaged.test.ts", 148],
  ["tests/a4/adaptLockMismatch.test.ts", 233],
  ["tests/a4/leases.test.ts", 198],
  ["tests/a4/p242ShippedCatalog.test.ts", 299],
  ["tests/a4/scenario06ChangedMarkets.test.ts", 119],
  ["tests/a4/scenario08FailedDeployment.test.ts", 184],
  ["tests/a4/scenario16EffectDriftCrash.test.ts", 112],
  ["tests/actions/receiptStates.test.ts", 120],
  ["tests/amcActionSuiteGate.test.ts", 151],
  ["tests/assurance/executed/runnerReplay.test.ts", 107],
  ["tests/assuranceLab.test.ts", 159],
  ["tests/assuranceLabV2.test.ts", 276],
  ["tests/cliClaimLabels.e2e.test.ts", 612],
  ["tests/conformance/a4RecordClass.test.ts", 114],
  ["tests/domainExampleMode.test.ts", 99],
  ["tests/evaluation/evalResumeHl48.test.ts", 122],
  ["tests/evaluation/evaluatorCalibration.test.ts", 167],
  ["tests/evaluation/evaluatorReview3Ledger.test.ts", 97],
  ["tests/evolve/evolveLanding.test.ts", 171],
  ["tests/evolve/evolveLoop.test.ts", 420],
  ["tests/evolve/evolveMetaRun.test.ts", 115],
  ["tests/executionApiParity.test.ts", 264],
  ["tests/federationPublisherHistoryQualification.test.ts", 106],
  ["tests/improvementLoop.test.ts", 220],
  ["tests/keys/asyncAssuranceCertificate.test.ts", 163],
  ["tests/keys/asyncBackupCreate.test.ts", 122],
  ["tests/keys/asyncVerifyRepair.test.ts", 115],
  ["tests/keys/atomicRotation.test.ts", 310],
  ["tests/lighthouse/financeOpsTools.test.ts", 159],
  ["tests/lighthouse/financePaymentContext.test.ts", 122],
  ["tests/liveDriftEvidenceFieldsParity.test.ts", 192],
  ["tests/nativeMcpClient.test.ts", 184],
  ["tests/nativeOrderedAcpImageInput.test.ts", 103],
  ["tests/nativeOrderedImageSdk.test.ts", 111],
  ["tests/nativeRecordedReplay.test.ts", 127],
  ["tests/nativeSignedAudioPublic.test.ts", 144],
  ["tests/nativeUsdReservation.test.ts", 99],
  ["tests/nativeValidationRepair.test.ts", 129],
  ["tests/objectiveStore.test.ts", 102],
  ["tests/p055/noSignWriters.test.ts", 91],
  ["tests/portableVerifierCliQualification.test.ts", 191],
  ["tests/postgresSessionEventStore.test.ts", 160],
  ["tests/publicDocsArtifact.test.ts", 108],
  ["tests/regulatedExamples.test.ts", 115],
  ["tests/ruleCoverage.test.ts", 114],
  ["tests/runPrincipalLease.test.ts", 647],
  ["tests/sessionAttachmentSpill.test.ts", 97],
  ["tests/sessionOrphanRepair.test.ts", 233],
  ["tests/sessionRewindReview.test.ts", 131],
  ["tests/sessionStoreConformance.test.ts", 200],
  ["tests/studioNativeTaskService.test.ts", 138],
  ["tests/toolhubPipelineTools.test.ts", 123],
  ["tests/trust/embeddedKeyForgery.test.ts", 215],
  ["tests/turnVerification.test.ts", 101],
  ["tests/watchReceiptValidationParity.test.ts", 166],
  ["tests/wp10LessonTransfer.test.ts", 121],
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
