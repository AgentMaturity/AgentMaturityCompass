import { listAssurancePacks } from "../assurance/packs/index.js";
import { applicabilityLimit } from "../diagnostic/applicabilityLimits.js";
import { getQuestionSet } from "../diagnostic/questionSets.js";
import { listTrustedRuns } from "../governor/runTrust.js";
import type { DiagnosticQuestion, DiagnosticReport } from "../types.js";
import { referenceCeiling, referenceCeilingLine } from "./gradeReach.js";
import { REGRESSION_GATE } from "./grades.js";

interface Request {
  workspace: string;
  agentId: string;
  runId?: string;
  baselineSha256?: string;
  failedChecks: boolean;
}

type Levels = Map<string, number>;

/** A recorded L1 may come from an import. Require an accepted observation for
 * every question in both runs before using either as a CI reference. */
function observedLevels(report: DiagnosticReport, questions: readonly DiagnosticQuestion[]): Levels | null {
  const scope = report.questionApplicability;
  const explanation = report.questionExplainability;
  if (report.status !== "VALID" || !report.verificationPassed || report.ledgerUnpinnedOnly || report.trustBoundaryViolated
    || report.invalidReceiptsCount !== 0 || report.evidenceReadiness?.status !== "READY"
    || !report.methodology?.hash || !report.targetProfileId
    || !scope || !["answered", "not_answered"].includes(scope.status)
    || !explanation?.replayable || explanation.runId !== report.runId || explanation.agentId !== report.agentId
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
    if (!q || !row || q.finalLevel !== row.finalLevel || !Number.isInteger(q.finalLevel) || q.finalLevel < 1
      || q.finalLevel > 5 || !(q.supportedMaxLevel >= q.finalLevel)
      || !row.signedEvidenceRefs.some(ref => (ref.trustTier === "OBSERVED" || ref.trustTier === "OBSERVED_HARDENED")
        && ref.writerSig && ref.eventHash && q.evidenceEventIds.includes(ref.evidenceId) && row.acceptedEvidenceIds.includes(ref.evidenceId))) return null;
    levels.set(id, q.finalLevel);
  }
  return levels.size ? levels : null;
}

/** Use the highest level previously demonstrated for each question. A failed
 * run followed by an identical retry must not lower the effective baseline.
 * A specifically reviewed report can instead define one fixed comparison. */
function compare(input: Request, history: DiagnosticReport[]) {
  const [current, ...prior] = history;
  const unavailable = { passed: false, reason: "The current assessment or its signed history cannot be verified." };
  if (!current || current.runId !== input.runId || current.agentId !== input.agentId
    || !current.questionSet?.version || prior.some(r => !(r.ts < current.ts))) return unavailable;
  const bank = getQuestionSet({ version: current.questionSet.version });
  const levels = observedLevels(current, bank.questions);
  const assessment = { currentSha256: current.reportJsonSha256, questions: bank.questions.length,
    ceiling: referenceCeiling(bank.questions, listAssurancePacks()) };
  if (!levels) return { ...assessment, passed: false,
    reason: "This check needs a verified assessment with accepted observations and at least L1 on every applicable question." };
  const best: Levels = new Map();
  let baselines = 0;
  for (const report of prior) {
    if (input.baselineSha256 && input.baselineSha256 !== report.reportJsonSha256) continue;
    if (report.questionSet?.version !== bank.version || report.methodology?.hash !== current.methodology?.hash
      || report.targetProfileId !== current.targetProfileId
      || report.windowEndTs - report.windowStartTs !== current.windowEndTs - current.windowStartTs) continue;
    const earlier = observedLevels(report, bank.questions);
    if (!earlier) continue;
    if (earlier.size !== levels.size || [...earlier.keys()].some(id => !levels.has(id))) return { ...assessment, passed: false,
      reason: "The applicable questions changed. Review the scope and pin a comparable baseline with --baseline-sha256." };
    baselines++;
    for (const [id, level] of earlier) best.set(id, Math.max(best.get(id) ?? 0, level));
  }
  if (!baselines) return { ...assessment, passed: false,
    reason: "A comparable signed baseline is unavailable. Review a prior amc run --score-only --json result for this agent, target, method, scope and window." };
  const losses = [...levels].flatMap(([id, level]) => best.get(id)! > level ? [{ id, previous: best.get(id)!, level }] : []);
  const summary = `Compared ${levels.size} applicable questions out of ${bank.questions.length} with ${baselines} signed ${baselines === 1 ? "assessment" : "assessments"}.`;
  return { ...assessment, compared: levels.size, baselines, losses, passed: losses.length === 0,
    reason: losses.length ? `${summary} Levels fell for ${losses.map(q => q.id).join(", ")}.` : `${summary} No question lost a level.` };
}

export function diagnosticRegression(input: Request) {
  const mode = { mode: REGRESSION_GATE, baselineSha256: input.baselineSha256 ?? null };
  if (input.failedChecks) return { ...mode, passed: false, reason: "A required check failed or the assessment is incomplete." };
  try {
    return { ...mode, ...compare(input, listTrustedRuns(input.workspace, input.agentId)) };
  } catch {
    return { ...mode, passed: false, reason: "AMC could not verify this agent's assessment history. Check the monitor key, ledger and report signatures." };
  }
}

export function renderRegression(gate: ReturnType<typeof diagnosticRegression>, ci: boolean, showCeiling: boolean) {
  const prefix = ci ? `::${gate.passed ? "notice" : "error"} title=AMC Question Regression::` : "";
  const message = prefix + (gate.passed ? "Passed. " : "Blocked. ") + gate.reason;
  const scope = "This checks recorded levels. Two runs can reuse evidence. The check cannot establish safety or compliance.";
  const lines = [message, scope];
  if ("currentSha256" in gate) lines.push("Assessment SHA-256 " + gate.currentSha256);
  if (showCeiling && "ceiling" in gate && gate.ceiling) lines.push(referenceCeilingLine(gate.ceiling, ci));
  return lines.join("\n");
}
