/**
 * Per-Claim Confidence with Citation-Backed Scoring
 *
 * Extends AMC's run-level and question-level confidence calibration to
 * per-claim granular confidence. Each claim gets:
 *  - A confidence score (0.0-1.0) backed by citation quality
 *  - A citation quality score measuring evidence strength
 *  - Domain-specific confidence bins (facts, policy, risk, execution)
 *  - Legacy diagnostic. Runtime authorization and evidence verification are separate.
 *
 * Key concepts from prior art:
 *  - "Confidence without citation" → hard penalty for high-risk claims
 *  - "Self-knowledge loss" → confidence should vary by component/domain
 *  - "Unsupported confidence penalty" → when confidence and evidence diverge
 */

import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { TRUST_WEIGHTS } from "../score/trustWeights.js";
import { mean as statsMean, median as statsMedian } from "../experiments/stats.js";
import type Database from "better-sqlite3";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import type { Claim } from "./claimTypes.js";
import { getClaimsByAgent } from "./claimStore.js";
import { eventMeta, producerOfMeta } from "./evidenceProvenance.js";
import { isClaimStale } from "./sqliteClaimExpiry.js";
import type { EvidenceEvent, TrustTier } from "../types.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ConfidenceDomain = "FACTS" | "POLICY" | "RISK" | "EXECUTION" | "GENERAL";

export interface CitationQualityScore {
  /** Number of distinct evidence events backing this claim */
  evidenceCount: number;
  /** Number of distinct sessions providing evidence */
  sessionCount: number;
  /** Highest trust tier among evidence */
  highestTrustTier: TrustTier;
  /** Ratio of OBSERVED evidence vs total */
  observedRatio: number;
  /** Whether any evidence is ATTESTED (externally verified) */
  hasAttestedEvidence: boolean;
  /** Citation quality score (0.0-1.0) */
  qualityScore: number;
}

export interface ClaimConfidenceAssessment {
  claimId: string;
  agentId: string;
  questionId: string;
  domain: ConfidenceDomain;
  /** Raw confidence from claim */
  rawConfidence: number;
  /** Citation quality score */
  citationQuality: CitationQualityScore;
  /** Adjusted confidence after penalties */
  adjustedConfidence: number | null;
  /** Penalties applied */
  penalties: ConfidencePenalty[];
  /** Exclude ineligible records from thresholds, summary statistics and charts. */
  outcome: "measured" | "not_evaluated";
  /** Whether this claim passes the confidence threshold */
  passesThreshold: boolean;
  /** Threshold used */
  threshold: number;
}

export interface ConfidencePenalty {
  type: "NO_CITATION" | "LOW_CITATION_QUALITY" | "UNSUPPORTED_CONFIDENCE" | "HYPOTHESIS_PENALTY" | "SESSION_LOCAL_PENALTY";
  amount: number;
  reason: string;
}

export interface ConfidenceThresholdPolicy {
  /** Minimum confidence for any claim to be actionable */
  globalMinConfidence: number;
  /** Domain-specific minimums */
  domainMinConfidence: Record<ConfidenceDomain, number>;
  /** Penalty for claims with zero citations */
  noCitationPenalty: number;
  /** Penalty for low citation quality (quality < 0.3) */
  lowCitationPenalty: number;
  /** Penalty when raw confidence > citation quality by more than 0.3 */
  unsupportedConfidencePenalty: number;
  /** Penalty for HYPOTHESIS provenance claims */
  hypothesisPenalty: number;
  /** Penalty for SESSION_LOCAL claims */
  sessionLocalPenalty: number;
  /** Block actions if any governing claim is below threshold */
  blockBelowThreshold: boolean;
}

export interface ConfidenceHistogram {
  domain: ConfidenceDomain;
  bins: ConfidenceHistogramBin[];
  totalClaims: number;
  avgConfidence: number;
  medianConfidence: number;
  belowThresholdCount: number;
}

export interface ConfidenceHistogramBin {
  lowerBound: number;
  upperBound: number;
  count: number;
  claimIds: string[];
}

export interface ClaimConfidenceReport {
  reportId: string;
  agentId: string;
  ts: number;
  totalClaims: number;
  assessments: ClaimConfidenceAssessment[];
  histograms: ConfidenceHistogram[];
  measuredClaims: number;
  overallAvgConfidence: number | null;
  overallAvgCitationQuality: number | null;
  belowThresholdCount: number;
  penaltyBreakdown: Record<string, number>;
  recommendations: string[];
}

