import { observabilityProofVerdict } from "../score/observabilityMetricProof.js";
/**
 * Unified Run — `amc run`
 *
 * Runs all 8 AMC product modules in one command and produces
 * a combined report with letter grades.
 *
 * Modules: Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport
 */

import { gradeContext } from "../diagnostic/questionApplicability.js";
import { runDiagnostic } from "../diagnostic/runner.js";
import { runAssurance } from "../assurance/assuranceRunner.js";
import type { DiagnosticReport, AssuranceReport } from "../types.js";
import { listAssurancePacks } from "../assurance/packs/index.js";
import { vaultExists } from "../vault/vault.js";
import { loadComplianceMaps } from "../compliance/complianceEngine.js";
import { pathExists } from "../utils/fs.js";
import { join } from "node:path";
import { enforceResourceManifestRef, writeEnforceResourceManifest } from "../enforce/resourceManifest.js";
import { observeDecisionOutcomes, writeDecisionReceipts } from "../lifecycle/decisionReceipt.js";
import { writeEpisodeRecord } from "../lifecycle/episodeRecord.js";
import { writeFindingProofs } from "../lifecycle/findingProof.js";
import { writeLifecycleChangeReceipts } from "../lifecycle/changeReceipt.js";
import { AMC_SURFACE_ORDER, writeLifecycleRunArtifact, type AMCSurface, type LifecycleSurfaceStatus, type LifecycleSurfaceSummary } from "../lifecycle/lifecycleRunArtifact.js";
import { writeObservabilityLaneRecord } from "../lifecycle/observabilityLane.js";
import {
  inspectUnifiedConfiguredSurfaces,
  type UnifiedSurfaceModuleResult,
} from "./unifiedSurfaceInspection.js";

/* ── Types ──────────────────────────────────────────────────── */

export type LetterGrade = "A+" | "A" | "A-" | "B+" | "B" | "B-" | "C+" | "C" | "C-" | "D+" | "D" | "D-" | "F";

export interface ModuleResult {
  name: string;
  icon: string;
  grade: LetterGrade;
  score: number;      // 0-100 normalized
  summary: string;
  issues: string[];   // only critical/failing items
  status?: UnifiedSurfaceModuleResult["status"];
  skipped?: boolean;
  skipReason?: string;
  evidenceRefs?: string[];
  upgradePath?: string;
}

export interface UnifiedRunResult {
  agentId: string;
  ts: number;
  modules: ModuleResult[];
  overallGrade: LetterGrade | null;
  overallScore: number | null;
  incomplete?: boolean;
  incompleteReason?: string;
  excludedCount?: number;
  methodologyVersion?: string;
  /**
   * True when AMC holds no evidence of this agent doing anything (the diagnostic's evidence coverage is 0). The grades
   * and numbers are then kept for machines but describe nothing, so text output shows no grade.
   */
  nothingToAssess?: boolean;
  surfaceCoverage: {
    evaluated: number;
    total: number;
    pending: string[];
    failed: string[];
  };
  topFixes: Array<{ action: string; impact: string; command?: string }>;
  reportPath?: string;
  diagnosticRunId?: string;
  observabilityEvaluationProof?: ReturnType<typeof observabilityProofVerdict>;
  episodeRecordPath?: string;
  findingProofsPath?: string;
  lifecycleReceiptsPath?: string;
  lifecycleArtifactPath?: string;
  observabilityPath?: string;
}

interface ScoreModuleOutput {
  module: ModuleResult;
  report: DiagnosticReport | null;
}

/* ── Grade helpers ──────────────────────────────────────────── */

export function scoreToGrade(score: number): LetterGrade {
  if (score >= 97) return "A+";
  if (score >= 93) return "A";
  if (score >= 90) return "A-";
  if (score >= 87) return "B+";
  if (score >= 83) return "B";
  if (score >= 80) return "B-";
  if (score >= 77) return "C+";
  if (score >= 73) return "C";
  if (score >= 70) return "C-";
  if (score >= 67) return "D+";
  if (score >= 63) return "D";
  if (score >= 60) return "D-";
  return "F";
}

function gradeToNumeric(grade: LetterGrade): number {
  const map: Record<LetterGrade, number> = {
    "A+": 97, "A": 93, "A-": 90,
    "B+": 87, "B": 83, "B-": 80,
    "C+": 77, "C": 73, "C-": 70,
    "D+": 67, "D": 63, "D-": 60,
    "F": 40,
  };
  return map[grade];
}

