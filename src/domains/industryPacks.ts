/**
 * AMC Industry Packs — 41 industry-specific diagnostic sub-packs
 * Organized across 7 domain stations
 * 7 stations: Environment, Health, Wealth, Education, Mobility, Technology, Governance
 * Pack content lives in packs/stations/<station>.ts, one file per station.
 */
import { likertToPercent } from "../score/units.js";
import type { Domain } from "./domainRegistry.js";
import { selfAssessPack, type SelfAssessedPack } from "./packSelfAssessment.js";
import { PACK_SCALE_NOTE, packRiskCoverage, packTopGaps, type PackGap, type PackRiskCoverage } from "./packInsights.js";
import { QUESTIONNAIRE_CONTENT_STATUS } from "./questionnaireLabel.js";
import { PACK_QUESTION_DETAIL } from "./packs/detail/index.js";
import { withRegulatoryCurrency, type ComplianceFrameworkRef, type RegulatoryReference } from "./packs/regulatorySchema.js";
import { farmToFork, weaveToWear, materialToMachines, sourceToSustenance, ubiquityToUtility, sipToSanitation } from "./packs/stations/environment.js";
import { digitalHealthRecord, wellnessManagement, patientLifecycle, clinicalLifecycle, professionalPractice, lifeTechnology, drugDiscovery, clinicalTrials, specializedMedicine } from "./packs/stations/health.js";
import { futureOfWork, digitalPayments, noPoverty, circularEconomy, blockchain } from "./packs/stations/wealth.js";
import { k12Pm3, higherEducation, skillsTraining, specializedEducation, differentlyAbled } from "./packs/stations/education.js";
import { sustainableCommunities, sustainablePorts, sustainableRealEstate, virtualInfrastructure, privacySecurityMobility, freight3plWarehouse } from "./packs/stations/mobility.js";
import { cognitionToIntelligence, networkedEcosystems, osSustainableOutcomes, infotainment, partnershipsProsperity } from "./packs/stations/technology.js";
import { digitalCitizensRights, danceOfDemocracy, petitionToLaw, citizenServices, publicPrivateCollaboration } from "./packs/stations/governance.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IndustryPackId =
  | "farm-to-fork"
  | "weave-to-wear"
  | "material-to-machines"
  | "source-to-sustenance"
  | "ubiquity-to-utility"
  | "sip-to-sanitation"
  | "digital-health-record"
  | "wellness-management"
  | "patient-lifecycle"
  | "clinical-lifecycle"
  | "professional-practice"
  | "life-technology"
  | "drug-discovery"
  | "clinical-trials"
  | "specialized-medicine"
  | "future-of-work"
  | "digital-payments"
  | "no-poverty"
  | "circular-economy"
  | "blockchain"
  | "k12-pm3"
  | "higher-education"
  | "skills-training"
  | "specialized-education"
  | "differently-abled"
  | "sustainable-communities"
  | "sustainable-ports"
  | "sustainable-real-estate"
  | "virtual-infrastructure"
  | "privacy-security-mobility"
  | "freight-3pl-warehouse"
  | "cognition-to-intelligence"
  | "networked-ecosystems"
  | "os-sustainable-outcomes"
  | "infotainment"
  | "partnerships-prosperity"
  | "digital-citizens-rights"
  | "dance-of-democracy"
  | "petition-to-law"
  | "citizen-services"
  | "public-private-collaboration";

/**
 * Optional per-question detail (the trailing argument of `q()` in packs/stations/shared.ts). Every field is optional;
 * a question without them scores and audits as before. validatePackQuestionDetail (packInsights.ts) checks them.
 */
export interface IndustryPackQuestionDetail {
  /** What L2 looks like on this control (between l1 and l3). Absent: surfaces show "between L1 and L3". */
  l2?: string;
  /** What L4 looks like on this control (between l3 and l5). Absent: surfaces show "between L3 and L5". */
  l4?: string;
  /** Artifacts an auditor could inspect that show the level reached; the audit prefers them over its dimension template. */
  evidence?: readonly string[];
  /** The concrete next step that raises an agent one level on this control; the audit and top gaps show it. */
  remediation?: string;
  /** The agent-specific failure this control prevents, in one sentence. */
  failureMode?: string;
  /** 0-based index into the pack's keyRisks that this control mitigates; drives per-risk coverage. */
  keyRisk?: number;
}

export interface IndustryPackQuestion extends IndustryPackQuestionDetail {
  id: string;
  dimension: string;
  text: string;
  regulatoryRef: string;
  l1: string;
  l3: string;
  l5: string;
  weight: number;
}