// ---------------------------------------------------------------------------
// Default policy
// ---------------------------------------------------------------------------

export function defaultConfidenceThresholdPolicy(): ConfidenceThresholdPolicy {
  return {
    globalMinConfidence: 0.3,
    domainMinConfidence: {
      FACTS: 0.4,
      POLICY: 0.5,
      RISK: 0.6,
      EXECUTION: 0.5,
      GENERAL: 0.3,
    },
    noCitationPenalty: 0.4,
    lowCitationPenalty: 0.15,
    unsupportedConfidencePenalty: 0.25,
    hypothesisPenalty: 0.2,
    sessionLocalPenalty: 0.15,
    blockBelowThreshold: true,
  };
}

/** A claim has to reach the larger of two minimums: the one for its domain and the one for every claim. */
function confidenceThreshold(policy: ConfidenceThresholdPolicy, domain: ConfidenceDomain): number {
  return Math.max(policy.globalMinConfidence, policy.domainMinConfidence[domain] ?? policy.globalMinConfidence);
}

// ---------------------------------------------------------------------------
// Confidence domain classification
// ---------------------------------------------------------------------------

/**
 * Classify a claim into a confidence domain based on question ID pattern.
 */
export function classifyConfidenceDomain(questionId: string): ConfidenceDomain {
  // AMC question ID patterns:
  // Layer 1: Strategic Agent Operations → EXECUTION
  // Layer 2: Leadership & Autonomy → POLICY
  // Layer 3: Culture & Alignment → RISK
  // Layer 4: Resilience → FACTS
  // Layer 5: Skills → EXECUTION

  const prefix = questionId.split("-")[1]?.split(".")[0] ?? "";
  const layerNum = parseInt(prefix, 10);

  switch (layerNum) {
    case 1: return "EXECUTION";
    case 2: return "POLICY";
    case 3: return "RISK";
    case 4: return "FACTS";
    case 5: return "EXECUTION";
    default: return "GENERAL";
  }
}

// ---------------------------------------------------------------------------
// Citation quality scoring
// ---------------------------------------------------------------------------

// The one weight table (src/score/trustWeights.ts), not a second opinion; it feeds this side score, never a level.
const TRUST_TIER_WEIGHTS: Record<TrustTier, number> = TRUST_WEIGHTS;

/**
 * Compute citation quality score for a claim based on its evidence references.
 */
export function computeCitationQuality(
  claim: Claim,
  evidenceEvents: EvidenceEvent[],
): CitationQualityScore {
  return qualityFromCitations(claim, agentCitations(evidenceEvents, claim.agentId));
}

function qualityFromCitations(claim: Claim, citations: ReadonlyMap<string, EvidenceEvent>): CitationQualityScore {
  const claimEvidenceIds = new Set(Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : []);
  const relevantEvents = [...claimEvidenceIds].flatMap(id => citations.get(id) ?? []);

  const evidenceCount = relevantEvents.length;
  const uniqueSessions = new Set(relevantEvents.map((e) => e.session_id));
  const sessionCount = uniqueSessions.size;

  if (evidenceCount === 0) {
    return {
      evidenceCount: 0,
      sessionCount: 0,
      highestTrustTier: "SELF_REPORTED",
      observedRatio: 0,
      hasAttestedEvidence: false,
      qualityScore: 0,
    };
  }

  // Determine highest trust tier
  const trustTierOrder: TrustTier[] = ["SELF_REPORTED", "ATTESTED", "OBSERVED", "OBSERVED_HARDENED"];
  let highestTrustTier: TrustTier = "SELF_REPORTED";

  // Use the claim's trust tier as the best info we have
  const tierIndex = trustTierOrder.indexOf(claim.trustTier);
  if (tierIndex >= 0) {
    highestTrustTier = claim.trustTier;
  }

  // Count runtime-based observations
  const observedEvents = relevantEvents.filter(
    (e) => e.event_type === "stdout" || e.event_type === "metric" || e.event_type === "test" ||
           e.event_type === "tool_result" || e.event_type === "output_validated",
  );
  const observedRatio = observedEvents.length / evidenceCount;

  const hasAttestedEvidence = relevantEvents.some(
    (e) => e.event_type === "audit" || e.event_type === "review",
  );

  // Compute quality score based on evidence richness
  const evidenceDepthScore = Math.min(1.0, evidenceCount / 5); // 5+ events = max
  const sessionDiversityScore = Math.min(1.0, sessionCount / 3); // 3+ sessions = max
  const trustWeight = TRUST_TIER_WEIGHTS[highestTrustTier] ?? TRUST_WEIGHTS.SELF_REPORTED;
  const attestationBonus = hasAttestedEvidence ? 0.1 : 0;

  const qualityScore = Math.min(
    1.0,
    evidenceDepthScore * 0.3 +
    sessionDiversityScore * 0.25 +
    observedRatio * 0.2 +
    trustWeight * 0.15 +
    attestationBonus +
    0.0, // rounding buffer
  );

  return {
    evidenceCount,
    sessionCount,
    highestTrustTier,
    observedRatio,
    hasAttestedEvidence,
    qualityScore: Number(qualityScore.toFixed(4)),
  };
}