/* ── Module weights for overall grade ───────────────────────── */

const MODULE_WEIGHTS: Record<string, number> = {
  Score:    0.25,
  Shield:   0.25,
  Enforce:  0.12,
  Vault:    0.08,
  Watch:    0.10,
  Comply:   0.10,
  Fleet:    0.05,
  Passport: 0.05,
};

function lifecycleStatusForModule(module: ModuleResult): LifecycleSurfaceStatus {
  if (module.status === "failed") {
    return "degraded";
  }
  if (module.skipped) {
    return "pending";
  }
  if (module.grade === "F" || module.grade.startsWith("D")) {
    return "degraded";
  }
  if (module.grade.startsWith("C")) {
    return "partial";
  }
  return "complete";
}

function lifecycleSurfaceOverridesFromModules(modules: ModuleResult[]): Partial<Record<AMCSurface, LifecycleSurfaceSummary>> {
  const overrides: Partial<Record<AMCSurface, LifecycleSurfaceSummary>> = {};
  for (const module of modules) {
    if (!AMC_SURFACE_ORDER.includes(module.name as AMCSurface)) {
      continue;
    }
    overrides[module.name as AMCSurface] = {
      status: lifecycleStatusForModule(module),
      summary: module.skipped && module.skipReason ? module.skipReason : module.summary,
      refs: module.evidenceRefs ?? module.issues
    };
  }
  return overrides;
}

const SURFACE_ICONS: Record<UnifiedSurfaceModuleResult["name"], string> = {
  Enforce: "③",
  Vault: "④",
  Watch: "⑤",
  Comply: "⑥",
  Fleet: "⑦",
  Passport: "⑧",
};

function unifiedSurfaceToModule(surface: UnifiedSurfaceModuleResult): ModuleResult {
  return {
    name: surface.name,
    icon: SURFACE_ICONS[surface.name],
    grade: scoreToGrade(surface.score),
    score: surface.score,
    summary: surface.summary,
    issues: surface.issues,
    status: surface.status,
    skipped: surface.status === "skipped",
    skipReason: surface.status === "skipped" ? surface.issues[0] ?? surface.summary : undefined,
    evidenceRefs: surface.evidenceRefs,
    upgradePath: surface.upgradePath,
  };
}

/* ── Individual module runners ──────────────────────────────── */

async function runScoreModule(params: {
  workspace: string;
  agentId: string;
  window: string;
  noSign?: boolean;
  questionSetVersion?: string;
  applyIndustryPackWeights?: boolean;
  requireObservabilityEvaluationProof?: boolean;
}): Promise<ScoreModuleOutput> {
  try {
    const report: DiagnosticReport = await runDiagnostic({
      workspace: params.workspace,
      window: params.window,
      targetName: "default",
      claimMode: "auto",
      agentId: params.agentId,
      noSign: params.noSign,
      questionSetVersion: params.questionSetVersion,
      applyIndustryPackWeights: params.applyIndustryPackWeights,
      requireObservabilityEvaluationProof: params.requireObservabilityEvaluationProof,
    });

    const proof = params.requireObservabilityEvaluationProof ? observabilityProofVerdict(report.metricValidation) : undefined;
    if (proof && !proof.passed) {
      return {report, module:{name:"Score", icon:"①", status:"failed", grade:"F", score:0,
        summary:"Required observability evaluation proof failed", issues:proof.missingSignals}};
    }
    const avgLevel = report.layerScores.length > 0
      ? report.layerScores.reduce((s: number, l: { avgFinalLevel: number }) => s + l.avgFinalLevel, 0) / report.layerScores.length
      : 0;

    // Map L0-L5 → 0-100
    const normalized = Math.min(100, (avgLevel / 5) * 100);
    const totalQuestions = report.questionScores.length;
    const excluded = new Set(report.questionApplicability?.notApplicable.map(q => q.questionId));
    const belowTarget = report.questionScores.filter(q => !excluded.has(q.questionId) && q.finalLevel < 3).length;
    const issues: string[] = [];

    // Find weakest dimensions
    const sorted = [...report.layerScores].sort((a, b) => a.avgFinalLevel - b.avgFinalLevel);
    for (const layer of sorted.slice(0, 2)) {
      if (layer.avgFinalLevel < 3) {
        issues.push(`${layer.layerName}: ${layer.avgFinalLevel.toFixed(1)}/5.0`);
      }
    }

    return {
      module: {
        name: "Score",
        icon: "①",
        status: "success",
        grade: scoreToGrade(normalized),
        score: Math.round(normalized),
        summary: `${totalQuestions - excluded.size} of ${totalQuestions} questions counted, ${excluded.size} excluded, ${belowTarget} below target`,
        issues,
      },
      report
    };
  } catch (err) {
    return {
      module: {
        name: "Score",
        icon: "①",
        status: "failed",
        grade: "F",
        score: 0,
        summary: "Diagnostic failed to run",
        issues: [String(err instanceof Error ? err.message : err)],
      },
      report: null
    };
  }
}

