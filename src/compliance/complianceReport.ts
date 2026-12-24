import { dirname, resolve } from "node:path";
import { writeContained } from "../utils/containedFs.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { envelopeForComplianceCategory, envelopeForComplianceReport } from "../claims/eligibility/adapters/results.js";
import { formatClaimLabel, renderClaimLabel, renderClaimLegend } from "../claims/eligibility/render.js";
import { complianceMapsNextStep } from "./complianceMapPublication.js";
import { familyReview, normalizeFrameworkName } from "./frameworks.js";
import type { ComplianceReportJson } from "./mappingSchema.js";

/** How every compliance surface states the review status (P1-45). */
export const EXPERIMENTAL_LINE = "experimental: drafted and refuted by AI agents, not signed off by a named expert (D-08 pending).";

function shortEvidenceHash(hash: string): string {
  if (hash.length <= 20) {
    return hash;
  }
  return `${hash.slice(0, 12)}...${hash.slice(-4)}`;
}

function frameworkLegalReviewNotes(framework: string): string[] {
  switch (framework) {
    case "EU_AI_ACT":
      return [
        "EU AI Act legal review: confirm provider/deployer role, high-risk classification, FRIA obligations, technical documentation, human oversight, post-market monitoring, and serious-incident reporting duties.",
        "Confirm whether each MISSING or NOT_EVALUATED category maps to a legal obligation, internal policy control, or non-applicable item with counsel-approved rationale."
      ];
    case "SOC2":
      return [
        "SOC 2 legal review: confirm Trust Services Criteria scope, system boundaries, subprocessor commitments, customer commitments, and whether evidence supports the selected audit period.",
        "Confirm exceptions, compensating controls, and management assertions before sharing the report externally."
      ];
    case "ISO_42001":
      return [
        "ISO/IEC 42001 legal review: confirm AI management-system scope, role accountability, risk-treatment acceptance, supplier obligations, and audit-evidence retention requirements.",
        "Confirm unresolved controls have owners, target dates, and acceptance criteria before certification or customer use."
      ];
    case "ISO_27001":
      return [
        "ISO/IEC 27001 legal review: confirm ISMS scope, Statement of Applicability alignment, risk-treatment ownership, supplier/security commitments, and evidence retention expectations.",
        "Confirm unresolved controls are tracked through the risk treatment plan before external attestation use."
      ];
    case "NIST_AI_RMF":
      return [
        "NIST AI RMF legal review: confirm Govern, Map, Measure, and Manage evidence is appropriate for the deployment context, risk appetite, and external commitments.",
        "Confirm the report is used as risk-management support rather than as a statutory compliance claim unless counsel approves that claim."
      ];
    default:
      return [
        `${framework} legal review: confirm framework applicability, role obligations, control scope, evidence sufficiency, and external-claim language with qualified counsel.`,
        "Confirm unresolved controls have owners, target dates, and reviewer-approved remediation or non-applicability rationale."
      ];
  }
}