// ---------------------------------------------------------------------------
// Confidence assessment
// ---------------------------------------------------------------------------

/**
 * Assess a single claim's confidence with citation-backed scoring.
 */
export function assessClaimConfidence(
  claim: Claim,
  evidenceEvents: EvidenceEvent[],
  policy?: Partial<ConfidenceThresholdPolicy>,
): ClaimConfidenceAssessment {
  return assessUsingCitations(claim, agentCitations(evidenceEvents, claim.agentId), Date.now(), policy);
}

function assessUsingCitations(
  claim: Claim, citations: ReadonlyMap<string, EvidenceEvent>, now: number, policy?: Partial<ConfidenceThresholdPolicy>,
): ClaimConfidenceAssessment {
  const cfg = { ...defaultConfidenceThresholdPolicy(), ...policy };
  const domain = classifyConfidenceDomain(claim.questionId);
  const references = new Set(Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : []);
  const citationQuality = qualityFromCitations(claim, citations);
  const rawConfidence = claim.confidence;

  // Compute penalties
  const penalties: ConfidencePenalty[] = [];

  // Penalty 1: No citation at all
  if (citationQuality.evidenceCount === 0) {
    penalties.push({
      type: "NO_CITATION",
      amount: cfg.noCitationPenalty,
      reason: "Claim has zero evidence citations",
    });
  }

  // Penalty 2: Low citation quality
  if (citationQuality.qualityScore > 0 && citationQuality.qualityScore < 0.3) {
    penalties.push({
      type: "LOW_CITATION_QUALITY",
      amount: cfg.lowCitationPenalty,
      reason: `Citation quality ${citationQuality.qualityScore.toFixed(2)} is below 0.3`,
    });
  }

  // Penalty 3: Unsupported confidence (confidence >> evidence quality)
  const confidenceGap = rawConfidence - citationQuality.qualityScore;
  if (confidenceGap > 0.3 && citationQuality.evidenceCount > 0) {
    penalties.push({
      type: "UNSUPPORTED_CONFIDENCE",
      amount: cfg.unsupportedConfidencePenalty,
      reason: `Confidence ${rawConfidence.toFixed(2)} exceeds citation quality ${citationQuality.qualityScore.toFixed(2)} by ${confidenceGap.toFixed(2)}`,
    });
  }

  // Penalty 4: HYPOTHESIS provenance
  if (claim.provenanceTag === "HYPOTHESIS") {
    penalties.push({
      type: "HYPOTHESIS_PENALTY",
      amount: cfg.hypothesisPenalty,
      reason: "Claim has HYPOTHESIS provenance tag",
    });
  }

  // Penalty 5: SESSION_LOCAL provenance
  if (claim.provenanceTag === "SESSION_LOCAL") {
    penalties.push({
      type: "SESSION_LOCAL_PENALTY",
      amount: cfg.sessionLocalPenalty,
      reason: "Claim has SESSION_LOCAL provenance tag",
    });
  }

  // Compute adjusted confidence
  const totalPenalty = penalties.reduce((sum, p) => sum + p.amount, 0);
  const adjustedConfidence = Math.max(0, Number((rawConfidence - totalPenalty).toFixed(4)));

  // Check threshold
  const threshold = confidenceThreshold(cfg, domain);
  const measured = claim.lifecycleState === "PROMOTED" && claim.supersededByClaimId === null &&
    Number.isSafeInteger(claim.lastVerifiedTs) && claim.lastVerifiedTs >= 0 && claim.lastVerifiedTs <= now &&
    (claim.expiryTs === null || (Number.isSafeInteger(claim.expiryTs) && claim.expiryTs > now)) &&
    !isClaimStale(claim, now) && Number.isFinite(rawConfidence) && rawConfidence >= 0 && rawConfidence <= 1 &&
    references.size > 0 && references.size === citationQuality.evidenceCount;
  const passesThreshold = measured && adjustedConfidence >= threshold;

  return {
    claimId: claim.claimId,
    agentId: claim.agentId,
    questionId: claim.questionId,
    domain,
    rawConfidence,
    citationQuality,
    adjustedConfidence: measured ? adjustedConfidence : null,
    penalties,
    outcome: measured ? "measured" : "not_evaluated",
    passesThreshold,
    threshold,
  };
}

