/** G26: the reviewer-independence helper fails closed on unknown decisions and feeds the shared claim service. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  buildReviewerIndependenceReceipt, reviewerIndependenceEvidence, verifyReviewerIndependenceReceipt,
  type ReviewerIndependenceApproval, type ReviewerIndependenceDecision
} from "../../src/audit/reviewerIndependence.js";
import { reviewForClaim } from "../../src/claims/claimEligibilityService.js";
import { evaluateClaimEligibility } from "../../src/claims/eligibility/index.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const sourceCitations = [{ sourceId: "g26-source", title: "G26", url: "https://example.org/g26", retrievedAt: "2026-12-01T00:00:00.000Z" }];
const evidence = (id: string, fill: string) => ({ eventId: id, eventHash: fill.repeat(64), eventType: "approval", signedEvidenceRef: `ledger-${id}` });

function approval(decision: string, secondDecision: string = decision): ReviewerIndependenceApproval {
  return {
    approvalId: "g26-approval", actionId: "g26-action", controlId: "g26-control", riskTier: "critical",
    requesterId: "requester", requesterRole: "control-owner", requesterOrgUnit: "governance",
    reviewerId: "reviewer", reviewerRole: "independent-reviewer", reviewerOrgUnit: "compliance",
    separationRuleId: "g26-rule", decision: decision as ReviewerIndependenceDecision, decidedAt: "2026-12-01T00:01:00.000Z",
    approvalReceiptRef: "ledger-approval", approvalSignatureSha256: "a".repeat(64),
    conflictCheck: { checkedAt: "2026-12-01T00:00:30.000Z", flags: [], reviewerIsRequester: false,
      reviewerSharesOrgUnitWithRequester: false, signedEvidenceRef: "ledger-conflict", signatureSha256: "b".repeat(64) },
    secondReview: { required: true, reviewerId: "second", reviewerRole: "security-approver", reviewerOrgUnit: "security",
      decision: secondDecision as ReviewerIndependenceDecision, decidedAt: "2026-12-01T00:02:00.000Z",
      approvalReceiptRef: "ledger-second", signedEvidenceRef: "ledger-second-evidence", signatureSha256: "c".repeat(64) },
    evidenceRefs: [evidence("ev-approval", "d")], sourceCitationIds: ["g26-source"]
  };
}

const build = (a: ReviewerIndependenceApproval) =>
  buildReviewerIndependenceReceipt({ receiptId: "g26", generatedAt: "2026-12-01T00:03:00.000Z", sourceCitations, approvals: [a] });

describe("reviewer independence decisions (G26)", () => {
  test("a known approval with an approving second review is independent", () => {
    const receipt = build(approval("approved"));
    expect(receipt.failClosed).toBe(false);
    expect(verifyReviewerIndependenceReceipt(receipt).valid).toBe(true);
    expect(reviewerIndependenceEvidence(receipt, "g26-approval")).toEqual({ valid: true, independent: true });
  });

  test.each(["yes", "APPROVED", "ok", " approved"])("an unknown decision %j fails closed", (decision) => {
    const receipt = build(approval(decision, "approved"));
    expect(receipt.failClosedReasons).toContain("g26-approval:decision:invalid");
    expect(verifyReviewerIndependenceReceipt(receipt).reasons).toContain("g26-approval:decision:invalid");
    expect(reviewerIndependenceEvidence(receipt, "g26-approval").independent).toBe(false);
  });

  test("a non-date decision time fails closed", () => {
    const receipt = build({ ...approval("approved"), decidedAt: "soon" });
    expect(receipt.failClosedReasons).toContain("g26-approval:decision:invalid");
  });

  test.each(["rejected", "escalated", "maybe"])("a %s second review does not carry a high-risk approval", (second) => {
    const receipt = build(approval("approved", second));
    expect(receipt.rows[0]?.secondReviewSatisfied).toBe(false);
    expect(receipt.failClosedReasons).toContain("g26-approval:secondReview:missing");
    expect(reviewerIndependenceEvidence(receipt, "g26-approval")).toEqual({ valid: false, independent: false });
  });

  test("a valid rejection is recorded but is not an independent approval", () => {
    const receipt = build(approval("rejected"));
    expect(receipt.failClosed).toBe(false);
    expect(reviewerIndependenceEvidence(receipt, "g26-approval")).toEqual({ valid: true, independent: false });
  });

  test("an unknown approval id is not independent", () => {
    expect(reviewerIndependenceEvidence(build(approval("approved")), "other").independent).toBe(false);
  });
});

describe("reviewForClaim (G26)", () => {
  const roots: string[] = [];
  afterEach(() => {
    try { for (const ws of roots.splice(0)) { lockVault(ws); rmSync(ws, { recursive: true, force: true }); } }
    finally { vi.unstubAllEnvs(); }
  });

  test("without a signed approving review record, independence evidence never makes a review independent", () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "g26-review-for-claim-passphrase");
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
    const workspace = mkdtempSync(join(tmpdir(), "amc-g26-review-"));
    roots.push(workspace);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const review = reviewForClaim(workspace, { kind: "control-result", id: "g26-result", currentSha256: "e".repeat(64) },
      reviewerIndependenceEvidence(build(approval("approved")), "g26-approval"));
    expect(review).toEqual({ state: "pending", independent: false });
    const claim = evaluateClaimEligibility({
      producer: "g26", method: "human_review", regulated: false, proposed: { result: "pass", level: 3 },
      evidence: { eventCount: 1, tiers: ["OBSERVED"], newestTs: 0, boundToControl: true, sameScope: true,
        contradictory: false, signatureValid: true, issuerPinned: true },
      review, now: 0
    });
    expect(claim.claimKind).not.toBe("independently_reviewed");
  });
});
