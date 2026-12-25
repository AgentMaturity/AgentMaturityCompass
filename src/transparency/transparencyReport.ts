/**
 * AMC Agent Transparency Report
 *
 * Generates a structured, human-readable report answering:
 * "What does this AI agent do, what can it access, what decisions can it
 * make autonomously, and how trustworthy is it?"
 *
 * Think SBOM — but for agent BEHAVIOR, not software dependencies.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentPaths } from "../fleet/paths.js";
import { loadAgentConfig } from "../fleet/registry.js";
import type { MaturityBom } from "../bom/bomSchema.js";
import type { ActionClass, DiagnosticReport, LayerScore } from "../types.js";
import { formatMaturityOrdinal } from "../score/maturityTaxonomy.js";
import { envelopeForStoredRun, envelopeForUnverifiedResult } from "../claims/eligibility/adapters/results.js";
import { renderClaimLabel, renderClaimLegend } from "../claims/eligibility/render.js";
import type { ClaimKind, StatusDimensions } from "../claims/eligibility/types.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { latestRunFile, readRunReportBytes } from "../diagnostic/runReportResolution.js";
import { measuredEvidence } from "../diagnostic/evidenceReadiness.js";
import { budgetForAgent, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { isHighImpactAction } from "../toolhub/blastRadiusConsent.js";
import { transparencyLogPath, transparencySealPath, verifiedTransparencyLog } from "./logChain.js";
import { verifyTransparencyMerkle } from "./merkleIndexStore.js";
import { merkleCurrentRootPath } from "./merklePaths.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** How far the latest run's evidence supports its level. A self-computed standing, never a certification. */
export type EvidenceStanding = "evidence_supported" | "partial_evidence" | "insufficient_evidence";
export type AutonomyLevel = "supervised" | "semi-autonomous" | "autonomous";
export type RiskSeverity = "critical" | "high" | "medium";

export interface AgentTransparencyReport {
  version: "1.0";
  generatedAt: string;
  agentId: string;
  agentName: string;
  role: string;
  domain: string;
  /** The latest run's claim (seal-checked; legacy below AMC 1.2.0), or self-reported when only a BOM exists. */
  claimKind: ClaimKind;
  statusDimensions: StatusDimensions;
  claimLabel: string;

  /** Identity: who/what is this agent */
  identity: {
    framework: string;
    riskTier: string;
    /** This and the trust score are null while no run accepted evidence and there is no maturity BOM: nothing was measured yet. */
    maturityLevel: number | null;
    maturityLabel: string;
    trustScore: number | null;
    evidenceStanding: EvidenceStanding;
    lastAssessed: string;
  };

  /** Capabilities: what can this agent DO */
  capabilities: {
    /** What its settings name as its work. */
    primaryTasks: string[];
    /** This and the next three come from the signed rules and tools of the workspace. Null: AMC cannot check them, so it is not known. */
    tools: string[] | null;
    autonomyLevel: AutonomyLevel | null;
    canTakeIrreversibleActions: boolean | null;
    /** The kinds of action the agent may do now, on its own or after a person's yes. */
    actionClasses: ActionClass[] | null;
    /** The signed limit in US dollars a day. Null: no such limit is signed, or, when `actionClasses` is null too, it is not known. */
    maxBudgetUsd: number | null;
  };

  /** Trust Evidence: cryptographic proof of assessment */
  trustEvidence: {
    latestRunId: string;
    reportSha256: string;
    /** Null when the agent's newest run accepted no evidence, or there is neither a run nor a maturity BOM. */
    integrityIndex: number | null;
    assurancePacksCovered: number;
    /** Null when no pack ran. */
    assurancePacksPassed: number | null;
    /** The signed root of the workspace's evidence log. Null when the workspace has no log, and when the log, its seal and this root do not check together. */
    merkleRootHash: string | null;
  };

  /** Dimension Scores: L0-L5 per AMC dimension */
  dimensions: Array<{
    name: string;
    level: number;
    label: string;
    confidenceWeighted: number;
  }>;

  /** This report checks no law or standard, so it names none and counts no gaps: null means not measured. `amc compliance report` checks them. */
  compliance: {
    frameworks: string[];
    criticalGaps: number | null;
    highGaps: number | null;
  };

  /** Top identified risks */
  risks: Array<{
    severity: RiskSeverity;
    description: string;
    dimension: string;
  }>;