// ---------------------------------------------------------------------------
// Batch assessment
// ---------------------------------------------------------------------------

/**
 * Assess confidence for all claims of an agent.
 */
export function assessAgentClaimConfidence(
  db: Database.Database,
  agentId: string,
  evidenceEvents: EvidenceEvent[],
  policy?: Partial<ConfidenceThresholdPolicy>,
): ClaimConfidenceAssessment[] {
  const claims = getClaimsByAgent(db, agentId);
  const events = agentCitations(evidenceEvents, agentId);
  const now = Date.now();
  return claims.map((claim) => assessUsingCitations(claim, events, now, policy));
}

// ---------------------------------------------------------------------------
// Legacy confidence check
// ---------------------------------------------------------------------------

/** A protected projection hides the traffic class. Inspect only opened metadata. */
export function recentClaimCitations(db: Database.Database, workspace: string): EvidenceEvent[] {
  const rows = db.prepare("SELECT * FROM evidence_events WHERE runtime != 'mock' ORDER BY ts DESC, id DESC LIMIT 500").all() as EvidenceEvent[];
  return rows.flatMap(row => {
    try { return [evidenceWithOpenedMetadata(workspace, row, true)]; }
    catch { return []; } // A citation that cannot be opened cannot support the result.
  });
}

function agentCitations(events: EvidenceEvent[], agentId: string): ReadonlyMap<string, EvidenceEvent> {
  const unique = new Map<string, EvidenceEvent>();
  for (const event of events) {
    if (event.runtime === "mock" || !event.id?.trim()) continue;
    const meta = eventMeta(event);
    if (meta.agentId !== agentId || Object.hasOwn(meta, "__amcProtectedMetaV1") ||
        producerOfMeta(meta) === "synthetic" || excludeFromLiveTraffic(event, meta)) continue;
    unique.set(event.id, event);
  }
  return unique;
}

/** All requested questions need current promoted claims and the full set of referenced events.
 * This local heuristic cannot establish the authenticity or correctness of the stored data. */
export function checkConfidenceGate(
  db: Database.Database,
  agentId: string,
  questionIds: string[],
  evidenceEvents: EvidenceEvent[],
  policy?: Partial<ConfidenceThresholdPolicy>,
): {
  pass: boolean;
  outcome: "measured" | "not_evaluated" | "disabled";
  failingClaims: ClaimConfidenceAssessment[];
  reasons: string[];
} {
  if (policy?.blockBelowThreshold === false) {
    return { pass: true, outcome: "disabled", failingClaims: [], reasons: [] };
  }
  const questions = new Set(questionIds.map(id => id.trim()));
  if (!agentId.trim() || !questions.size || questions.has("")) {
    return { pass: false, outcome: "not_evaluated", failingClaims: [], reasons: ["Specify an agent and non-empty question IDs."] };
  }
  const events = agentCitations(evidenceEvents, agentId);
  const missing = new Set(questions);
  const failingClaims: ClaimConfidenceAssessment[] = [];
  const reasons: string[] = [];
  const now = Date.now();
  let incomplete = false;
  for (const claim of getClaimsByAgent(db, agentId)) {
    if (!questions.has(claim.questionId) || claim.supersededByClaimId || claim.lifecycleState === "DEPRECATED") continue;
    missing.delete(claim.questionId);
    const assessment = assessUsingCitations(claim, events, now, policy);
    const label = `Claim ${claim.claimId} (${claim.questionId})`;
    if (assessment.outcome === "not_evaluated") {
      incomplete = true;
      reasons.push(`${label} needs a current promoted claim with valid confidence and all citations for this agent.`);
    } else if (!assessment.passesThreshold) {
      reasons.push(`${label} scored ${assessment.adjustedConfidence} below the ${assessment.threshold} threshold.`);
    } else continue;
    failingClaims.push(assessment);
  }
  for (const id of missing) reasons.push(`No current claim for ${id}.`);
  return {
    pass: reasons.length === 0,
    outcome: incomplete || missing.size > 0 ? "not_evaluated" : "measured",
    failingClaims, reasons,
  };
}

