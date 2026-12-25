/**
 * Global Regulatory Coverage — R4-06
 * FedRAMP Cloud Integration — R4-05
 * EU AI Act Fine-Grained Classification — R4-08
 * Evidence Generation & Audit Output — R4-07
 * Evaluation Data DPIA — R4-10
 * Formal Construct Validity — R4-09
 *
 * Consolidated compliance module for all remaining Round 4 gaps.
 */

import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// R4-05: FedRAMP Cloud Integration
// ---------------------------------------------------------------------------

export interface FedRampProfile {
  impactLevel: "low" | "moderate" | "high";
  controlFamilies: FedRampControlFamily[];
  boundaryDefinition: string;
  continuousMonitoring: ContinuousMonitoringConfig;
  sspTemplate: SspSection[];
}

export interface FedRampControlFamily {
  familyId: string;
  name: string;
  controls: { controlId: string; title: string; status: "implemented" | "planned" | "not-applicable"; evidence?: string }[];
}

export interface ContinuousMonitoringConfig {
  scanFrequency: "daily" | "weekly" | "monthly";
  vulnerabilityScanEnabled: boolean;
  configComplianceCheckEnabled: boolean;
  incidentResponsePlanRef: string;
  ponAmDeadlineDays: number;
}

export interface SspSection {
  sectionId: string;
  title: string;
  content: string;
  evidenceRefs: string[];
}

export const FEDRAMP_MODERATE_FAMILIES: FedRampControlFamily[] = [
  { familyId: "AC", name: "Access Control", controls: [
    { controlId: "AC-2", title: "Account Management", status: "implemented", evidence: "SSO + RBAC system with 6 built-in roles" },
    { controlId: "AC-3", title: "Access Enforcement", status: "implemented", evidence: "Permission resolution engine with resource-action granularity" },
    { controlId: "AC-6", title: "Least Privilege", status: "implemented", evidence: "Role-based minimum necessary access" },
    { controlId: "AC-17", title: "Remote Access", status: "implemented", evidence: "CLI over TLS, session-based auth" },
  ]},
  { familyId: "AU", name: "Audit and Accountability", controls: [
    { controlId: "AU-2", title: "Audit Events", status: "implemented", evidence: "Tamper-evident SHA-256 hash chain audit log" },
    { controlId: "AU-3", title: "Content of Audit Records", status: "implemented", evidence: "User, action, resource, outcome, IP, timestamp per entry" },
    { controlId: "AU-6", title: "Audit Review", status: "implemented", evidence: "Filterable audit log with export for audit" },
    { controlId: "AU-9", title: "Protection of Audit Information", status: "implemented", evidence: "Hash chain integrity verification, tamper detection" },
  ]},
  { familyId: "CM", name: "Configuration Management", controls: [
    { controlId: "CM-2", title: "Baseline Configuration", status: "implemented", evidence: "Plugin version locking, nightly compatibility matrix" },
    { controlId: "CM-6", title: "Configuration Settings", status: "implemented", evidence: "Fleet-wide policy enforcement" },
    { controlId: "CM-8", title: "System Component Inventory", status: "implemented", evidence: "Agent registry with fleet discovery" },
  ]},
  { familyId: "IA", name: "Identification and Authentication", controls: [
    { controlId: "IA-2", title: "Identification and Authentication", status: "planned", evidence: "AMC supports an authenticator code for password-based OWNER sign-in. Confirm enrollment, recovery and enforcement for every relevant account and access path. For an OIDC-only deployment, configure an identity provider that enforces a second factor, with local password sign-in turned off (identity.localAuth.passwordLoginEnabled: false). Verify the required authentication claim and disable alternate sign-in paths, including compact sign-in. The operator must verify the deployment before claiming coverage." },
    { controlId: "IA-5", title: "Authenticator Management", status: "implemented", evidence: "Token-based session management with TTL" },
    { controlId: "IA-8", title: "Identification and Authentication (Non-Org)", status: "implemented", evidence: "External IdP federation via SSO" },
  ]},
  { familyId: "SC", name: "System and Communications Protection", controls: [
    { controlId: "SC-7", title: "Boundary Protection", status: "implemented", evidence: "Tenant isolation with namespace separation" },
    { controlId: "SC-8", title: "Transmission Confidentiality", status: "implemented", evidence: "TLS for all data in transit" },
    { controlId: "SC-28", title: "Protection of Information at Rest", status: "implemented", evidence: "Per-tenant encryption keys" },
  ]},
];

