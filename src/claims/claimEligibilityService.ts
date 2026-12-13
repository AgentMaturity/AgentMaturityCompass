/**
 * G26: the one claim-eligibility service the CLI, MCP, API and Studio call. It reads what a decision needs (a run's
 * seal, a pack's answers, a subject's signed review records) and leaves the decision to `evaluateClaimEligibility`,
 * so the same input gets the same claim on every surface. See docs/CLAIM_KINDS.md#one-service.
 */
import { reviewStatusFor, type ReviewableKind } from "../approvals/reviewRecords.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { scoreIndustryPack, type IndustryPack, type IndustryPackScoreResult } from "../domains/industryPacks.js";
import { packSelfAssessmentEnvelope } from "../domains/packSelfAssessment.js";
import type { DiagnosticReport } from "../types.js";
import { envelopeForStoredRun } from "./eligibility/adapters/results.js";
import type { ClaimEnvelope, ReviewState } from "./eligibility/types.js";

/** A stored or returned diagnostic run: it counts as evidence only when this workspace's auditor key sealed it. */
export function storedRunClaim(workspace: string, report: DiagnosticReport, now = Date.now()): ClaimEnvelope {
  const sealVerified = sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>);
  return envelopeForStoredRun(report, { sealVerified, now });
}

/** Self-reported industry pack answers: the score and the claim it may make, from one call. */
export function industryPackClaim(pack: IndustryPack, responses: Record<string, number>, now = Date.now()):
  { result: IndustryPackScoreResult; claim: ClaimEnvelope } {
  return { result: scoreIndustryPack(pack.id, responses), claim: packSelfAssessmentEnvelope(pack, responses, now) };
}

/** A verified reviewer-independence receipt row for the subject's approval (see audit/reviewerIndependence.ts). */
export interface ReviewIndependenceEvidence { valid: boolean; independent: boolean }

/**
 * The `review` input of a claim, from the signed approval engine's review records for the subject at its current
 * digest. A review is independent only when the records approve it and a valid independence receipt says so.
 */
export function reviewForClaim(workspace: string, subject: { kind: ReviewableKind; id: string; currentSha256: string },
  independence?: ReviewIndependenceEvidence, now = Date.now()): { state: ReviewState; independent: boolean } {
  const state = reviewStatusFor(workspace, subject, now);
  return { state, independent: state === "approved" && independence?.valid === true && independence.independent };
}