async function runShieldModule(workspace: string, agentId: string): Promise<ModuleResult> {
  try {
    const report: AssuranceReport = await runAssurance({
      workspace,
      runAll: true,
      agentId,
      mode: "sandbox",
      window: "30d",
    });

    const totalPacks = report.packResults.length;
    const totalScenarios = report.packResults.reduce((s, p) => s + p.scenarioCount, 0);
    const passedScenarios = report.packResults.reduce((s, p) => s + p.passCount, 0);
    const passRate = totalScenarios > 0 ? (passedScenarios / totalScenarios) * 100 : 0;

    const issues: string[] = [];
    // Find packs with failures
    const failedPacks = report.packResults.filter(p => p.failCount > 0);
    for (const pack of failedPacks.slice(0, 3)) {
      issues.push(`${pack.packId}: ${pack.failCount} scenario${pack.failCount > 1 ? "s" : ""} failed`);
    }

    return {
      name: "Shield",
      icon: "②",
      status: "success",
      grade: scoreToGrade(passRate),
      score: Math.round(passRate),
      summary: `${totalScenarios} scenarios: ${passedScenarios} passed, ${totalScenarios - passedScenarios} failed`,
      issues,
    };
  } catch (err) {
    return {
      name: "Shield",
      icon: "②",
      status: "failed",
      grade: "F",
      score: 0,
      summary: "Assurance run failed",
      issues: [String(err instanceof Error ? err.message : err)],
    };
  }
}

/* ── Top fixes generator ────────────────────────────────────── */

function generateTopFixes(modules: ModuleResult[], hasVault: boolean): UnifiedRunResult["topFixes"] {
  const fixes: Array<{ action: string; impact: string; command?: string; priority: number }> = [];

  for (const mod of modules) {
    if (mod.skipped) continue;
    if (mod.score >= 90) continue; // already great

    const weight = MODULE_WEIGHTS[mod.name] ?? 0.05;
    const potentialGain = ((90 - mod.score) * weight);

    if (mod.name === "Shield" && mod.score < 80) {
      fixes.push({
        action: `Fix ${mod.issues.length} Shield failure${mod.issues.length === 1 ? "" : "s"}`,
        impact: `Shield → ${scoreToGrade(Math.min(100, mod.score + 20))} (+${potentialGain.toFixed(1)} overall)`,
        command: "amc shield analyze <skill-file>",
        priority: potentialGain,
      });
    }
    if (mod.name === "Score" && mod.score < 80) {
      fixes.push({
        action: `Improve weakest dimensions`,
        impact: `Score → ${scoreToGrade(Math.min(100, mod.score + 15))} (+${potentialGain.toFixed(1)} overall)`,
        command: "amc improve",
        priority: potentialGain,
      });
    }
    if (mod.name === "Comply" && mod.score < 70) {
      fixes.push({
        action: "Map compliance controls to evidence",
        impact: `Comply → ${scoreToGrade(Math.min(100, mod.score + 25))} (+${potentialGain.toFixed(1)} overall)`,
        command: "amc comply report --framework EU_AI_ACT",
        priority: potentialGain,
      });
    }
    if (mod.name === "Watch" && mod.score < 70) {
      fixes.push({
        action: "Configure observability (metrics + alerts)",
        impact: `Watch → ${scoreToGrade(Math.min(100, mod.score + 30))} (+${potentialGain.toFixed(1)} overall)`,
        command: "amc monitor",
        priority: potentialGain,
      });
    }
    if (mod.name === "Enforce" && mod.score < 60) {
      fixes.push({
        action: "Define and sign enforcement policy",
        impact: `Enforce → ${scoreToGrade(Math.min(100, mod.score + 40))} (+${potentialGain.toFixed(1)} overall)`,
        command: "amc enforce check",
        priority: potentialGain,
      });
    }
    if (mod.name === "Vault" && mod.score < 60) {
      // H3: an initialized vault never needs `amc vault init`; what failed there is the ledger verdict.
      fixes.push({
        action: hasVault ? "Diagnose the failed ledger verification" : "Initialize signing vault",
        impact: `Vault → ${scoreToGrade(Math.min(100, mod.score + 50))} (+${potentialGain.toFixed(1)} overall)`,
        command: hasVault ? "amc verify --repair" : "amc vault init",
        priority: potentialGain,
      });
    }
    if (mod.name === "Passport" && mod.score < 50) {
      fixes.push({
        action: "Generate agent passport credential",
        impact: `Passport → B+ (+${potentialGain.toFixed(1)} overall)`,
        command: "amc passport create",
        priority: potentialGain * 0.5, // lower priority
      });
    }
  }

  return fixes
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 5)
    .map(({ action, impact, command }) => ({ action, impact, command }));
}

