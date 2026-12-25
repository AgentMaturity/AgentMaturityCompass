import { markdownTableText } from "../utils/markdownTableText.js";
import { envelopeForUnverifiedResult } from "../claims/eligibility/adapters/results.js";
import { formatClaimLabel, renderClaimLabel, renderClaimLegend } from "../claims/eligibility/render.js";
import type { ClaimEnvelope } from "../claims/eligibility/types.js";
import { QUESTIONNAIRE_NOTICE } from "./questionnaireLabel.js";
import type {
  ComplianceGap,
  DomainAssessmentResult,
  DomainRoadmapItem,
  EuAIActClassification
} from "./domainAssessmentEngine.js";

const LEGEND = ["## How to read claim kinds", "", renderClaimLegend("markdown"), ""].join("\n");

/** Scores computed from the caller's own inputs: self-reported, not evaluated. */
function callerInputClaim(result: DomainAssessmentResult): ClaimEnvelope {
  return envelopeForUnverifiedResult({ producer: `domain:${result.domain}`, recordCount: 1, now: Date.now() });
}

export interface ExecutiveSummary {
  domain: string;
  level: DomainAssessmentResult["level"];
  baseScore: number;
  domainScore: number;
  compositeScore: number;
}

export interface ModuleActivationRow {
  moduleId: string;
  moduleName: string;
  relevance: "critical" | "high" | "medium" | "low";
  status: "active" | "inactive" | "partial";
  activationReason: string;
}

export interface ComplianceGapGroup {
  regulation: string;
  gaps: ComplianceGap[];
}

export interface DomainReport {
  generatedAt: string;
  executiveSummary: ExecutiveSummary;
  moduleActivationTable: ModuleActivationRow[];
  complianceGapAnalysis: ComplianceGapGroup[];
  roadmap: DomainRoadmapItem[];
  regulatoryWarnings: string[];
  euAIActClassification: EuAIActClassification;
  markdown: string;
}

function groupGapsByRegulation(gaps: ComplianceGap[]): ComplianceGapGroup[] {
  const grouped = new Map<string, ComplianceGap[]>();
  for (const gap of gaps) {
    const existing = grouped.get(gap.regulatoryRef) ?? [];
    existing.push(gap);
    grouped.set(gap.regulatoryRef, existing);
  }
  return [...grouped.entries()]
    .map(([regulation, groupedGaps]) => ({
      regulation,
      gaps: groupedGaps.sort((a, b) => a.questionId.localeCompare(b.questionId))
    }))
    .sort((a, b) => a.regulation.localeCompare(b.regulation));
}

function moduleRows(result: DomainAssessmentResult): ModuleActivationRow[] {
  return result.activeModules.map((module) => ({
    moduleId: module.moduleId,
    moduleName: module.moduleName,
    relevance: module.relevance,
    status: module.currentStatus,
    activationReason: module.activationReason
  }));
}

function renderExecutiveSummary(summary: ExecutiveSummary): string {
  return [
    "## Executive Summary",
    `- Domain: ${summary.domain}`,
    `- Level: ${summary.level}`,
    `- Base Score: ${summary.baseScore}`,
    `- Domain Score: ${summary.domainScore}`,
    `- Composite Score: ${summary.compositeScore}`,
    ""
  ].join("\n");
}

function renderEuAIActClassification(classification: EuAIActClassification): string {
  const lines = [
    "## EU AI Act Classification",
    `- Status: ${classification.contentStatus}. ${QUESTIONNAIRE_NOTICE}`,
    "- Applicability: unresolved. Station categories and pack citations do not determine deployment classification or compliance.",
    `- Station category: ${classification.domainCategory}`,
    "",
    "| Pack | Classification | Annex III Points | General Purpose AI |",
    "|---|---|---|---|"
  ];
  for (const pack of classification.packs) {
    lines.push(
      `| ${pack.packId} | ${markdownTableText(pack.classification)} | ${pack.annexIIIPoints.join(", ") || "-"} | ${pack.generalPurpose ? "yes" : "no"} |`
    );
  }
  const prohibited = classification.packs.filter((pack) => pack.prohibitedFlag).map((pack) => pack.packId);
  if (prohibited.length > 0) {
    lines.push("", `- Cites an Article 5 prohibited practice; check the deployment: ${prohibited.join(", ")}`);
  }
  lines.push("");
  return lines.join("\n");
}