export function complianceReportToMarkdown(report: ComplianceReportJson): string {
  const lines: string[] = [];
  lines.push(`# AMC Compliance Report (${report.framework})`);
  lines.push("");
  lines.push(formatClaimLabel(renderClaimLabel(envelopeForComplianceReport(report, report.ts)), "report"));
  lines.push("");
  const framework = normalizeFrameworkName(report.framework);
  lines.push(`- Mappings: ${EXPERIMENTAL_LINE} A result for another framework never sets a result here.`);
  for (const flag of report.familyReview?.flags ?? (framework ? familyReview(framework).flags : [])) lines.push(`- Flag: ${flag}`);
  lines.push(`- Agent: ${report.agentId}`);
  if (report.station) lines.push(`- Station: ${report.station} (only mappings tagged with this station)`);
  lines.push(`- Window: ${new Date(report.windowStartTs).toISOString()} -> ${new Date(report.windowEndTs).toISOString()}`);
  lines.push(
    `- Config trusted: ${report.configTrusted ? "YES" : "NO"}${report.configReason ? ` (${report.configReason})` : ""}` +
      (report.configTrusted ? "" : `. Fix: ${complianceMapsNextStep(report.configReason)}.`)
  );
  lines.push(
    `- Trust coverage: OBSERVED ${(report.trustTierCoverage.observed * 100).toFixed(1)}% | ATTESTED ${(report.trustTierCoverage.attested * 100).toFixed(1)}% | SELF_REPORTED ${(report.trustTierCoverage.selfReported * 100).toFixed(1)}%`
  );
  const counts = `S:${report.coverage.satisfied} P:${report.coverage.partial} M:${report.coverage.missing} N:${report.coverage.notEvaluated} U:${report.coverage.unknown}`;
  const counted = report.categories.filter((row) => row.descoped === undefined).length;
  const descoped = report.categories.length - counted;
  lines.push(report.coverage.score === null
    ? `- Coverage: not evaluated (0 of ${counted} categories passed or failed) (${counts})`
    : `- Coverage score: ${(report.coverage.score * 100).toFixed(1)}% (${counts})`);
  if (descoped > 0) lines.push(`- Descoped: ${descoped} categories are listed but not evaluated or counted (licensed text unavailable).`);
  lines.push("- Full hashes remain available in JSON reports: `amc compliance report --json`.");
  lines.push("");
  lines.push("## Status and Evidence Drilldown");
  lines.push("");
  lines.push("- Each category carries five status dimensions (result, evidence, enforcement, review, applicability) and a claim kind, decided from the evidence this report admitted; the claim line under each heading prints them.");
  lines.push("- SATISFIED (result pass): every requirement passed on admitted, control-bound AMC runtime evidence, the compliance maps are trusted, and a compiled plan records that the control applies.");
  lines.push("- This version of AMC does not read such a plan into this report, so no category can be SATISFIED yet.");
  lines.push("- MISSING (result fail): an admitted record shows a requirement failed (a denied audit event or a failing sealed assurance run).");
  lines.push("- NOT_EVALUATED: evidence is absent, untrusted, stale, contradictory or outside the window, the maps are untrusted, or no applicability decision is recorded; this is not a pass.");
  lines.push("- PARTIAL and UNKNOWN appear only in reports written by earlier versions; neither earns coverage credit.");
  lines.push("- Hash drill-down: match the `eventId` below in the JSON report to inspect the full `eventHash` and evidence metadata.");
  lines.push("");
  lines.push("## Categories");
  lines.push("");
  for (const category of report.categories) {
    lines.push(`### ${category.category} (${category.status})`);
    lines.push("");
    lines.push(formatClaimLabel(renderClaimLabel(envelopeForComplianceCategory(report, category)), "report"));
    lines.push("");
    lines.push(category.description);
    lines.push("");
    lines.push("Deterministic reasons:");
    for (const reason of category.reasons) {
      lines.push(`- ${reason}`);
    }
    lines.push("Evidence references:");
    if (category.evidenceRefs.length === 0) {
      lines.push("- none");
    } else {
      for (const ref of category.evidenceRefs) {
        lines.push(`- ${ref.eventId} (${ref.eventType}) evidence ref \`${shortEvidenceHash(ref.eventHash)}\` — JSON path: \`categories[].evidenceRefs[] | eventId == "${ref.eventId}"\``);
      }
    }
    lines.push("What would make this SATISFIED?");
    for (const item of category.neededToSatisfy) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  lines.push("## Legal Review Appendix");
  lines.push("");
  lines.push("This appendix is not legal advice. It is an export-ready checklist for qualified legal, compliance, or audit reviewers.");
  lines.push("");
  lines.push("Export packet:");
  lines.push(`- Markdown report: this file, generated for framework \`${report.framework}\`.`);
  lines.push(`- JSON evidence report: \`amc compliance report --framework ${report.framework} --json --out compliance-${report.framework.toLowerCase()}.json\`.`);
  lines.push("- Evidence drill-down: use the event IDs above to recover full hashes and metadata from the JSON report.");
  lines.push("- Reviewer focus: resolve every MISSING and NOT_EVALUATED item before using this report as customer, board, regulator, or audit evidence.");
  lines.push("");
  lines.push("Framework-specific legal-review notes:");
  for (const note of frameworkLegalReviewNotes(report.framework)) {
    lines.push(`- ${note}`);
  }
  lines.push("");
  lines.push("Reviewer sign-off prompts:");
  lines.push("- Is this framework applicable to the agent, deployment context, geography, and customer commitment?");
  lines.push("- Are all non-claims preserved in customer-facing or regulator-facing materials?");
  lines.push("- Are remediation owners and dates assigned for unresolved categories?");
  lines.push("- Are signed artifacts required before this report is used externally?");
  lines.push("");
  lines.push("## Non-Claims");
  for (const line of report.nonClaims) {
    lines.push(`- ${line}`);
  }
  lines.push("", "## How to read claim kinds", "", renderClaimLegend("markdown"), "");
  return lines.join("\n");
}

export function writeComplianceReport(params: {
  workspace: string;
  outFile: string;
  createOnly?: boolean;
  report: ComplianceReportJson;
  format: "md" | "json";
}): string {
  const file = resolve(params.workspace, params.outFile);
  const content = params.format === "json" ? JSON.stringify(params.report, null, 2) : complianceReportToMarkdown(params.report);
  if (params.createOnly) {
    writeContained(params.workspace, params.outFile, content, 0o600, "create");
  } else {
    ensureDir(dirname(file));
    writeFileAtomic(file, content, 0o644);
  }

  return file;
}

export function diffComplianceReports(a: ComplianceReportJson, b: ComplianceReportJson): {
  framework: string;
  /** Null when either report evaluated nothing. */
  coverageScoreDelta: number | null;
  categoryDeltas: Array<{
    id: string;
    before: string;
    after: string;
  }>;
} {
  const beforeById = new Map(a.categories.map((row) => [row.id, row]));
  const afterById = new Map(b.categories.map((row) => [row.id, row]));
  const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])].sort((x, y) => x.localeCompare(y));
  return {
    framework: b.framework,
    coverageScoreDelta: a.coverage.score === null || b.coverage.score === null
      ? null : Number((b.coverage.score - a.coverage.score).toFixed(4)),
    categoryDeltas: ids
      .map((id) => ({
        id,
        before: beforeById.get(id)?.status ?? "UNKNOWN",
        after: afterById.get(id)?.status ?? "UNKNOWN"
      }))
      .filter((row) => row.before !== row.after)
  };
}