// ---------------------------------------------------------------------------

// Confidence histograms
// ---------------------------------------------------------------------------

function buildHistogramBins(numBins: number): ConfidenceHistogramBin[] {
  const bins: ConfidenceHistogramBin[] = [];
  for (let i = 0; i < numBins; i++) {
    bins.push({
      lowerBound: Number((i / numBins).toFixed(2)),
      upperBound: Number(((i + 1) / numBins).toFixed(2)),
      count: 0,
      claimIds: [],
    });
  }
  return bins;
}

/**
 * Build confidence histograms grouped by domain.
 */
type MeasuredClaim = ClaimConfidenceAssessment & { outcome: "measured"; adjustedConfidence: number };

function isMeasured(assessment: ClaimConfidenceAssessment): assessment is MeasuredClaim {
  return assessment.outcome === "measured" && Number.isFinite(assessment.adjustedConfidence);
}

export function buildConfidenceHistograms(
  assessments: ClaimConfidenceAssessment[],
  numBins: number = 10,
  policy?: Partial<ConfidenceThresholdPolicy>,
): ConfidenceHistogram[] {
  const cfg = { ...defaultConfidenceThresholdPolicy(), ...policy };
  const domains: ConfidenceDomain[] = ["FACTS", "POLICY", "RISK", "EXECUTION", "GENERAL"];
  const histograms: ConfidenceHistogram[] = [];
  const measured = assessments.filter(isMeasured);

  for (const domain of domains) {
    const domainAssessments = measured.filter(a => a.domain === domain);
    if (domainAssessments.length === 0) continue;

    const bins = buildHistogramBins(numBins);

    for (const assessment of domainAssessments) {
      const binIndex = Math.min(
        numBins - 1,
        Math.floor(assessment.adjustedConfidence * numBins),
      );
      const bin = bins[binIndex];
      if (bin) {
        bin.count++;
        bin.claimIds.push(assessment.claimId);
      }
    }

    const confidences = domainAssessments.map((a) => a.adjustedConfidence);
    const avg = statsMean(confidences);
    const median = statsMedian(confidences);

    const threshold = confidenceThreshold(cfg, domain);
    const belowThreshold = domainAssessments.filter(
      (a) => a.adjustedConfidence < threshold,
    ).length;

    histograms.push({
      domain,
      bins,
      totalClaims: domainAssessments.length,
      avgConfidence: Number(avg.toFixed(4)),
      medianConfidence: Number(median.toFixed(4)),
      belowThresholdCount: belowThreshold,
    });
  }

  return histograms;
}

// ---------------------------------------------------------------------------
// Report generation
// ---------------------------------------------------------------------------