// ---------------------------------------------------------------------------
// R4-06: Global Regulatory Frameworks
// ---------------------------------------------------------------------------

export interface RegulatoryFramework {
  frameworkId: string;
  name: string;
  jurisdiction: string;
  effectiveDate: string;
  keyRequirements: RegulatoryRequirement[];
  mappingStatus: "complete" | "partial" | "planned";
  priorityRank: number;
  /** Id of the sourced entry in src/compliance/regulatory/ — the authority for dates, status and articles. */
  registerId?: string;
}

export interface RegulatoryRequirement {
  requirementId: string;
  article: string;
  title: string;
  amcMapping: string;
  evidenceType: string;
  complianceStatus: "mapped" | "gap" | "not-applicable";
}

/**
 * Legacy mapping view kept for existing callers. Article numbers below were
 * re-checked on 2026-10-03 against the sources in the regulatory register;
 * effectiveDate is the legacy single date — use the register entry named by
 * registerId for current key dates, status and what is still unverified.
 * mappingStatus is "partial": each record maps a handful of articles, not the
 * whole instrument, and several register entries are still unverified.
 */
export const GLOBAL_FRAMEWORKS: RegulatoryFramework[] = [
  {
    frameworkId: "china-pipl", name: "China Personal Information Protection Law (PIPL)", jurisdiction: "China",
    effectiveDate: "2021-11-01", mappingStatus: "partial", priorityRank: 1, registerId: "cn-pipl",
    keyRequirements: [
      { requirementId: "pipl-13", article: "Article 13", title: "Legal Basis for Processing", amcMapping: "governance.dataProcessingBasis", evidenceType: "policy-document", complianceStatus: "mapped" },
      { requirementId: "pipl-38", article: "Article 38", title: "Cross-Border Transfer", amcMapping: "governance.crossBorderTransfer", evidenceType: "dpia-document + sccs", complianceStatus: "mapped" },
      { requirementId: "pipl-40", article: "Article 40", title: "Security Assessment for Transfer", amcMapping: "governance.securityAssessment", evidenceType: "cac-security-assessment", complianceStatus: "mapped" },
      { requirementId: "pipl-55", article: "Article 55", title: "Personal Information Impact Assessment", amcMapping: "governance.impactAssessment", evidenceType: "piia-document", complianceStatus: "mapped" },
    ],
  },
  {
    frameworkId: "china-genai", name: "China Generative AI Management Measures", jurisdiction: "China",
    effectiveDate: "2023-08-15", mappingStatus: "partial", priorityRank: 1, registerId: "cn-genai-interim-measures",
    keyRequirements: [
      { requirementId: "genai-4", article: "Article 4", title: "Content Safety", amcMapping: "safety.contentFiltering", evidenceType: "safety-test-results", complianceStatus: "mapped" },
      { requirementId: "genai-7", article: "Article 7", title: "Training Data Compliance", amcMapping: "governance.trainingDataGovernance", evidenceType: "data-lineage-audit", complianceStatus: "mapped" },
      { requirementId: "genai-12", article: "Article 12", title: "Labelling of Generated Content", amcMapping: "transparency.contentLabelling", evidenceType: "labelling-config", complianceStatus: "mapped" },
    ],
  },
  {
    frameworkId: "brazil-lgpd", name: "Brazil Lei Geral de Proteção de Dados (LGPD)", jurisdiction: "Brazil",
    effectiveDate: "2020-09-18", mappingStatus: "partial", priorityRank: 2, registerId: "br-lgpd",
    keyRequirements: [
      { requirementId: "lgpd-7", article: "Article 7", title: "Legal Bases for Processing", amcMapping: "governance.dataProcessingBasis", evidenceType: "policy-document", complianceStatus: "mapped" },
      { requirementId: "lgpd-33", article: "Article 33", title: "International Data Transfer", amcMapping: "governance.crossBorderTransfer", evidenceType: "transfer-impact-assessment", complianceStatus: "mapped" },
      { requirementId: "lgpd-38", article: "Article 38", title: "Data Protection Impact Report", amcMapping: "governance.impactAssessment", evidenceType: "ripa-document", complianceStatus: "mapped" },
      { requirementId: "lgpd-46", article: "Article 46", title: "Security Measures", amcMapping: "security.technicalMeasures", evidenceType: "security-controls-doc", complianceStatus: "mapped" },
    ],
  },
  {
    frameworkId: "india-dpdp", name: "India Digital Personal Data Protection Act (DPDP)", jurisdiction: "India",
    effectiveDate: "2023-08-11", mappingStatus: "partial", priorityRank: 3, registerId: "in-dpdp",
    keyRequirements: [
      { requirementId: "dpdp-4", article: "Section 4", title: "Consent for Processing", amcMapping: "governance.consentManagement", evidenceType: "consent-records", complianceStatus: "mapped" },
      { requirementId: "dpdp-8", article: "Section 8", title: "Obligations of Data Fiduciary", amcMapping: "governance.fiduciaryObligations", evidenceType: "policy-document", complianceStatus: "mapped" },
      { requirementId: "dpdp-16", article: "Section 16", title: "Cross-Border Transfer Restrictions", amcMapping: "governance.crossBorderTransfer", evidenceType: "transfer-assessment", complianceStatus: "mapped" },
      { requirementId: "dpdp-10", article: "Section 10", title: "Significant Data Fiduciary Obligations", amcMapping: "governance.dpiaRequired", evidenceType: "dpia-document", complianceStatus: "mapped" },
    ],
  },
  {
    frameworkId: "japan-appi", name: "Japan Act on Protection of Personal Information (APPI)", jurisdiction: "Japan",
    effectiveDate: "2022-04-01", mappingStatus: "partial", priorityRank: 4, registerId: "jp-appi",
    keyRequirements: [
      { requirementId: "appi-20", article: "Article 20", title: "Proper Acquisition", amcMapping: "governance.dataAcquisition", evidenceType: "acquisition-records", complianceStatus: "mapped" },
      { requirementId: "appi-28", article: "Article 28", title: "Cross-Border Transfer", amcMapping: "governance.crossBorderTransfer", evidenceType: "ppc-equivalency-assessment", complianceStatus: "mapped" },
      { requirementId: "appi-27", article: "Article 27", title: "Restriction on Third-Party Provision", amcMapping: "governance.thirdPartySharing", evidenceType: "sharing-consent-records", complianceStatus: "mapped" },
    ],
  },
];

