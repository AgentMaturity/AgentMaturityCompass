import { markdownTableText } from "../utils/markdownTableText.js";
import type { ReviewIndependenceEvidence } from "../claims/claimEligibilityService.js";
import {
  isAuditEvidenceSha256 as isSha256,
  uniqueAuditReasons as unique,
  hashAuditEvidence,
  collectAuditSourceIds,
  finalizeAuditEvidenceReceipt,
  beginAuditReceiptVerification,
  finalizeAuditEvidenceExport
} from "./auditEvidenceAccounting.js";

export type ReviewerIndependenceRiskTier = "low" | "medium" | "high" | "critical";
export type ReviewerIndependenceDecision = "approved" | "rejected" | "escalated";

export interface ReviewerIndependenceSourceCitation {
  sourceId: string;
  title: string;
  url: string;
  retrievedAt: string;
}

export interface ReviewerIndependenceEvidenceLink {
  eventId: string;
  eventHash: string;
  eventType: string;
  signedEvidenceRef: string;
}

export interface ReviewerConflictCheck {
  checkedAt: string;
  flags: string[];
  reviewerIsRequester?: boolean;
  reviewerSharesOrgUnitWithRequester?: boolean;
  signedEvidenceRef?: string;
  signatureSha256?: string;
}

export interface ReviewerSecondReview {
  required: boolean;
  reviewerId?: string;
  reviewerRole?: string;
  reviewerOrgUnit?: string;
  decision?: ReviewerIndependenceDecision;
  decidedAt?: string;
  approvalReceiptRef?: string;
  signedEvidenceRef?: string;
  signatureSha256?: string;
}

export interface ReviewerIndependenceApproval {
  approvalId: string;
  actionId: string;
  controlId: string;
  riskTier: ReviewerIndependenceRiskTier;
  requesterId: string;
  requesterRole: string;
  requesterOrgUnit: string;
  reviewerId: string;
  reviewerRole: string;
  reviewerOrgUnit: string;
  separationRuleId: string;
  decision: ReviewerIndependenceDecision;
  decidedAt: string;
  approvalReceiptRef: string;
  approvalSignatureSha256: string;
  conflictCheck?: ReviewerConflictCheck;
  secondReview?: ReviewerSecondReview;
  evidenceRefs: ReviewerIndependenceEvidenceLink[];
  sourceCitationIds?: string[];
}

export interface ReviewerIndependenceRow {
  approvalId: string;
  actionId: string;
  controlId: string;
  riskTier: ReviewerIndependenceRiskTier;
  requesterId: string;
  requesterRole: string;
  requesterOrgUnit: string;
  reviewerId: string;
  reviewerRole: string;
  reviewerOrgUnit: string;
  separationRuleId: string;
  decision: ReviewerIndependenceDecision;
  decidedAt: string;
  approvalReceiptRef: string;
  sourceCitationIds: string[];
  conflictFlags: string[];
  secondReviewerId: string | null;
  secondReviewRequired: boolean;
  roleSeparationPassed: boolean;
  conflictFree: boolean;
  secondReviewSatisfied: boolean;
  evidenceRefs: ReviewerIndependenceEvidenceLink[];
  evidenceChainHash: string;
  rowHash: string;
}

export interface ReviewerIndependenceReceipt {
  receiptId: string;
  generatedAt: string;
  sourceCitations: ReviewerIndependenceSourceCitation[];
  rows: ReviewerIndependenceRow[];
  failClosed: boolean;
  failClosedReasons: string[];
  receiptHash: string;
}

export interface ReviewerIndependenceVerification {
  valid: boolean;
  reasons: string[];
}

const HIGH_RISK_TIERS = new Set<ReviewerIndependenceRiskTier>(["high", "critical"]);

function rowHash(row: Omit<ReviewerIndependenceRow, "rowHash">): string {
  return hashAuditEvidence(row);
}

function receiptHash(receipt: Omit<ReviewerIndependenceReceipt, "receiptHash">): string {
  return hashAuditEvidence(receipt);
}

function validateEvidenceRefs(approvalId: string, evidenceRefs: ReviewerIndependenceEvidenceLink[], reasons: string[]): void {
  if (evidenceRefs.length === 0) {
    reasons.push(`${approvalId}:evidenceChain:missing`);
    return;
  }
  for (const evidence of evidenceRefs) {
    if (!evidence.eventId || !isSha256(evidence.eventHash) || !evidence.eventType || !evidence.signedEvidenceRef) {
      reasons.push(`${approvalId}:evidenceChain:invalid`);
      return;
    }
  }
}

function conflictFree(conflictCheck: ReviewerConflictCheck | undefined): boolean {
  return Boolean(
    conflictCheck
    && conflictCheck.checkedAt
    && conflictCheck.flags.length === 0
    && !conflictCheck.reviewerIsRequester
    && !conflictCheck.reviewerSharesOrgUnitWithRequester
  );
}