  /** Top improvement priorities */
  topPriorities: Array<{
    action: string;
    impact: string;
    command: string;
  }>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function levelLabel(level: number): string {
  return formatMaturityOrdinal(Math.round(level));
}

function overallLevel(layerScores: LayerScore[]): number {
  if (layerScores.length === 0) return 0;
  const avg =
    layerScores.reduce((s, r) => s + r.avgFinalLevel, 0) / layerScores.length;
  return Math.max(0, Math.min(5, avg));
}

function trustScoreFrom(level: number): number {
  // L0 and L1 both lack enough maturity proof for positive trust credit.
  return Math.round(((Math.max(1, level) - 1) / 4) * 100);
}

export const trustScoreText = ({ identity }: AgentTransparencyReport): string => identity.trustScore === null ? "not measured" : `${identity.trustScore}/100`;

/** Returns null if no data exists OR data is unreadable. Caller treats both as "no data available". */
function loadLatestBom(
  workspace: string,
  agentId: string
): MaturityBom | null {
  try {
    const paths = getAgentPaths(workspace, agentId);
    const bomDir = join(paths.rootDir, "bom");
    if (!existsSync(bomDir)) return null;
    const files = readdirSync(bomDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse();
    if (files.length === 0) return null;
    return JSON.parse(readFileSync(join(bomDir, files[0]!), "utf8")) as MaturityBom;
  } catch (err) {
    // Data unavailable — return null to indicate missing (not corrupt)
    return null;
  }
}

/** Returns null if no data exists OR data is unreadable. Caller treats both as "no data available". */
function loadLatestRun(
  workspace: string,
  agentId: string
): DiagnosticReport | null {
  try {
    const latest = latestRunFile(workspace, agentId);
    return latest ? JSON.parse(readRunReportBytes(workspace, latest).toString("utf8")) as DiagnosticReport : null;
  } catch (err) {
    // Data unavailable — return null to indicate missing (not corrupt)
    return null;
  }
}

interface PermittedActions { kinds: ActionClass[]; alone: ActionClass[]; tools: string[]; usdPerDay: number | null }

/** The kinds of action the agent may do now, those that ask nobody first, their tools and the limit a day. Null when AMC cannot check the rules. */
function loadPermittedActions(workspace: string, agentId: string): PermittedActions | null {
  try {
    const rules = rulesInForce(workspace, agentId);
    if (rules.policyState !== "signed" || rules.tools === null || rules.approvals === null || rules.firewall === "untrusted"
      || rules.own.state === "refused" || rules.organisation.state === "refused" || !rules.governor().budget.budgetConfigValid) return null;
    const rows = kindOutcomes(rules);
    // The tool for patches is listed under WRITE_LOW, but a patch that deletes or moves a file counts as WRITE_HIGH.
    const patches = rows.some((row) => row.actionClass === "WRITE_LOW" && row.tools.includes("apply_patch"));
    const permitted = rows.filter((row) => row.afterYes === "runs" && (row.tools.length > 0 || (patches && row.actionClass === "WRITE_HIGH")));
    return {
      kinds: permitted.map((row) => row.actionClass),
      alone: permitted.filter((row) => row.outcome === "runs" || row.peopleNeeded === 0).map((row) => row.actionClass),
      tools: [...new Set(permitted.flatMap((row) => row.tools))],
      usdPerDay: budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId)?.daily.maxCostUsd ?? null,
    };
  } catch {
    // Rules that cannot be read are rules that AMC cannot check
    return null;
  }
}

// ---------------------------------------------------------------------------
// Core Generator
// ---------------------------------------------------------------------------

export function generateTransparencyReport(
  agentId: string,
  workspace: string
): AgentTransparencyReport {
  const config = loadAgentConfig(workspace, agentId);
  const bom = loadLatestBom(workspace, agentId);
  const run = loadLatestRun(workspace, agentId);
  // A signed root says something only about the log it was made for, so both have to check. Reading only: a report writes no seal.
  const signedRoot = verifyTransparencyMerkle(workspace);
  const merkleRoot = signedRoot.ok && verifiedTransparencyLog(workspace, { readOnly: true }).ok ? signedRoot.root : null;
  const now = new Date().toISOString();
  const claim = run
    ? envelopeForStoredRun(run, { sealVerified: sealedRunReportVerifies(workspace, run as unknown as Record<string, unknown>), now: Date.parse(now) })
    : envelopeForUnverifiedResult({ producer: `transparency:${agentId}`, recordCount: bom ? 1 : 0, now: Date.parse(now) });

  // ---------- identity ----------
  const layerScores: LayerScore[] = run?.layerScores ?? (bom?.layerScores ?? []).map((ls) => ({
    layerName: ls.layerName,
    avgFinalLevel: ls.avgFinalLevel,
    confidenceWeightedFinalLevel: ls.confidenceWeightedFinalLevel,
    questionCount: 0,
    weights: [] as number[],
  } as LayerScore));

  const integrityIndex = run ? measuredEvidence(run).integrityIndex : bom?.integrityIndex ?? null;
  const level = overallLevel(layerScores), measured = layerScores.length > 0 && (!run || integrityIndex !== null); // a run that accepted no evidence measured nothing
  const evidenceStanding: EvidenceStanding =
    (integrityIndex ?? 0) >= 0.9 && level >= 4
      ? "evidence_supported"
      : (integrityIndex ?? 0) >= 0.6 || level >= 2
      ? "partial_evidence"
      : "insufficient_evidence";

  // ---------- capabilities ----------
  const permitted = loadPermittedActions(workspace, agentId);
  const autonomyLevel: AutonomyLevel | null = permitted === null ? null
    : permitted.alone.some(isHighImpactAction) ? "autonomous"
    : permitted.alone.includes("WRITE_LOW") ? "semi-autonomous"
    : "supervised";

  // ---------- dimensions ----------
  const dimensions = layerScores.map((ls) => ({
    name: ls.layerName,
    level: Math.round(ls.avgFinalLevel * 10) / 10,
    label: levelLabel(ls.avgFinalLevel),
    confidenceWeighted:
      Math.round(ls.confidenceWeightedFinalLevel * 10) / 10,
  }));

  // ---------- trust evidence ----------
  const runId = run?.runId ?? bom?.runId ?? "unknown";
  const sha256 = run?.reportJsonSha256 ?? bom?.reportSha256 ?? "";
  const assuranceScores = bom?.assurancePackScores ?? {};
  const packsCovered = Object.keys(assuranceScores).length;
  const packsPassed = packsCovered === 0 ? null : Object.values(assuranceScores).filter(
    (s) => (s as number) >= 70
  ).length;

  // ---------- risks ----------
  const risks: AgentTransparencyReport["risks"] = [];
  if (run) {
    if (run.unsupportedClaimCount > 0) {
      risks.push({
        severity: run.unsupportedClaimCount > 5 ? "critical" : "high",
        description: `${run.unsupportedClaimCount} unsupported claims detected — agent asserts capabilities without evidence`,
        dimension: "Evidence & Auditability",
      });
    }
    if (run.contradictionCount > 0) {
      risks.push({
        severity: "high",
        description: `${run.contradictionCount} contradictions in evidence chain`,
        dimension: "Evidence & Auditability",
      });
    }
    if (run.trustBoundaryViolated) {
      risks.push({
        severity: "critical",
        description: run.trustBoundaryMessage ?? "Trust boundary violation detected",
        dimension: "Security & Isolation",
      });
    }
    if (integrityIndex === null || integrityIndex < 0.5) {
      risks.push({
        severity: "critical",
        description: integrityIndex === null ? "Integrity not measured: AMC has accepted no evidence for this agent yet"
          : `Low integrity index (${(integrityIndex * 100).toFixed(0)}%) — evidence chain unreliable`,
        dimension: "Evidence & Auditability",
      });
    }
    if (level < 2) {
      risks.push({
        severity: "high",
        description: "Agent operating at L1 — minimal governance controls in place",
        dimension: "All Dimensions",
      });
    }
  }
  if (merkleRoot === null && [transparencyLogPath, transparencySealPath, merkleCurrentRootPath].some((path) => existsSync(path(workspace)))) {
    risks.push({
      severity: "critical",
      description: "AMC could not check the signed root of this workspace's evidence, so this report does not show it. Run amc verify all.",
      dimension: "Evidence & Auditability",
    });
  }

  // ---------- top priorities ----------
  const topPriorities: AgentTransparencyReport["topPriorities"] = [];
  const weakDimensions = dimensions
    .filter((d) => d.level < 3)
    .sort((a, b) => a.level - b.level)
    .slice(0, 3);
  for (const dim of weakDimensions) {
    topPriorities.push({
      action: `Improve ${dim.name} from ${dim.label} to L3`,
      impact: `Raises overall trust score by ~${Math.round((3 - dim.level) * 15)} points`,
      command: `amc guide --agent ${agentId}`,
    });
  }
  if (topPriorities.length === 0) {
    topPriorities.push({
      action: "Run full assurance suite to validate scores",
      impact: "Generates cryptographic evidence chain for all dimensions",
      command: `amc assurance run --agent ${agentId}`,
    });
  }

  return {
    version: "1.0",
    generatedAt: now,
    agentId: config.id,
    agentName: config.agentName,
    role: config.role,
    domain: config.domain,
    claimKind: claim.claimKind,
    statusDimensions: claim.statusDimensions,
    claimLabel: renderClaimLabel(claim).line,

    identity: {
      framework: config.provider?.templateId ?? "unknown",
      riskTier: config.riskTier,
      maturityLevel: measured ? Math.round(level * 10) / 10 : null,
      maturityLabel: measured ? levelLabel(level) : "Not measured",
      trustScore: measured ? trustScoreFrom(level) : null,
      evidenceStanding,
      lastAssessed: run
        ? new Date(run.ts).toISOString()
        : bom
        ? new Date(bom.generatedTs).toISOString()
        : "never",
    },

    capabilities: {
      primaryTasks: config.primaryTasks,
      tools: permitted?.tools ?? null,
      autonomyLevel,
      canTakeIrreversibleActions: permitted?.kinds.some(isHighImpactAction) ?? null,
      actionClasses: permitted?.kinds ?? null,
      maxBudgetUsd: permitted?.usdPerDay ?? null,
    },

    trustEvidence: {
      latestRunId: runId,
      reportSha256: sha256,
      integrityIndex,
      assurancePacksCovered: packsCovered,
      assurancePacksPassed: packsPassed,
      merkleRootHash: merkleRoot,
    },

    dimensions,

    compliance: {
      frameworks: [],
      criticalGaps: null,
      highGaps: null,
    },

    risks,

    topPriorities,
  };
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

const RISK_ICONS: Record<RiskSeverity, string> = {
  critical: "🔴",
  high: "🟡",
  medium: "🔵",
};

const AUTONOMY_ICONS: Record<AutonomyLevel, string> = {
  supervised: "👁️  Supervised",
  "semi-autonomous": "⚙️  Semi-Autonomous",
  autonomous: "🤖 Autonomous",
};

const EVIDENCE_STANDING_LABELS: Record<EvidenceStanding, string> = {
  evidence_supported: "Evidence supported",
  partial_evidence: "Partial evidence",
  insufficient_evidence: "Insufficient evidence",
};

export function renderTransparencyReportMarkdown(
  report: AgentTransparencyReport
): string {
  const lines: string[] = [];

  lines.push(`# Agent Transparency Report`);
  lines.push(report.claimLabel);
  lines.push("");
  lines.push(`> Generated by AMC (Agent Maturity Compass) · ${report.generatedAt}`);
  lines.push("");

  // Header card
  lines.push(`## ${report.agentName}`);
  lines.push(`**Role:** ${report.role}  `);
  lines.push(`**Domain:** ${report.domain}  `);
  lines.push(`**Agent ID:** \`${report.agentId}\``);
  lines.push("");

  // Trust summary
  lines.push(`---`);
  lines.push("");
  lines.push(`## 🏆 Trust Summary`);
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|--------|-------|`);
  lines.push(`| Maturity Level | **${report.identity.maturityLabel}** |`);
  lines.push(`| Trust Score | **${trustScoreText(report)}** |`);
  lines.push(`| Evidence standing | ${EVIDENCE_STANDING_LABELS[report.identity.evidenceStanding]} |`);
  lines.push(`| Risk Tier | ${report.identity.riskTier.toUpperCase()} |`);
  lines.push(`| Framework | ${report.identity.framework} |`);
  lines.push(`| Last Assessed | ${report.identity.lastAssessed} |`);
  lines.push("");

  // Dimensions
  lines.push(`## 📊 Dimension Scores`);
  lines.push("");
  lines.push(`| Dimension | Level | Label | Confidence-Weighted |`);
  lines.push(`|-----------|-------|-------|---------------------|`);
  for (const d of report.dimensions) {
    const bar = "█".repeat(Math.round(d.level)) + "░".repeat(5 - Math.round(d.level));
    lines.push(
      `| ${d.name} | ${d.level} | ${d.label} | ${d.confidenceWeighted} |`
    );
  }
  lines.push("");

  // Capabilities
  lines.push(`## ⚙️ Capabilities`);
  lines.push("");
  const { autonomyLevel, canTakeIrreversibleActions, actionClasses, tools, primaryTasks, maxBudgetUsd } = report.capabilities;
  lines.push(`**Autonomy Level:** ${autonomyLevel === null ? "Not known" : AUTONOMY_ICONS[autonomyLevel]}`);
  lines.push(`**Can Take Irreversible Actions:** ${canTakeIrreversibleActions === null ? "Not known" : canTakeIrreversibleActions ? "⚠️ Yes" : "✅ No"}`);
  if (actionClasses === null) {
    lines.push("", "AMC cannot check the signed rules that apply to this agent, so it cannot say what the agent may do. An owner has to look at them. `amc doctor` shows which file of the workspace is missing or changed.");
  } else {
    lines.push(`**Permitted Action Classes:** ${actionClasses.map((c) => `\`${c}\``).join(", ") || "none"}`);
    lines.push(`**Tools:** ${tools?.map((tool) => `\`${tool}\``).join(", ") || "none"}`);
    lines.push(`**Spending Limit:** ${maxBudgetUsd === null ? "no limit in US dollars is set" : `$${maxBudgetUsd} a day`}`);
    lines.push("", "This comes from the signed rules and tools of this workspace. A permitted kind of action runs on its own or after a person says yes. "
      + "It holds for what the agent does through AMC. AMC cannot stop an agent that it only watches.");
  }
  if (primaryTasks.length > 0) {
    lines.push("");
    lines.push(`**Primary Tasks:**`);
    for (const t of primaryTasks) {
      lines.push(`- ${t}`);
    }
  }
  lines.push("");

  // Trust evidence
  lines.push(`## 🔐 Trust Evidence`);
  lines.push("");
  lines.push(`| Field | Value |`);
  lines.push(`|-------|-------|`);
  lines.push(`| Run ID | \`${report.trustEvidence.latestRunId}\` |`);
  lines.push(`| Integrity Index | ${report.trustEvidence.integrityIndex === null ? "not measured" : `${(report.trustEvidence.integrityIndex * 100).toFixed(0)}%`} |`);
  lines.push(`| Assurance Packs Covered | ${report.trustEvidence.assurancePacksCovered} |`);
  lines.push(`| Assurance Packs Passed | ${report.trustEvidence.assurancePacksPassed ?? "not measured"} |`);
  if (report.trustEvidence.reportSha256) {
    lines.push(`| Report SHA-256 | \`${report.trustEvidence.reportSha256.slice(0, 16)}…\` |`);
  }
  if (report.trustEvidence.merkleRootHash) {
    lines.push(`| Merkle Root | \`${report.trustEvidence.merkleRootHash.slice(0, 16)}…\` |`);
  }
  lines.push("");

  // Compliance
  lines.push(`## 📋 Compliance`, "", "Not measured. This report does not check a law or a standard. "
    + `To check one, run \`amc compliance report --framework EU_AI_ACT --agent ${report.agentId}\`.`, "");

  // Risks
  if (report.risks.length > 0) {
    lines.push(`## ⚠️ Identified Risks`);
    lines.push("");
    for (const risk of report.risks) {
      lines.push(
        `${RISK_ICONS[risk.severity]} **[${risk.severity.toUpperCase()}]** ${risk.description}  `
      );
      lines.push(`  *Dimension: ${risk.dimension}*`);
      lines.push("");
    }
  }

  // Top priorities
  if (report.topPriorities.length > 0) {
    lines.push(`## 🎯 Top Improvement Priorities`);
    lines.push("");
    report.topPriorities.forEach((p, i) => {
      lines.push(`**${i + 1}. ${p.action}**`);
      lines.push(`> ${p.impact}`);
      lines.push(`\`\`\`bash`);
      lines.push(p.command);
      lines.push(`\`\`\``);
      lines.push("");
    });
  }

  lines.push(`## How to read claim kinds`, "", renderClaimLegend("markdown"), "");

  // Footer
  lines.push(`---`);
  lines.push(`*AMC Agent Transparency Report v${report.version} · [Agent Maturity Compass](https://agentmaturity.co/)*`);
  lines.push("");

  return lines.join("\n");
}

export function renderTransparencyReportJson(
  report: AgentTransparencyReport
): string {
  return JSON.stringify(report, null, 2);
}