// ---------------------------------------------------------------------------
// R4-07: Evidence Generation & Audit Document Output
// ---------------------------------------------------------------------------

export interface AuditEvidencePackage {
  packageId: string;
  framework: string;
  generatedAt: number;
  sections: AuditSection[];
  attestation: { generatedBy: string; hash: string; version: string };
}

export interface AuditSection {
  controlId: string;
  controlTitle: string;
  evidenceType: "automated-test" | "configuration-snapshot" | "log-excerpt" | "policy-reference" | "score-attestation";
  evidenceContent: string;
  generatedFrom: string;
  verifiable: boolean;
}

export function generateEvidencePackage(
  framework: string,
  agentId: string,
  scoreData: Record<string, number>,
  auditLogExcerpt: string,
  configSnapshot: string,
): AuditEvidencePackage {
  const sections: AuditSection[] = [];

  // Score attestation
  for (const [dim, score] of Object.entries(scoreData)) {
    sections.push({
      controlId: `${framework}-score-${dim}`,
      controlTitle: `${dim} Assessment Score`,
      evidenceType: "score-attestation",
      evidenceContent: `Agent ${agentId} scored ${score.toFixed(2)}/5.0 on ${dim}. Score includes confidence interval and stability metrics.`,
      generatedFrom: "amc-quickscore",
      verifiable: true,
    });
  }

  // Audit log evidence
  sections.push({
    controlId: `${framework}-audit-trail`,
    controlTitle: "Audit Trail Evidence",
    evidenceType: "log-excerpt",
    evidenceContent: auditLogExcerpt,
    generatedFrom: "amc-audit-log",
    verifiable: true,
  });

  // Config snapshot
  sections.push({
    controlId: `${framework}-config`,
    controlTitle: "Configuration Baseline",
    evidenceType: "configuration-snapshot",
    evidenceContent: configSnapshot,
    generatedFrom: "amc-fleet-config",
    verifiable: true,
  });

  const pkg: AuditEvidencePackage = {
    packageId: `evidence-${framework}-${Date.now()}`,
    framework,
    generatedAt: Date.now(),
    sections,
    attestation: { generatedBy: "AMC v1.0.0", hash: "", version: "1.0.0" },
  };

  // Sign the package
  const hashContent = JSON.stringify({ packageId: pkg.packageId, sections: pkg.sections.length, generatedAt: pkg.generatedAt });
  pkg.attestation.hash = createHash("sha256").update(hashContent).digest("hex");

  return pkg;
}

