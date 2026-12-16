import { listAssurancePacks } from "../assurance/packs/index.js";
import { applicabilityLimit } from "../diagnostic/applicabilityLimits.js";
import { evaluateDiagnosticEvidenceReadiness } from "../diagnostic/evidenceReadiness.js";
import { replayableQuestionRow } from "../diagnostic/questionScoreExplainability.js";
import { getQuestionSet } from "../diagnostic/questionSets.js";
import { listTrustedRuns } from "../governor/runTrust.js";
import { openLedger } from "../ledger/ledger.js";
import type { DiagnosticQuestion, DiagnosticReport } from "../types.js";
import { referenceCeiling, referenceCeilingLine } from "./gradeReach.js";
import { REGRESSION_GATE } from "./grades.js";
import { questionObservation } from "./questionObservations.js";

interface Request {
  workspace: string;
  agentId: string;
  runId?: string;
  questionSet?: string;
  baselineSha256?: string;
  failedChecks: boolean;
}

type Levels = Map<string, number>;
type Observation = ReturnType<typeof questionObservation>;

/** This check compares levels, never grades. Keep the evidence limit explicit
 * and refuse a drop in readiness even if every measured level is unchanged. */
function readinessRank(report: DiagnosticReport): number {
  const readiness = evaluateDiagnosticEvidenceReadiness(report);
  if (report.evidenceReadiness?.status !== readiness.status) return 0;
  if (readiness.status === "READY") return 3;
  if (readiness.status === "LIMITED") return 2;
  return readiness.status === "INSUFFICIENT_EVIDENCE" && readiness.reasonCodes.length === 1
    && readiness.reasonCodes[0] === "LOW_INTEGRITY" ? 1 : 0;
}

function observedLevels(report: DiagnosticReport, questions: readonly DiagnosticQuestion[], observed: Observation): Levels | null {
  const scope = report.questionApplicability;
  const explanation = report.questionExplainability;
  if (report.status !== "VALID" || !report.verificationPassed || report.ledgerUnpinnedOnly || report.trustBoundaryViolated
    || report.invalidReceiptsCount !== 0 || !readinessRank(report)
    || !report.methodology?.hash || !report.targetProfileId
    || !scope || !["answered", "not_answered"].includes(scope.status)
    || !explanation || explanation.runId !== report.runId || explanation.agentId !== report.agentId
    || report.questionSet?.questionCount !== questions.length) return null;
  const excluded = new Set(scope.notApplicable.map(row => row.questionId));
  const ids = new Set(questions.map(q => q.id));
  if (excluded.size !== scope.notApplicable.length || [...excluded].some(id => !ids.has(id))
    || (scope.status === "not_answered" && excluded.size)
    || applicabilityLimit(questions, Object.fromEntries([...excluded].map(id => [id, "excluded"])))) return null;
  const scores = new Map(report.questionScores.map(q => [q.questionId, q]));
  const sources = new Map(explanation.rows.map(q => [q.questionId, q]));
  if (scores.size !== report.questionScores.length || sources.size !== explanation.rows.length
    || [...scores.keys(), ...sources.keys()].some(id => !ids.has(id))) return null;
  const levels: Levels = new Map();
  for (const { id } of questions) {
    if (excluded.has(id)) continue;
    const q = scores.get(id), row = sources.get(id);
    if (!q || !row || q.finalLevel !== row.finalLevel || !Number.isInteger(q.finalLevel) || q.finalLevel < 0
      || q.finalLevel > 5 || !(q.supportedMaxLevel >= q.finalLevel)) return null;
    if (q.finalLevel > 0 && (!replayableQuestionRow(row)
      || !row.signedEvidenceRefs.some(ref => q.evidenceEventIds.includes(ref.evidenceId)
        && row.acceptedEvidenceIds.includes(ref.evidenceId) && observed(ref, report.windowEndTs)))) return null;
    // Keep zeros so an observed question vanishing from the window still fails.
    levels.set(id, q.finalLevel);
  }
  return levels;
}

/** Preserve each question's high water mark across retries unless the owner
 * pins a specific reviewed report. Exclusions must agree, including unmeasured IDs. */