function renderModuleActivationTable(rows: ModuleActivationRow[]): string {
  const lines = [
    "## Module Activation Table",
    "| Module ID | Module Name | Relevance | Status | Activation Reason |",
    "|---|---|---|---|---|"
  ];

  for (const row of rows) {
    lines.push(
      `| ${row.moduleId} | ${row.moduleName} | ${row.relevance} | ${row.status} | ${markdownTableText(row.activationReason)} |`
    );
  }

  lines.push("");
  return lines.join("\n");
}

function renderComplianceGaps(groups: ComplianceGapGroup[]): string {
  const lines: string[] = ["## Compliance Gap Analysis"];

  if (groups.length === 0) {
    lines.push("No compliance gaps identified for the current evidence set.", "");
    return lines.join("\n");
  }

  for (const group of groups) {
    lines.push(`### ${group.regulation}`);
    lines.push("| Question | Dimension | Current | Required | Remediation |", "|---|---|---|---|---|");
    for (const gap of group.gaps) {
      lines.push(
        `| ${gap.questionId} | ${gap.dimension} | L${gap.currentLevel} | L${gap.requiredLevel} | ${markdownTableText(gap.remediation)} |`
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

function renderRoadmap(roadmap: DomainRoadmapItem[]): string {
  const lines: string[] = [
    "## 30/60/90-Day Roadmap",
    "| Priority | Timeframe | Action | Module | Regulatory Impact |",
    "|---|---|---|---|---|"
  ];

  for (const item of roadmap) {
    lines.push(
      `| ${item.priority} | ${item.timeframe} | ${markdownTableText(item.action)} | ${item.moduleId ?? "-"} | ${markdownTableText(item.regulatoryImpact)} |`
    );
  }

  lines.push("");
  return lines.join("\n");
}

function renderRegulatoryWarnings(warnings: string[]): string {
  if (warnings.length === 0) {
    return ["## Regulatory Warnings", "None.", ""].join("\n");
  }

  return [
    "## Regulatory Warnings",
    ...warnings.map((warning) => `- ${warning}`),
    ""
  ].join("\n");
}

function executiveSummary(result: DomainAssessmentResult): ExecutiveSummary {
  return {
    domain: result.domainMetadata.name,
    level: result.level,
    baseScore: result.baseScore,
    domainScore: result.domainScore,
    compositeScore: result.compositeScore
  };
}

/**
 * Without `claim` the scores are the caller's own inputs, so the report is labelled self-reported.
 * `now` (epoch ms) makes the rendered report deterministic; it defaults to the current time.
 */
export function renderDomainReportMarkdown(
  result: DomainAssessmentResult, claim = callerInputClaim(result), now: number = Date.now()
): string {
  const sections = [
    `# AMC Domain Report: ${result.domainMetadata.name}`,
    "",
    formatClaimLabel(renderClaimLabel(claim), "report"),
    "",
    `Generated: ${new Date(now).toISOString()}`,
    "",
    renderExecutiveSummary(executiveSummary(result)),
    renderEuAIActClassification(result.euAIActClassification),
    renderModuleActivationTable(moduleRows(result)),
    renderComplianceGaps(groupGapsByRegulation(result.complianceGaps)),
    renderRoadmap(result.roadmap),
    renderRegulatoryWarnings(result.regulatoryWarnings),
    LEGEND
  ];

  return sections.join("\n");
}

/** The report for an assessment AMC could not evaluate: the reasons, no scores and no gap verdict. */
export function renderNotEvaluatedDomainReport(domainName: string, reasons: readonly string[], claim: ClaimEnvelope): string {
  return [
    `# AMC Domain Report: ${domainName}`,
    "",
    formatClaimLabel(renderClaimLabel(claim), "report"),
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "## Result: Not evaluated",
    ...reasons.map((reason) => `- ${reason}`),
    "",
    "Next step: run `amc quickscore --auto` to evaluate the base part from observed evidence (plain `amc quickscore` is the self-reported questionnaire).",
    "",
    LEGEND
  ].join("\n");
}

/** `now` (epoch ms) makes the report deterministic; it defaults to the current time. */
export function buildDomainReport(
  result: DomainAssessmentResult, claim = callerInputClaim(result), now: number = Date.now()
): DomainReport {
  return {
    generatedAt: new Date(now).toISOString(),
    executiveSummary: executiveSummary(result),
    moduleActivationTable: moduleRows(result),
    complianceGapAnalysis: groupGapsByRegulation(result.complianceGaps),
    roadmap: [...result.roadmap],
    regulatoryWarnings: [...result.regulatoryWarnings],
    euAIActClassification: result.euAIActClassification,
    markdown: renderDomainReportMarkdown(result, claim, now)
  };
}