function conflictSignaturePresent(conflictCheck: ReviewerConflictCheck | undefined): boolean {
  return Boolean(conflictCheck?.signedEvidenceRef && isSha256(conflictCheck.signatureSha256));
}

const DECISIONS: ReadonlySet<string> = new Set<ReviewerIndependenceDecision>(["approved", "rejected", "escalated"]);

/** G26: only a known decision with a real decision time counts; any other non-empty value used to pass. */
function decisionValid(decision: unknown, decidedAt: unknown): boolean {
  return typeof decision === "string" && DECISIONS.has(decision)
    && typeof decidedAt === "string" && Number.isFinite(Date.parse(decidedAt));
}

function secondReviewSatisfied(approval: ReviewerIndependenceApproval): boolean {
  if (!HIGH_RISK_TIERS.has(approval.riskTier)) {
    return true;
  }
  const second = approval.secondReview;
  return Boolean(
    second?.required
    && second.reviewerId
    && second.reviewerRole
    && decisionValid(second.decision, second.decidedAt)
    // A rejected or escalated second review cannot carry an approval.
    && (approval.decision !== "approved" || second.decision === "approved")
    && second.approvalReceiptRef
    && second.signedEvidenceRef
    && isSha256(second.signatureSha256)
    && second.reviewerId !== approval.reviewerId
    && second.reviewerId !== approval.requesterId
  );
}

function roleSeparationPassed(approval: ReviewerIndependenceApproval): boolean {
  return Boolean(
    approval.separationRuleId
    && approval.reviewerId
    && approval.reviewerRole
    && approval.reviewerOrgUnit
    && approval.reviewerId !== approval.requesterId
    && approval.reviewerRole !== approval.requesterRole
  );
}

export function buildReviewerIndependenceReceipt(input: {
  receiptId: string;
  sourceCitations: ReviewerIndependenceSourceCitation[];
  approvals: ReviewerIndependenceApproval[];
  generatedAt?: string;
}): ReviewerIndependenceReceipt {
  const failClosedReasons: string[] = [];
  const sourceIds = collectAuditSourceIds(input.sourceCitations, failClosedReasons);

  const rows = input.approvals.map((approval): ReviewerIndependenceRow => {
    const citationIds = approval.sourceCitationIds ?? [...sourceIds];
    const roleSeparated = roleSeparationPassed(approval);
    const noConflicts = conflictFree(approval.conflictCheck);
    const secondSatisfied = secondReviewSatisfied(approval);
    const baseRow: Omit<ReviewerIndependenceRow, "rowHash"> = {
      approvalId: approval.approvalId,
      actionId: approval.actionId,
      controlId: approval.controlId,
      riskTier: approval.riskTier,
      requesterId: approval.requesterId,
      requesterRole: approval.requesterRole,
      requesterOrgUnit: approval.requesterOrgUnit,
      reviewerId: approval.reviewerId,
      reviewerRole: approval.reviewerRole,
      reviewerOrgUnit: approval.reviewerOrgUnit,
      separationRuleId: approval.separationRuleId,
      decision: approval.decision,
      decidedAt: approval.decidedAt,
      approvalReceiptRef: approval.approvalReceiptRef,
      sourceCitationIds: citationIds,
      conflictFlags: approval.conflictCheck?.flags ?? [],
      secondReviewerId: approval.secondReview?.reviewerId || null,
      secondReviewRequired: HIGH_RISK_TIERS.has(approval.riskTier),
      roleSeparationPassed: roleSeparated,
      conflictFree: noConflicts,
      secondReviewSatisfied: secondSatisfied,
      evidenceRefs: approval.evidenceRefs,
      evidenceChainHash: hashAuditEvidence(approval.evidenceRefs),
    };

    if (citationIds.length === 0) {
      failClosedReasons.push(`${approval.approvalId}:sourceCitation:missing`);
    }
    if (citationIds.some((sourceId) => !sourceIds.has(sourceId))) {
      failClosedReasons.push(`${approval.approvalId}:sourceCitation:unknown`);
    }
    if (!decisionValid(approval.decision, approval.decidedAt)) {
      failClosedReasons.push(`${approval.approvalId}:decision:invalid`);
    }
    if (!approval.separationRuleId) {
      failClosedReasons.push(`${approval.approvalId}:separationRule:missing`);
    }
    if (!roleSeparated) {
      failClosedReasons.push(`${approval.approvalId}:roleSeparation:failed`);
    }
    if (!approval.conflictCheck) {
      failClosedReasons.push(`${approval.approvalId}:conflictCheck:missing`);
    } else {
      if (!noConflicts) {
        failClosedReasons.push(`${approval.approvalId}:conflictCheck:failed`);
      }
      if (!conflictSignaturePresent(approval.conflictCheck)) {
        failClosedReasons.push(`${approval.approvalId}:conflictCheckSignature:missing`);
      }
    }
    if (HIGH_RISK_TIERS.has(approval.riskTier) && !secondSatisfied) {
      failClosedReasons.push(`${approval.approvalId}:secondReview:missing`);
    }
    if (!approval.approvalReceiptRef || !isSha256(approval.approvalSignatureSha256)) {
      failClosedReasons.push(`${approval.approvalId}:approvalReceipt:missing`);
    }
    validateEvidenceRefs(approval.approvalId, approval.evidenceRefs, failClosedReasons);

    return {
      ...baseRow,
      rowHash: rowHash(baseRow),
    };
  });

  if (rows.length === 0) {
    failClosedReasons.push("approvals:missing");
  }

  return finalizeAuditEvidenceReceipt(input, rows, failClosedReasons);
}