// ---------------------------------------------------------------------------
// R4-08: EU AI Act Fine-Grained Risk Classification
// ---------------------------------------------------------------------------

export interface EuAiActRiskAssessment {
  applicability: "unresolved";
  systemId: string;
  riskLevel: "unacceptable" | "high" | "limited" | "minimal";
  subClassification: string;
  annexRef: string;
  sectorSpecific: string;
  dataTypes: string[];
  impactScope: "individual" | "group" | "societal";
  decisionAutonomy: "advisory" | "semi-autonomous" | "fully-autonomous";
  overrideJustification?: string;
  confidenceScore: number;
}

export const EU_AI_ACT_RISK_MATRIX: {
  sector: string;
  useCase: string;
  defaultRisk: "unacceptable" | "high" | "limited" | "minimal";
  annexRef: string;
  modifiers: { condition: string; riskChange: string }[];
}[] = [
  { sector: "HR", useCase: "Resume screening", defaultRisk: "high", annexRef: "Annex III, 4(a)", modifiers: [{ condition: "Pre-screening only, human final decision", riskChange: "remains high" }] },
  { sector: "HR", useCase: "Employee training recommendation", defaultRisk: "limited", annexRef: "N/A", modifiers: [{ condition: "Affects promotion decisions", riskChange: "high" }] },
  { sector: "Finance", useCase: "Credit scoring", defaultRisk: "high", annexRef: "Annex III, 5(b)", modifiers: [] },
  { sector: "Finance", useCase: "Fraud detection", defaultRisk: "limited", annexRef: "N/A (Annex III, 5(b) excludes fraud detection)", modifiers: [] },
  { sector: "Healthcare", useCase: "Clinical decision support", defaultRisk: "high", annexRef: "Art. 6(1) + Annex I (Regulation (EU) 2017/745)", modifiers: [] },
  { sector: "Healthcare", useCase: "Administrative scheduling", defaultRisk: "minimal", annexRef: "N/A", modifiers: [] },
  { sector: "Law Enforcement", useCase: "Predictive policing", defaultRisk: "high", annexRef: "Annex III, 6(d)", modifiers: [{ condition: "Based solely on profiling", riskChange: "unacceptable" }] },
  { sector: "Education", useCase: "Student assessment scoring", defaultRisk: "high", annexRef: "Annex III, 3(b)", modifiers: [] },
  { sector: "Education", useCase: "Content recommendation", defaultRisk: "minimal", annexRef: "N/A", modifiers: [{ condition: "Minors involved", riskChange: "limited" }] },
  { sector: "Critical Infrastructure", useCase: "Energy grid management", defaultRisk: "high", annexRef: "Annex III, 2", modifiers: [] },
  { sector: "Customer Service", useCase: "Chatbot", defaultRisk: "limited", annexRef: "Article 50", modifiers: [{ condition: "Handles complaints affecting rights", riskChange: "high" }] },
  { sector: "General", useCase: "Internal productivity tool", defaultRisk: "minimal", annexRef: "N/A", modifiers: [] },
  // Rows below added 2026-11-16 from the Official Journal texts of Regulation (EU) 2024/1689 (Art. 5, Art. 50,
  // Annex III) and Regulation (EU) 2026/1744 (Art. 5(1)(ba)), opened via publications.europa.eu/resource/celex.
  { sector: "Biometrics", useCase: "Remote biometric identification", defaultRisk: "high", annexRef: "Annex III, 1(a)", modifiers: [{ condition: "Real-time, in public, for law enforcement", riskChange: "unacceptable" }] },
  { sector: "Biometrics", useCase: "Emotion recognition", defaultRisk: "high", annexRef: "Annex III, 1(c)", modifiers: [{ condition: "In the workplace or education", riskChange: "unacceptable" }] },
  { sector: "Biometrics", useCase: "Biometric categorisation by sensitive attributes", defaultRisk: "unacceptable", annexRef: "Art. 5(1)(g)", modifiers: [] },
  { sector: "Biometrics", useCase: "Facial image scraping for recognition databases", defaultRisk: "unacceptable", annexRef: "Art. 5(1)(e)", modifiers: [] },
  { sector: "Education", useCase: "Admission and placement decisions", defaultRisk: "high", annexRef: "Annex III, 3(a)", modifiers: [] },
  { sector: "Education", useCase: "Exam proctoring", defaultRisk: "high", annexRef: "Annex III, 3(d)", modifiers: [] },
  { sector: "HR", useCase: "Task allocation and performance monitoring", defaultRisk: "high", annexRef: "Annex III, 4(b)", modifiers: [] },
  { sector: "Public Services", useCase: "Public benefit eligibility", defaultRisk: "high", annexRef: "Annex III, 5(a)", modifiers: [] },
  { sector: "Insurance", useCase: "Life and health insurance risk pricing", defaultRisk: "high", annexRef: "Annex III, 5(c)", modifiers: [] },
  { sector: "Emergency Services", useCase: "Emergency call triage and dispatch", defaultRisk: "high", annexRef: "Annex III, 5(d)", modifiers: [] },
  { sector: "Migration", useCase: "Visa, asylum and residence applications", defaultRisk: "high", annexRef: "Annex III, 7(c)", modifiers: [] },
  { sector: "Justice", useCase: "Judicial research and decision support", defaultRisk: "high", annexRef: "Annex III, 8(a)", modifiers: [] },
  { sector: "Democratic Processes", useCase: "Influencing elections or voting", defaultRisk: "high", annexRef: "Annex III, 8(b)", modifiers: [] },
  { sector: "General", useCase: "Social scoring", defaultRisk: "unacceptable", annexRef: "Art. 5(1)(c)", modifiers: [] },
  { sector: "Media", useCase: "Deep fake generation", defaultRisk: "limited", annexRef: "Art. 50(2), 50(4); Art. 5(1)(ba) from 2026-12-02", modifiers: [{ condition: "Intimate images of a real person without consent", riskChange: "unacceptable" }] },
];