function compare(input: Request, history: DiagnosticReport[], questions: readonly DiagnosticQuestion[], observed: Observation) {
  const [current, ...prior] = history;
  if (!current || current.runId !== input.runId || current.agentId !== input.agentId
    || !current.questionSet?.version || prior.some(r => r.agentId !== input.agentId || !(r.ts < current.ts)))
    return { passed: false, reason: "The current assessment or its signed history cannot be verified." };
  const levels = observedLevels(current, questions, observed);
  const assessment = { currentSha256: current.reportJsonSha256, evidenceStatus: current.evidenceReadiness?.status };
  if (!levels) return { ...assessment, passed: false,
    reason: "A verified assessment needs accepted observations for this agent on every question above L0." };
  const measured = [...levels.values()].filter(level => level > 0).length;
  const coverage = { ...assessment, applicable: levels.size, measured, unmeasured: levels.size - measured };
  const best: Levels = new Map();
  let baselines = 0, readiness = 0;
  for (const report of prior) {
    if (input.baselineSha256 && input.baselineSha256 !== report.reportJsonSha256) continue;
    if (report.questionSet?.version !== current.questionSet.version || report.methodology?.hash !== current.methodology?.hash
      || report.targetProfileId !== current.targetProfileId
      || report.windowEndTs - report.windowStartTs !== current.windowEndTs - current.windowStartTs) continue;
    const earlier = observedLevels(report, questions, observed);
    if (!earlier || ![...earlier.values()].some(level => level > 0)) continue;
    if (earlier.size !== levels.size || [...earlier.keys()].some(id => !levels.has(id))) return { ...coverage, passed: false,
      reason: "The applicable questions changed. Review the scope and pin a comparable baseline with --baseline-sha256." };
    baselines++;
    readiness = Math.max(readiness, readinessRank(report));
    for (const [id, level] of earlier) if (level > 0) best.set(id, Math.max(best.get(id) ?? 0, level));
  }
  if (!baselines) return { ...coverage, passed: false, reason: !measured
    ? "This assessment needs at least one question with accepted observations above L0."
    : "A comparable signed baseline is unavailable. Review a prior amc run --score-only --json result for this agent, target, method, scope and window." };
  const comparedIds = [...best.keys()].sort();
  const losses = comparedIds.filter(id => best.get(id)! > levels.get(id)!)
    .map(id => ({ id, previous: best.get(id)!, level: levels.get(id)! }));
  const readinessFell = readinessRank(current) < readiness;
  const count = best.size === levels.size ? `${levels.size} applicable questions out of ${questions.length}`
    : `${best.size} previously measured of ${levels.size} applicable questions`;
  const summary = `Compared ${count} with ${baselines} signed ${baselines === 1 ? "assessment" : "assessments"}.`;
  const result = losses.length ? `Levels fell for ${losses.map(q => q.id).join(", ")}.` : "No question lost a level.";
  return { ...coverage, compared: best.size, comparedIds, baselines, losses, readinessFell,
    passed: measured > 0 && !losses.length && !readinessFell,
    reason: `${summary} ${result}${readinessFell ? " Evidence readiness declined." : ""}` };
}

export function diagnosticRegression(input: Request) {
  const mode = { mode: REGRESSION_GATE, baselineSha256: input.baselineSha256 ?? null };
  try {
    const history = input.failedChecks ? [] : listTrustedRuns(input.workspace, input.agentId);
    const bank = getQuestionSet({ version: history[0]?.questionSet?.version ?? input.questionSet });
    const reference = { ...mode, questions: bank.questions.length, ceiling: referenceCeiling(bank.questions, listAssurancePacks()) };
    if (input.failedChecks) return { ...reference, passed: false, reason: "A required check failed or the assessment is incomplete." };
    const ledger = openLedger(input.workspace, { readonly: true });
    try {
      return { ...reference, ...compare(input, history, bank.questions, questionObservation(input.workspace, ledger, input.agentId)) };
    } finally { ledger.close(); }
  } catch {
    const bank = getQuestionSet({ version: input.questionSet });
    return { ...mode, questions: bank.questions.length, ceiling: referenceCeiling(bank.questions, listAssurancePacks()),
      passed: false, reason: "AMC could not verify this agent's assessment history. Check the monitor key, ledger and report signatures." };
  }
}

export function renderRegression(gate: ReturnType<typeof diagnosticRegression>, ci: boolean, showCeiling: boolean) {
  const prefix = ci ? `::${gate.passed ? "notice" : "error"} title=AMC Question Regression::` : "";
  const lines = [prefix + (gate.passed ? "Passed. " : "Blocked. ") + gate.reason];
  if ("applicable" in gate) lines.push(`This run measured ${gate.measured} of ${gate.applicable} applicable questions. ${gate.unmeasured} remain at L0.`);
  if ("comparedIds" in gate && gate.compared < gate.applicable) lines.push("Compared " + gate.comparedIds.join(", "));
  if ("evidenceStatus" in gate && gate.evidenceStatus !== "READY")
    lines.push((ci ? "::warning title=AMC Evidence::" : "") + `Evidence status is ${gate.evidenceStatus}. Use this comparison for internal review only.`);
  lines.push("This checks recorded levels. Two runs can reuse evidence. The check cannot establish safety or compliance.");
  if ("currentSha256" in gate) lines.push("Assessment SHA-256 " + gate.currentSha256);
  if (showCeiling) lines.push(referenceCeilingLine(gate.ceiling, ci));
  return lines.join("\n");
}