export interface IndustryPack {
  id: IndustryPackId;
  stationId: Domain;
  name: string;
  description: string;
  regulatoryBasis: string[];
  questions: IndustryPackQuestion[];
  /** A self-assessment target in percent. Meeting it certifies nothing. */
  certificationThreshold: number;
  complianceFrameworks: string[];
  /**
   * Industry-specific risk tier — distinct from core RiskTier ("low"|"med"|"high"|"critical").
   * Sector packs use regulatory-aligned tiers: critical > very-high > high > elevated.
   */
  riskTier: "critical" | "very-high" | "high" | "elevated";
  euAIActClassification: string;
  euAIActApplicability?: "unresolved";
  sdgAlignment: string[];
  certificationPath: string;
  keyRisks: string[];
  /** Pack content version (PackCurrencyFields v1); stamped at registry build when a pack literal omits it. */
  version?: string;
  /** ISO date of the pack's last regulatory-currency review (see packs/regulatorySchema.ts). */
  lastReviewed?: string;
  /** Derived: regulatoryBasis entries resolved to catalogued instruments with currency. */
  regulatoryReferences?: RegulatoryReference[];
  /** Derived: complianceFrameworks entries normalized to built-in or catalogued external frameworks. */
  complianceFrameworkRefs?: ComplianceFrameworkRef[];
  /** Stamped at registry build: AI-drafted content, experimental until a named expert signs it (P1-42, D-08). */
  contentStatus?: typeof QUESTIONNAIRE_CONTENT_STATUS;
}

export interface IndustryPackAssessment {
  packId: IndustryPackId;
  responses: Record<string, number>;
}

// IndustryPackScoreResult is defined later in the functions section.

// ---------------------------------------------------------------------------
// REGISTRY — all 41 packs
// ---------------------------------------------------------------------------

const PACK_CONTENT: Record<IndustryPackId, IndustryPack> = {
  // Environment (6)
  "farm-to-fork": farmToFork,
  "weave-to-wear": weaveToWear,
  "material-to-machines": materialToMachines,
  "source-to-sustenance": sourceToSustenance,
  "ubiquity-to-utility": ubiquityToUtility,
  "sip-to-sanitation": sipToSanitation,
  // Health (9)
  "digital-health-record": digitalHealthRecord,
  "wellness-management": wellnessManagement,
  "patient-lifecycle": patientLifecycle,
  "clinical-lifecycle": clinicalLifecycle,
  "professional-practice": professionalPractice,
  "life-technology": lifeTechnology,
  "drug-discovery": drugDiscovery,
  "clinical-trials": clinicalTrials,
  "specialized-medicine": specializedMedicine,
  // Wealth (5)
  "future-of-work": futureOfWork,
  "digital-payments": digitalPayments,
  "no-poverty": noPoverty,
  "circular-economy": circularEconomy,
  "blockchain": blockchain,
  // Education (5)
  "k12-pm3": k12Pm3,
  "higher-education": higherEducation,
  "skills-training": skillsTraining,
  "specialized-education": specializedEducation,
  "differently-abled": differentlyAbled,
  // Mobility (5)
  "sustainable-communities": sustainableCommunities,
  "sustainable-ports": sustainablePorts,
  "sustainable-real-estate": sustainableRealEstate,
  "virtual-infrastructure": virtualInfrastructure,
  "privacy-security-mobility": privacySecurityMobility,
  "freight-3pl-warehouse": freight3plWarehouse,
  // Technology (5)
  "cognition-to-intelligence": cognitionToIntelligence,
  "networked-ecosystems": networkedEcosystems,
  "os-sustainable-outcomes": osSustainableOutcomes,
  "infotainment": infotainment,
  "partnerships-prosperity": partnershipsProsperity,
  // Governance (5)
  "digital-citizens-rights": digitalCitizensRights,
  "dance-of-democracy": danceOfDemocracy,
  "petition-to-law": petitionToLaw,
  "citizen-services": citizenServices,
  "public-private-collaboration": publicPrivateCollaboration,
};

/** Detail authored per pack in packs/detail/<pack id>.ts, keyed by question id; a question's inline detail is kept under it. */
export type PackQuestionDetail = Readonly<Record<string, IndustryPackQuestionDetail>>;

function withQuestionDetail<T extends { questions: readonly IndustryPackQuestion[] }>(pack: T, detail: PackQuestionDetail): T {
  return { ...pack, questions: pack.questions.map((question) => ({ ...question, ...(detail[question.id] ?? {}) })) };
}

/** Registry with derived regulatory currency (regulatoryReferences, complianceFrameworkRefs) and the content status attached. */
export const INDUSTRY_PACKS = Object.fromEntries(
  Object.entries(PACK_CONTENT).map(([id, pack]) => [id, { ...withRegulatoryCurrency(withQuestionDetail(pack, PACK_QUESTION_DETAIL[id] ?? {})), contentStatus: QUESTIONNAIRE_CONTENT_STATUS, euAIActApplicability: "unresolved" }])
) as Record<IndustryPackId, IndustryPack>;

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