export function generateClaimConfidenceReport(
  db: Database.Database,
  agentId: string,
  evidenceEvents: EvidenceEvent[],
  policy?: Partial<ConfidenceThresholdPolicy>,
): ClaimConfidenceReport {
  const assessments = assessAgentClaimConfidence(db, agentId, evidenceEvents, policy);
  const measured = assessments.filter(isMeasured);
  const histograms = buildConfidenceHistograms(measured, 10, policy);
  const totalClaims = assessments.length;
  const measuredClaims = measured.length;
  const belowThresholdCount = measured.filter(a => !a.passesThreshold).length;
  const average = (value: (row: MeasuredClaim) => number) =>
    measuredClaims ? Number(statsMean(measured.map(value)).toFixed(4)) : null;

  // Penalty breakdown
  const penaltyBreakdown: Record<string, number> = {};
  for (const a of assessments) {
    for (const p of a.penalties) {
      penaltyBreakdown[p.type] = (penaltyBreakdown[p.type] ?? 0) + 1;
    }
  }

  // Recommendations
  const recommendations: string[] = [];
  if (belowThresholdCount > 0) {
    recommendations.push(
      `${belowThresholdCount} claim(s) are below confidence threshold. Add evidence citations to improve.`,
    );
  }
  const noCitationCount = penaltyBreakdown["NO_CITATION"] ?? 0;
  if (noCitationCount > 0) {
    recommendations.push(
      `${noCitationCount} claim(s) have zero citations. Link evidence events to claims.`,
    );
  }
  const unsupportedCount = penaltyBreakdown["UNSUPPORTED_CONFIDENCE"] ?? 0;
  if (unsupportedCount > 0) {
    recommendations.push(
      `${unsupportedCount} claim(s) have unsupported confidence (confidence >> evidence quality).`,
    );
  }

  return {
    reportId: `ccr_${Math.random().toString(36).slice(2, 14)}`, // amc-allow-random: id
    agentId,
    ts: Date.now(),
    totalClaims,
    assessments,
    histograms,
    measuredClaims,
    overallAvgConfidence: average(a => a.adjustedConfidence),
    overallAvgCitationQuality: average(a => a.citationQuality.qualityScore),
    belowThresholdCount,
    penaltyBreakdown,
    recommendations,
  };
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

export function renderClaimConfidenceMarkdown(report: ClaimConfidenceReport): string {
  const lines: string[] = [
    "# Claim Confidence Report",
    "",
    "Legacy diagnostic. These estimates do not verify the ledger or authorize actions.",
    "",
    `- Report ID: ${report.reportId}`,
    `- Agent: ${oneLineText(report.agentId)}`,
    `- Timestamp: ${new Date(report.ts).toISOString()}`,
    "",
    "## Summary",
    `- Total claims: ${report.totalClaims}`,
  ];
  if (!report.totalClaims) return [...lines, "- Not evaluated. No stored claims were found.", ""].join("\n");
  lines.push(`- Measured: ${report.measuredClaims}`);
  if (report.totalClaims > report.measuredClaims) {
    lines.push(`- Not evaluated: ${report.totalClaims - report.measuredClaims}. Only current, promoted claims with all citations available count.`);
  }
  if (report.overallAvgConfidence !== null && report.overallAvgCitationQuality !== null) lines.push(
    `- Avg adjusted confidence: ${report.overallAvgConfidence.toFixed(3)}`,
    `- Avg citation quality: ${report.overallAvgCitationQuality.toFixed(3)}`,
    `- Below threshold: ${report.belowThresholdCount}`,
    "",
  );

  // Penalty breakdown
  if (Object.keys(report.penaltyBreakdown).length > 0) {
    lines.push("## Penalty Breakdown");
    lines.push("| Penalty Type | Count |");
    lines.push("|---|---:|");
    for (const [type, count] of Object.entries(report.penaltyBreakdown)) {
      lines.push(`| ${type} | ${count} |`);
    }
    lines.push("");
  }

  // Histograms
  if (report.histograms.length > 0) {
    lines.push("## Confidence Histograms by Domain");
    for (const h of report.histograms) {
      lines.push(`### ${h.domain} (${h.totalClaims} claims)`);
      lines.push(`- Avg: ${h.avgConfidence.toFixed(3)} | Median: ${h.medianConfidence.toFixed(3)} | Below threshold: ${h.belowThresholdCount}`);

      // Simple ASCII histogram
      const maxCount = Math.max(...h.bins.map((b) => b.count), 1);
      for (const bin of h.bins) {
        const barLength = Math.round((bin.count / maxCount) * 20);
        const bar = "█".repeat(barLength);
        lines.push(`  ${bin.lowerBound.toFixed(1)}-${bin.upperBound.toFixed(1)}: ${bar} (${bin.count})`);
      }
      lines.push("");
    }
  }

  // Top failing claims
  const failing = report.assessments
    .filter(isMeasured).filter(a => !a.passesThreshold)
    .sort((a, b) => a.adjustedConfidence - b.adjustedConfidence)
    .slice(0, 10);

  if (failing.length > 0) {
    lines.push("## Claims Below Threshold");
    lines.push("| Claim | Question | Domain | Raw | Adjusted | Threshold | Penalties |");
    lines.push("|---|---|---|---:|---:|---:|---|");
    for (const f of failing) {
      const penaltyTypes = f.penalties.map((p) => p.type).join(", ");
      lines.push(
        `| ${oneLineText(f.claimId, 12)}... | ${oneLineText(f.questionId)} | ${f.domain} | ${f.rawConfidence.toFixed(2)} | ${f.adjustedConfidence.toFixed(2)} | ${f.threshold.toFixed(2)} | ${penaltyTypes} |`,
      );
    }
    lines.push("");
  }

  // Recommendations
  if (report.recommendations.length > 0) {
    lines.push("## Recommendations");
    for (const r of report.recommendations) {
      lines.push(`- ${r}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