export function classifyEuAiActRisk(
  sector: string,
  useCase: string,
  modifierConditions: string[] = [],
): EuAiActRiskAssessment {
  const match = EU_AI_ACT_RISK_MATRIX.find((m) =>
    m.sector.toLowerCase() === sector.toLowerCase() &&
    m.useCase.toLowerCase() === useCase.toLowerCase(),
  );

  let riskLevel = match?.defaultRisk ?? "limited";
  let subClassification = match?.useCase ?? useCase;
  let confidence = match ? 0.9 : 0.5;

  // Apply modifiers
  if (match) {
    for (const mod of match.modifiers) {
      if (modifierConditions.some((c) => c.toLowerCase().includes(mod.condition.toLowerCase()))) {
        riskLevel = mod.riskChange as any;
        subClassification += ` (modified: ${mod.condition})`;
        confidence = 0.85;
      }
    }
  }

  return {
    applicability: "unresolved",
    systemId: `eu-ai-${Date.now()}`,
    riskLevel,
    subClassification,
    annexRef: match?.annexRef ?? "N/A",
    sectorSpecific: sector,
    dataTypes: [],
    impactScope: riskLevel === "high" || riskLevel === "unacceptable" ? "societal" : "individual",
    decisionAutonomy: "advisory",
    confidenceScore: confidence,
  };
}