export function verifyReviewerIndependenceReceipt(
  receipt: ReviewerIndependenceReceipt
): ReviewerIndependenceVerification {
  const reasons = beginAuditReceiptVerification(receipt, "approvals:missing");
  for (const row of receipt.rows) {
    const { rowHash: actualRowHash, ...withoutRowHash } = row;
    if (rowHash(withoutRowHash) !== actualRowHash) {
      reasons.push(`${row.approvalId}:rowHash:mismatch`);
    }
    if (!decisionValid(row.decision, row.decidedAt)) {
      reasons.push(`${row.approvalId}:decision:invalid`);
    }
    if (!row.roleSeparationPassed) {
      reasons.push(`${row.approvalId}:roleSeparation:failed`);
    }
    if (!row.conflictFree) {
      reasons.push(`${row.approvalId}:conflictCheck:failed`);
    }
    if (!row.secondReviewSatisfied) {
      reasons.push(`${row.approvalId}:secondReview:missing`);
    }
    if (!row.approvalReceiptRef) {
      reasons.push(`${row.approvalId}:approvalReceipt:missing`);
    }
    validateEvidenceRefs(row.approvalId, row.evidenceRefs, reasons);
  }
  const { receiptHash: actualReceiptHash, ...withoutReceiptHash } = receipt;
  if (receiptHash(withoutReceiptHash) !== actualReceiptHash) {
    reasons.push("receiptHash:mismatch");
  }
  return {
    valid: reasons.length === 0,
    reasons: unique(reasons),
  };
}

/**
 * The independence evidence the claim-eligibility service takes for one approval (reviewForClaim): the receipt must
 * verify, and its row must be an approval with role separation, no conflicts and any required second review.
 */
export function reviewerIndependenceEvidence(receipt: ReviewerIndependenceReceipt, approvalId: string): ReviewIndependenceEvidence {
  const row = receipt.rows.find((candidate) => candidate.approvalId === approvalId);
  return {
    valid: verifyReviewerIndependenceReceipt(receipt).valid && receipt.failClosedReasons.length === 0,
    independent: row !== undefined && row.decision === "approved" && decisionValid(row.decision, row.decidedAt)
      && row.roleSeparationPassed && row.conflictFree && row.secondReviewSatisfied,
  };
}

export function renderReviewerIndependenceAuditExport(receipt: ReviewerIndependenceReceipt): string {
  const lines: string[] = [];
  lines.push("# AMC Reviewer Independence Audit Export");
  lines.push("");
  lines.push(`- Receipt: \`${receipt.receiptId}\``);
  lines.push(`- Generated: \`${receipt.generatedAt}\``);
  lines.push(`- Status: ${receipt.failClosed ? "FAIL-CLOSED" : "VALID"}`);
  lines.push(`- Receipt hash: \`${receipt.receiptHash}\``);
  lines.push("");
  lines.push("## Source Citations");
  for (const citation of receipt.sourceCitations) {
    lines.push(`- ${citation.sourceId}: ${citation.title} (${citation.url})`);
  }
  lines.push("");
  lines.push("## Reviewer Rows");
  lines.push("");
  lines.push("| Approval | Control | Risk | Requester/Owner | Reviewer | Separation Rule | Conflicts | Second Review | Evidence chain |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const row of receipt.rows) {
    const values = [
      row.approvalId,
      row.controlId,
      row.riskTier,
      row.requesterId || "MISSING",
      row.reviewerId || "MISSING",
      row.separationRuleId || "MISSING",
      row.conflictFree ? "none" : row.conflictFlags.join(", ") || "failed",
      row.secondReviewRequired ? row.secondReviewerId || "MISSING" : "not required",
      `Evidence chain ${row.evidenceChainHash}`,
    ];
    lines.push(`| ${values.map(markdownTableText).join(" | ")} |`);
  }
  return finalizeAuditEvidenceExport(lines, receipt);
}
