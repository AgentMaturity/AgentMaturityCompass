import type { QuestionScoreDeepEvalQuestionLensRef, QuestionScoreEvalAiLibraryQuestionLensRef } from "../types.js";

export function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

export function isGitSha(value: string): boolean {
  return /^[a-f0-9]{40}$/i.test(value);
}

export function hashPresent(value: string | null): boolean {
  return value !== null && isSha256(value);
}

export function meetsMinimum(value: number | null, minimum: number | null): boolean {
  return value !== null && minimum !== null && value >= minimum;
}

export function meetsQuestionCoverage(ref: Pick<QuestionScoreDeepEvalQuestionLensRef,
  "questionCount" | "minQuestionCount" | "evidenceCoverage0to1" | "minEvidenceCoverage0to1" |
  "rejectedEvidenceReasonCoverage0to1" | "minRejectedEvidenceReasonCoverage0to1" |
  "repairHintCoverage0to1" | "minRepairHintCoverage0to1">): boolean {
  return meetsMinimum(ref.questionCount, ref.minQuestionCount) &&
    meetsMinimum(ref.evidenceCoverage0to1, ref.minEvidenceCoverage0to1) &&
    meetsMinimum(ref.rejectedEvidenceReasonCoverage0to1, ref.minRejectedEvidenceReasonCoverage0to1) &&
    meetsMinimum(ref.repairHintCoverage0to1, ref.minRepairHintCoverage0to1);
}

export function hasQuestionIdentity(ref: Pick<QuestionScoreDeepEvalQuestionLensRef,
  "lensId" | "sourceRef" | "productUrl" | "questionIdRef" | "rowHash">): boolean {
  return !(
    ref.lensId.length === 0 ||
    ref.lensId.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.productUrl.length === 0 ||
    ref.questionIdRef.length === 0 ||
    ref.questionIdRef === "unknown-question-id" ||
    !isSha256(ref.rowHash)
  );
}

export function hasRepositoryIdentity(id: string, ref: Pick<QuestionScoreEvalAiLibraryQuestionLensRef,
  "sourceRef" | "repositoryRef" | "defaultBranch" | "rowHash">): boolean {
  return !(
    id.length === 0 ||
    id.startsWith("unknown-") ||
    ref.sourceRef.length === 0 ||
    ref.sourceRef === "unknown-source" ||
    ref.repositoryRef.length === 0 ||
    ref.repositoryRef === "unknown-repository" ||
    ref.defaultBranch.length === 0 ||
    ref.defaultBranch === "unknown-branch" ||
    !isSha256(ref.rowHash)
  );
}

export function hasLicensedRevision(ref: Pick<QuestionScoreEvalAiLibraryQuestionLensRef,
  "licenseRef" | "licenseSpdxId" | "sourceCommitSha" | "sourceTreeSha">): boolean {
  return ref.licenseRef !== null && ref.licenseSpdxId !== null && ref.sourceCommitSha !== null && ref.sourceTreeSha !== null;
}