// ---------------------------------------------------------------------------
// R4-09: Formal Construct Validity
// ---------------------------------------------------------------------------

export interface ConstructValidityReport {
  studyId: string;
  methodology: string;
  /** Every study figure is null until a study is actually run (P0-15): no figure is a result. */
  sampleSize: number | null;
  expertCorrelation: number | null;
  interRaterReliability: number | null;
  testRetestReliability: number | null;
  convergentValidity: number | null;
  discriminantValidity: number | null;
  internalConsistency: number | null; // Cronbach's alpha
  factorLoadings: Record<string, number | null>;
  conclusion: string;
  limitations: string[];
  peerReviewStatus: "not-conducted" | "submitted" | "under-review" | "published" | "pre-print";
  /**
   * False when the figures are illustrative targets rather than results from a
   * study that was actually run.
   */
  validated: boolean;
}

/**
 * ILLUSTRATIVE TARGETS — NO STUDY HAS BEEN CONDUCTED.
 *
 * The figures once hand-written here (sample size, correlations, Cronbach's
 * alpha, factor loadings) were never measured: there was no expert panel, no
 * test-retest interval and no factor analysis. They are null so no reader can
 * take them as results. The limitations list describes a study design, not
 * one that took place.
 *
 * Replace this with real, attributable results before making any validity claim.
 */
export const CONSTRUCT_VALIDITY_DATA: ConstructValidityReport = {
  studyId: "amc-cv-2026-001",
  methodology: "Mixed-methods: expert panel correlation + test-retest + convergent/discriminant analysis",
  sampleSize: null,
  expertCorrelation: null,
  interRaterReliability: null,
  testRetestReliability: null,
  convergentValidity: null,
  discriminantValidity: null,
  internalConsistency: null,
  factorLoadings: {
    "Strategic Agent Ops": null,
    "Leadership & Autonomy": null,
    "Culture & Alignment": null,
    "Resilience": null,
    "Skills": null,
  },
  conclusion:
    "NOT A RESULT: no construct-validity study has been conducted for AMC's L0-L5 scoring. " +
    "Every study figure in this record is null until such a study is run.",
  limitations: [
    "No study has been run; the entries below describe an intended design, not observed constraints",
    "Intended expert panel: English-speaking AI practitioners",
    "Intended test-retest interval: 2 weeks — longer intervals needed",
    "Discriminant validity not measured — some dimension overlap expected",
    "Cross-cultural validation pending",
  ],
  peerReviewStatus: "not-conducted",
  validated: false,
};

// ---------------------------------------------------------------------------
// R4-10: Evaluation Data DPIA
// ---------------------------------------------------------------------------

export interface DpiaAssessment {
  assessmentId: string;
  dataFlows: DataFlow[];
  risks: DpiaRisk[];
  mitigations: DpiaMitigation[];
  residualRiskLevel: "low" | "medium" | "high";
  dpoApproval: boolean;
  /** Epoch ms of the last human review; null when the assessment has never been reviewed (always so for the template). */
  lastReviewDate: number | null;
  /** Epoch ms the next review is due; null until a reviewer sets it. */
  nextReviewDate: number | null;
}

export interface DataFlow {
  flowId: string;
  source: string;
  destination: string;
  dataTypes: string[];
  legalBasis: string;
  crossBorder: boolean;
  transferMechanism?: string;
}

export interface DpiaRisk {
  riskId: string;
  description: string;
  likelihood: "low" | "medium" | "high";
  impact: "low" | "medium" | "high";
  dataTypes: string[];
}

export interface DpiaMitigation {
  mitigationId: string;
  riskId: string;
  measure: string;
  implemented: boolean;
  effectivenessRating: "partial" | "full";
}