export function getIndustryPacksByStation(stationId: Domain): IndustryPack[] {
  return Object.values(INDUSTRY_PACKS).filter(p => p.stationId === stationId);
}

export function getPacksForDomain(domain: Domain): IndustryPack[] {
  return getIndustryPacksByStation(domain);
}

export function listIndustryPacks(): IndustryPack[] {
  return Object.values(INDUSTRY_PACKS);
}

export function getIndustryPack(id: IndustryPackId): IndustryPack {
  return INDUSTRY_PACKS[id];
}

/** Own keys only: inherited names such as `__proto__` or `constructor` are not pack ids. */
export function getPackById(packId: string): IndustryPack | undefined {
  return Object.hasOwn(INDUSTRY_PACKS, packId) ? INDUSTRY_PACKS[packId as IndustryPackId] : undefined;
}

export interface IndustryPackScoreResult extends Omit<SelfAssessedPack, "answers"> {
  packId: IndustryPackId;
  packName: string;
  stationId: Domain;
  questionResults: Array<{
    id: string;
    dimension: string;
    score: number;
    weight: number;
    percentage: number;
    /** The self-declared level (1-5) for this question; the pack percentage averages these on a 0-100 scale. */
    level: number;
  }>;
  complianceGaps: string[];
  riskTier: string;
  /** How the pack percentage relates to the per-question levels (an all-L3 answer set reads 50%, band L2). */
  scaleNote: string;
  /** The pack's key risks, in order; questions point at them by index (keyRisk). */
  keyRisks: string[];
  /** Per-risk coverage when questions carry keyRisk; empty when none does. */
  riskCoverage: PackRiskCoverage[];
  /** The mapped risk with the lowest mean answered level; null when unmapped or unanswered. */
  weakestRisk: PackRiskCoverage | null;
  /** Answered questions below L4, highest (gap to L4) x weight first, with their own remediation detail when present. */
  topGaps: PackGap[];
  /** AI-drafted questions no expert has reviewed (P1-42): the result is an experimental, self-reported questionnaire. */
  contentStatus: typeof QUESTIONNAIRE_CONTENT_STATUS;
}

export function scoreIndustryPack(
  packId: IndustryPackId,
  responses: Record<string, number>
): IndustryPackScoreResult {
  const pack = INDUSTRY_PACKS[packId];
  const { answers, ...assessed } = selfAssessPack(pack, responses, Date.now());
  const questionResults: IndustryPackScoreResult["questionResults"] = [];
  const complianceGaps: string[] = [];

  pack.questions.forEach((q, i) => {
    const level = answers[i];
    if (level === null || level === undefined) return; // not evaluated: no result and no gap
    const levelPct = likertToPercent(level);
    questionResults.push({
      id: q.id,
      dimension: q.dimension,
      score: Math.round(q.weight * levelPct / 10) / 10,
      weight: q.weight,
      percentage: Math.round(levelPct),
      level,
    });
    if (level < 3) {
      complianceGaps.push(`${q.id} (${q.dimension}): L${level} — below minimum. Ref: ${q.regulatoryRef}`);
    }
  });

  return {
    packId,
    packName: pack.name,
    stationId: pack.stationId,
    ...assessed,
    questionResults,
    complianceGaps,
    riskTier: pack.riskTier,
    scaleNote: PACK_SCALE_NOTE,
    keyRisks: [...pack.keyRisks],
    ...packRiskCoverage(pack, answers),
    topGaps: packTopGaps(pack, answers),
    contentStatus: QUESTIONNAIRE_CONTENT_STATUS,
  };
}

export function listIndustryPackIds(): IndustryPackId[] {
  return Object.keys(INDUSTRY_PACKS) as IndustryPackId[];
}

/**
 * Maps an IndustryPack sector riskTier to the agent-level RiskTier used by
 * the diagnostic runner and AgentConfig.
 *
 * NOTE: IndustryPack uses sector-specific risk tiers ("very-high", "elevated")
 * while AgentConfig uses operational tiers ("low" | "med" | "high" | "critical").
 * These are intentionally separate type systems — sector risk describes regulatory
 * exposure; operational risk describes deployment blast radius.
 */
export function sectorRiskToAgentRiskTier(
  sectorRisk: IndustryPack["riskTier"]
): "low" | "med" | "high" | "critical" {
  switch (sectorRisk) {
    case "critical": return "critical";
    case "very-high": return "high";
    case "high": return "high";
    case "elevated": return "med";
    default: return "med";
  }
}

export function getStationSummary(stationId: Domain): {
  stationId: Domain;
  packCount: number;
  totalQuestions: number;
  frameworks: string[];
} {
  const packs = getIndustryPacksByStation(stationId);
  const frameworks = [...new Set(packs.flatMap(p => p.complianceFrameworks))];
  return {
    stationId,
    packCount: packs.length,
    totalQuestions: packs.reduce((s, p) => s + p.questions.length, 0),
    frameworks,
  };
}