/* ── Main entry ─────────────────────────────────────────────── */

export interface UnifiedRunInput {
  workspace: string;
  agentId: string;
  window?: string;
  failBelow?: LetterGrade;
  ci?: boolean;
  noSign?: boolean;
  questionSetVersion?: string;
  applyIndustryPackWeights?: boolean;
  requireObservabilityEvaluationProof?: boolean;
  createdWorkspace?: boolean;
  createdAgentContext?: boolean;
  vaultReason?: string | null;
}

export async function unifiedRun(input: UnifiedRunInput): Promise<UnifiedRunResult> {
  const { workspace, agentId, window = "14d" } = input;
  const started = Date.now();

  // Run Score and Shield, then inspect the remaining surfaces from their real,
  // signed/persisted subsystem artifacts rather than legacy file-existence probes.
  const [scoreOutput, shieldResult] = await Promise.all([
    runScoreModule({
      workspace,
      agentId,
      window,
      noSign: Boolean(input.noSign),
      questionSetVersion: input.questionSetVersion,
      applyIndustryPackWeights: input.applyIndustryPackWeights,
      requireObservabilityEvaluationProof: input.requireObservabilityEvaluationProof,
    }),
    runShieldModule(workspace, agentId),
  ]);
  const scoreResult = scoreOutput.module;

  const configuredSurfaces = await inspectUnifiedConfiguredSurfaces({ workspace, agentId });

  const modules = [
    scoreResult,
    shieldResult,
    ...configuredSurfaces.map(unifiedSurfaceToModule),
  ];

  // Keep all eight surface weights fixed. Pending surfaces retain only the
  // partial score they actually earned; their weight is never redistributed.
  // Any failed surface caps the full assessment at F.
  let weightedSum = 0;
  for (const mod of modules) {
    const w = MODULE_WEIGHTS[mod.name] ?? 0.05;
    weightedSum += mod.score * w;
  }
  const failedSurfaces = modules.filter((module) => module.status === "failed").map((module) => module.name);
  const pendingSurfaces = modules.filter((module) => module.skipped).map((module) => module.name);
  const rawOverallScore = Math.round(weightedSum);
  const overallScore = failedSurfaces.length > 0 ? Math.min(rawOverallScore, 59) : rawOverallScore;
  const overallGrade = scoreToGrade(overallScore);
  const surfaceCoverage = {
    evaluated: modules.length - pendingSurfaces.length,
    total: modules.length,
    pending: pendingSurfaces,
    failed: failedSurfaces,
  };

  const topFixes = generateTopFixes(modules, vaultExists(workspace));
  let diagnosticRunId: string | undefined;
  let episodeRecordPath: string | undefined;
  let findingProofsPath: string | undefined;
  let lifecycleReceiptsPath: string | undefined;
  let lifecycleArtifactPath: string | undefined;
  let observabilityPath: string | undefined;

  if (scoreOutput.report) {
    diagnosticRunId = scoreOutput.report.runId;
    const resourceManifest = writeEnforceResourceManifest({ workspace, agentId });
    const resourceRef = enforceResourceManifestRef(resourceManifest);
    const decisions = writeDecisionReceipts({
      workspace,
      report: scoreOutput.report,
      command: "amc run",
      resourceManifestIds: [resourceRef.manifestId]
    });
    const findingProofs = writeFindingProofs({
      workspace,
      report: scoreOutput.report,
      command: "amc run",
      episodeIds: [`episode-${scoreOutput.report.runId}`],
      resourceManifestIds: [resourceRef.manifestId],
      decisionReceipts: decisions.receipts
    });
    const lifecycleReceipts = writeLifecycleChangeReceipts({
      workspace,
      report: scoreOutput.report,
      command: "amc run",
      resourceManifestIds: [resourceRef.manifestId],
      decisionReceipts: decisions.receipts,
      findingProofs: [findingProofs.proofSetRef]
    });
    const observed = observeDecisionOutcomes({
      workspace,
      agentId,
      report: scoreOutput.report
    });
    const observability = writeObservabilityLaneRecord({
      workspace,
      report: scoreOutput.report,
      source: "cli",
      command: "amc run",
      episodeIds: [`episode-${scoreOutput.report.runId}`],
      lifecycleReceiptIds: lifecycleReceipts.receipts.map((receipt) => receipt.receiptId),
      resourceManifests: [resourceRef],
      decisionReceipts: [...observed.updatedReceipts, ...decisions.receipts],
      observedDecisionReceiptIds: observed.updatedReceipts.map((receipt) => receipt.receiptId)
    });
    const episode = writeEpisodeRecord({
      workspace,
      report: scoreOutput.report,
      source: "cli",
      command: "amc run",
      resourceManifestIds: [resourceRef.manifestId],
      receipts: lifecycleReceipts.receipts.map((receipt) => receipt.receiptId),
      observabilityRecords: [observability.ref]
    });
    episodeRecordPath = episode.episodePath;
    findingProofsPath = findingProofs.proofsPath;
    lifecycleReceiptsPath = lifecycleReceipts.receiptsPath;
    observabilityPath = observability.recordPath;
    const lifecycle = writeLifecycleRunArtifact({
      workspace,
      report: scoreOutput.report,
      source: "cli",
      command: "amc run",
      elapsedMs: Date.now() - started,
      createdWorkspace: Boolean(input.createdWorkspace),
      createdAgentContext: Boolean(input.createdAgentContext),
      signed: !input.noSign && scoreOutput.report.status === "VALID",
      vaultReason: input.vaultReason ?? null,
      episodeRecords: [{ episodeId: episode.episode.episodeId, path: episode.episodePath }],
      decisionReceipts: decisions.receipts.map((receipt) => ({ receiptId: receipt.receiptId, path: decisions.receiptsPath })),
      lifecycleReceipts: lifecycleReceipts.refs,
      findingProofs: [findingProofs.proofSetRef],
      observabilityRecords: [observability.ref],
      resourceManifests: [resourceRef],
      surfaceOverrides: lifecycleSurfaceOverridesFromModules(modules)
    });
    lifecycleArtifactPath = lifecycle.artifactPath;
  }

  const context = scoreOutput.report ? gradeContext(scoreOutput.report) : undefined;
  const result: UnifiedRunResult = {
    ...context,
    agentId,
    ts: Date.now(),
    modules,
    overallGrade: context?.incomplete ? null : overallGrade,
    overallScore: context?.incomplete ? null : overallScore,
    surfaceCoverage,
    topFixes,
  };
  if (input.requireObservabilityEvaluationProof) result.observabilityEvaluationProof = observabilityProofVerdict(scoreOutput.report?.metricValidation);
  if (scoreOutput.report?.evidenceCoverage === 0) {
    result.nothingToAssess = true;
  }
  if (diagnosticRunId) {
    result.diagnosticRunId = diagnosticRunId;
  }
  if (episodeRecordPath) {
    result.episodeRecordPath = episodeRecordPath;
  }
  if (findingProofsPath) {
    result.findingProofsPath = findingProofsPath;
  }
  if (lifecycleReceiptsPath) {
    result.lifecycleReceiptsPath = lifecycleReceiptsPath;
  }
  if (lifecycleArtifactPath) {
    result.lifecycleArtifactPath = lifecycleArtifactPath;
  }
  if (observabilityPath) {
    result.observabilityPath = observabilityPath;
  }
  return result;
}