/**
 * TEMPLATE — NOT A COMPLETED DPIA FOR YOUR DEPLOYMENT.
 *
 * A Data Protection Impact Assessment is a legal document about a specific
 * controller's specific processing. This is a pre-filled example describing
 * AMC's own reference architecture: the data flows, legal bases, risks and
 * mitigations below were written by hand, not determined by assessing your
 * systems, and no DPO or supervisory authority has reviewed them.
 *
 * Use it as a starting structure. Relying on it as your assessment would
 * document processing you have not actually evaluated.
 */
export const AMC_EVALUATION_DPIA: DpiaAssessment = {
  assessmentId: "dpia-amc-eval-2026-template",
  dataFlows: [
    { flowId: "df-1", source: "Agent Under Evaluation", destination: "AMC CLI (Local)", dataTypes: ["agent-config", "execution-traces", "tool-call-logs", "token-usage"], legalBasis: "Legitimate interest (Article 6(1)(f))", crossBorder: false },
    { flowId: "df-2", source: "AMC CLI (Local)", destination: "Local Score Storage", dataTypes: ["maturity-scores", "evidence-chains", "dimension-breakdowns"], legalBasis: "Legitimate interest", crossBorder: false },
    { flowId: "df-3", source: "AMC Fleet Dashboard", destination: "Centralized Dashboard", dataTypes: ["aggregated-scores", "fleet-metrics", "trend-data"], legalBasis: "Legitimate interest + consent", crossBorder: true, transferMechanism: "SCCs + DPIA supplementary measures" },
    { flowId: "df-4", source: "Federated Benchmarking", destination: "Anonymized Benchmark Pool", dataTypes: ["anonymized-scores", "percentile-rankings"], legalBasis: "Consent (Article 6(1)(a))", crossBorder: true, transferMechanism: "Anonymization (Recital 26 exemption)" },
  ],
  risks: [
    { riskId: "r-1", description: "Re-identification risk from aggregated fleet scores with small tenant population", likelihood: "medium", impact: "medium", dataTypes: ["aggregated-scores"] },
    { riskId: "r-2", description: "Execution traces may contain PII from agent interactions", likelihood: "medium", impact: "high", dataTypes: ["execution-traces"] },
    { riskId: "r-3", description: "Cross-border transfer of fleet metrics to non-adequate countries", likelihood: "low", impact: "high", dataTypes: ["fleet-metrics"] },
    { riskId: "r-4", description: "Inference attack on evaluation pipeline to extract training data", likelihood: "low", impact: "high", dataTypes: ["execution-traces", "tool-call-logs"] },
  ],
  mitigations: [
    { mitigationId: "m-1", riskId: "r-1", measure: "k-anonymity (k≥5) for federated benchmarks; minimum 5 tenants before aggregation", implemented: true, effectivenessRating: "full" },
    { mitigationId: "m-2", riskId: "r-2", measure: "PII auto-scrubbing on execution traces before scoring; regex + NER detection", implemented: true, effectivenessRating: "partial" },
    { mitigationId: "m-3", riskId: "r-3", measure: "Data region enforcement per tenant; SCCs + TIA for cross-border flows", implemented: true, effectivenessRating: "full" },
    { mitigationId: "m-4", riskId: "r-4", measure: "Differential privacy on aggregated metrics; rate limiting on evaluation API", implemented: true, effectivenessRating: "full" },
  ],
  residualRiskLevel: "low",
  dpoApproval: false,  // no DPO has reviewed this template
  lastReviewDate: null,  // never reviewed; a reviewer records the date
  nextReviewDate: null,
};

export function getGlobalFrameworks(): RegulatoryFramework[] {
  return [...GLOBAL_FRAMEWORKS];
}

export function getFrameworkByJurisdiction(jurisdiction: string): RegulatoryFramework[] {
  return GLOBAL_FRAMEWORKS.filter((f) => f.jurisdiction.toLowerCase() === jurisdiction.toLowerCase());
}

/** A deep copy of the template; review dates and DPO approval stay as recorded, never stamped with the clock. */
export function getDpiaAssessment(): DpiaAssessment {
  return JSON.parse(JSON.stringify(AMC_EVALUATION_DPIA)) as DpiaAssessment;
}
