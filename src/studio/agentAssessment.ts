import { relative, sep } from "node:path";
import { storedRunClaim } from "../claims/claimEligibilityService.js";
import { claimFields } from "../claims/eligibility/render.js";
import { evaluateDiagnosticEvidenceReadiness } from "../diagnostic/evidenceReadiness.js";
import { scoredQuestions } from "../diagnostic/questionApplicability.js";
import { getAgentPaths } from "../fleet/paths.js";
import { latestAnchoredAssessments } from "../governor/runTrust.js";
import { verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import type { DiagnosticReport } from "../types.js";
import { containedExists } from "../utils/containedFs.js";
import { canonicalize } from "../utils/json.js";

function countedQuestions(report: DiagnosticReport) {
  if (!report.questionApplicability) return [];
  const rows = report.questionScores.map(row => ({ id: row.questionId, evidence: row.evidenceEventIds }));
  return scoredQuestions(rows, report.questionApplicability);
}

function savedDetails(report: DiagnosticReport) {
  const detail = report.questionExplainability;
  return detail?.runId === report.runId && detail.agentId === report.agentId && Array.isArray(detail.rows)
    ? detail.rows.filter(row => row && typeof row.questionId === "string" && Array.isArray(row.acceptedEvidenceIds)) : [];
}

// Only show a shortfall recorded by the evaluator. Evidence links include other
// kinds of events. Never count them as qualifying activity or infer a pass from
// a missing reason. Older and unrecognised explanations keep their title alone.
function observationGap(report: DiagnosticReport, row: ReturnType<typeof savedDetails>[number]) {
  const inputs = report.levelInputs, reasons = row.missingGateReasons;
  if (inputs?.schema !== "amc.level-inputs/v1" || !Array.isArray(inputs.reach) || !Array.isArray(reasons)
    || !reasons.every(reason => typeof reason === "string")) return;
  const reach = inputs.reach.filter(q => q?.questionId === row.questionId);
  const score = report.questionScores.find(q => q.questionId === row.questionId);
  if (reach.length !== 1 || ![2, 3, 4, 5].includes(reach[0]!.ceiling)
    || score?.supportedMaxLevel !== 1 || row.supportedMaxLevel !== 1 || row.finalLevel !== score.finalLevel) return;
  const gaps = reasons.filter(reason => reason.startsWith("failed gate 2"));
  if (gaps.length !== 1) return;
  // This is the exact counter format in diagnostic/gates.ts. Do not return raw
  // gate text or arbitrary audit identifiers to Studio.
  const match = /^failed gate 2: events=(\d+)\/(\d+), sessions=(\d+)\/(\d+), days=(\d+)\/(\d+)(?:, unmet=auditType:TOOL_CALL_(ALLOWED|DENIED))?$/.exec(gaps[0]!);
  if (!match) return;
  const events = Number(match[1]), minEvents = Number(match[2]);
  const sessions = Number(match[3]), minSessions = Number(match[4]);
  const dates = Number(match[5]), minDates = Number(match[6]);
  if (![events, minEvents, sessions, minSessions, dates, minDates].every(n => Number.isSafeInteger(n) && n > 0)) return;
  const missing = match[7] === "DENIED" ? "denied" : match[7] === "ALLOWED" ? "allowed" : undefined;
  // The runner links the first 64 matches. Above that bound, the total count
  // can exceed the links. A distinct UTC date must still be inside this run.
  const { windowStartTs, windowEndTs } = report;
  const utcDay = (ts: number) => Math.floor(ts / 86_400_000);
  if (!Number.isSafeInteger(windowStartTs) || !Number.isSafeInteger(windowEndTs) || windowStartTs >= windowEndTs
    || dates > utcDay(windowEndTs) - utcDay(windowStartTs) + 1
    || row.acceptedEvidenceIds.length > 64 || row.acceptedEvidenceIds.length < Math.min(events, 64)) return;
  if (events < sessions || events < dates || (!missing && events >= minEvents && sessions >= minSessions && dates >= minDates)) return;
  return { events, minEvents, sessions, minSessions, dates, minDates, ...(missing ? { missing } : {}) };
}

// Show titles only from the current signed explanation and only for the same evidence.
function examplesFor(report: DiagnosticReport, rows: ReturnType<typeof countedQuestions>, includeGaps = false) {
  const details = savedDetails(report);
  const byId = new Map<string, (typeof details)[number] | null>();
  for (const detail of details) byId.set(detail.questionId, byId.has(detail.questionId) ? null : detail);
  const examples = (includeGaps ? rows : rows.slice(0, 3)).flatMap(row => {
    const source = byId.get(row.id);
    if (!source?.title || typeof source.title !== "string"
      || source.acceptedEvidenceIds.length !== row.evidence.length || new Set(source.acceptedEvidenceIds).size !== row.evidence.length
      || !source.acceptedEvidenceIds.every(id => row.evidence.includes(id))) return [];
    const gap = includeGaps && observationGap(report, source);
    return [{ id: row.id, title: source.title, ...(gap ? { observationGap: gap } : {}) }];
  });
  // Lead with actionable examples, preserving the order of gains and losses.
  if (includeGaps) examples.sort((a, b) => Number(!!b.observationGap) - Number(!!a.observationGap));
  return examples.slice(0, 3);
}

// Only the recorded reach can place an old question in an area. Never substitute today's bank.
function coverageAreas(report: DiagnosticReport, included: ReturnType<typeof countedQuestions>) {
  const reach = report.levelInputs?.reach;
  if (!Array.isArray(reach) || report.layerScores.length !== 5) return;
  const layers = new Map(reach.map(row => [row.questionId, row.layerName]));
  const areas = new Map(report.layerScores.map(({ layerName }) => [layerName, { layerName, seen: 0, reported: 0, total: 0 }]));
  if (layers.size !== reach.length || areas.size !== 5) return;
  const details = savedDetails(report);
  const byId = new Map(details.map(row => [row.questionId, row]));
  if (byId.size !== details.length) return;
  for (const question of included) {
    const layer = layers.get(question.id);
    const area = layer && areas.get(layer);
    if (!area) return;
    area.total++;
    if (!question.evidence.length) continue;
    const detail = byId.get(question.id);
    const seen = detail && Array.isArray(detail.signedEvidenceRefs) && detail.signedEvidenceRefs.some(ref =>
      (ref?.trustTier === "OBSERVED" || ref?.trustTier === "OBSERVED_HARDENED")
      && question.evidence.includes(ref.evidenceId) && detail.acceptedEvidenceIds.includes(ref.evidenceId));
    if (seen) area.seen++;
    else area.reported++;
  }
  return [...areas.values()];
}

// Reconcile the signed coverage fraction with its underlying rows. Never recalculate an
// old report against the current question bank or expose event IDs and exclusion reasons.
function questionCoverage(report: DiagnosticReport, now: number, includeGaps: boolean) {
  const scope = report.questionApplicability, scores = report.questionScores;
  if (report.status !== "VALID" || !report.verificationPassed || report.trustBoundaryViolated !== false
    || report.importProvenance || report.windowEndTs > now || !scope || scope.status === "over_limit"
    || !scores?.length || scores.length !== report.questionSet?.questionCount) return;
  const ids = new Set(scores.map(row => row.questionId));
  if (ids.size !== scores.length || scope.notApplicable.some(row => !ids.has(row.questionId))) return;
  const included = countedQuestions(report);
  const total = included.length;
  if (!total || total + scope.notApplicable.length !== scores.length || !included.every(row => Array.isArray(row.evidence))) return;
  const matched = included.filter(row => row.evidence.length > 0).length;
  if (Number((matched / total).toFixed(4)) !== report.evidenceCoverage) return;
  const first = included.find(row => row.evidence.length === 0);
  const gap = first && savedDetails(report).find(row => row.questionId === first.id && !row.acceptedEvidenceIds.length);
  const examples = examplesFor(report, included.filter(row => row.evidence.length), includeGaps);
  const areas = coverageAreas(report, included);
  return { matched, total, ...(areas ? { areas } : {}), ...(examples.length ? { examples } : {}),
    ...(gap ? { gap: { id: gap.questionId, title: gap.title, hint: gap.repairHint } } : {}) };
}

// Both coverage totals have already been reconciled with their signed question rows.
// A flat total can still hide a lost match, so compare by ID, independent of row order.
function coverageChange(current: DiagnosticReport, prior: DiagnosticReport) {
  const before = new Set(countedQuestions(prior).filter(row => row.evidence.length).map(row => row.id));
  const after = countedQuestions(current);
  const gains = after.filter(row => row.evidence.length && !before.has(row.id));
  const losses = after.filter(row => !row.evidence.length && before.has(row.id));
  return { gained: gains.length, lost: losses.length, gains: examplesFor(current, gains), losses: examplesFor(current, losses) };
}

function assessment(workspace: string, report: DiagnosticReport, now: number) {
  const readiness = evaluateDiagnosticEvidenceReadiness(report);
  const claim = storedRunClaim(workspace, report, now);
  const { claimKind, statusDimensions, eligibleLevel } = claim;
  const level = readiness.claimEligible && readiness.status === "READY" && report.status === "VALID"
    && report.verificationPassed === true && report.trustBoundaryViolated === false
    && (claimKind === "observed" || claimKind === "independently_reviewed")
    && statusDimensions.result === "pass" && statusDimensions.evidence === "sufficient"
    && report.windowEndTs > report.windowStartTs && report.windowEndTs <= now
    && report.layerScores.length > 0 && report.layerScores.every(layer => Number.isFinite(layer.avgFinalLevel)
      && layer.avgFinalLevel >= 0 && layer.avgFinalLevel <= 5)
    && (!report.levelInputs || report.levelInputs.reported === eligibleLevel)
    && eligibleLevel !== null && Number.isFinite(eligibleLevel) && eligibleLevel >= 0 && eligibleLevel <= 5
    ? eligibleLevel : null;
  const withheld = level === null && readiness.claimEligible;
  return {
    runId: report.runId, ts: report.ts, windowStartTs: report.windowStartTs, windowEndTs: report.windowEndTs,
    method: report.methodology?.version, questions: report.questionSet?.version,
    // A stored diagnostic may propose a pass even when its level inputs are inconsistent.
    // Keep the canonical label unchanged where applicable. Never attach that pass to a withheld level.
    ...(level === null && statusDimensions.result === "pass" ? {} : claimFields(claim)),
    level, evidenceStatus: readiness.status, reasons: readiness.reasonCodes,
    label: withheld ? "Level withheld" : readiness.label,
    nextStep: withheld ? "Check the claim details, collect fresh observations for this agent and assess again."
      : report.trustBoundaryViolated ? "Resolve the trust boundary finding and reassess this agent." : readiness.nextStep,
    activity: report.recordedActivity, evidence: report.evidenceTierCounts,
    coverage: questionCoverage(report, now, ["READY", "INSUFFICIENT_EVIDENCE", "LIMITED"].includes(readiness.status)),
    suggestions: (level === null ? report.evidenceToCollectNext : report.prioritizedUpgradeActions)?.slice(0, 3)
  };
}

// Reach contains all active questions, including ones excluded from layer scores.
function exclusions(report: DiagnosticReport): string {
  return canonicalize((report.questionApplicability?.notApplicable ?? []).map(row => row.questionId).sort());
}

// Scope is determined by the two saved reports. Reconstructing it from today's defaults could hide a rubric change.
function sameScope(a: DiagnosticReport, b: DiagnosticReport): boolean {
  if (!Array.isArray(a.questionScores) || !Array.isArray(b.questionScores)) return false;
  const questions = new Set(a.questionScores.map(row => row.questionId));
  return a.agentId === b.agentId && a.runId !== b.runId && a.ts > b.ts
    && questions.size === a.questionScores.length && questions.size === b.questionScores.length
    && new Set(b.questionScores.map(row => row.questionId)).size === questions.size
    && b.questionScores.every(row => questions.has(row.questionId))
    && a.windowEndTs > a.windowStartTs && a.windowEndTs - a.windowStartTs === b.windowEndTs - b.windowStartTs
    && a.targetProfileId === b.targetProfileId
    && a.layerScores.length === b.layerScores.length
    && a.layerScores.every((layer, i) => !!layer.layerName && layer.layerName === b.layerScores[i]?.layerName)
    && new Set(a.layerScores.map(layer => layer.layerName)).size === a.layerScores.length
    && !!a.methodology?.hash && a.methodology.hash === b.methodology?.hash
    && a.methodology.amcVersion === b.methodology.amcVersion && a.methodology.version === b.methodology.version
    && !!a.questionSet?.version && a.questionSet.version === b.questionSet?.version
    && exclusions(a) === exclusions(b)
    && a.levelInputs?.schema === "amc.level-inputs/v1" && b.levelInputs?.schema === a.levelInputs.schema
    && a.levelInputs.reach.length > 0 && canonicalize(a.levelInputs.reach) === canonicalize(b.levelInputs.reach);
}

function compare(workspace: string, current: DiagnosticReport, prior: DiagnosticReport, latest: ReturnType<typeof assessment>, now: number) {
  const previousRunId = prior.runId;
  const previous = assessment(workspace, prior, now);
  const previousLevel = previous.level, level = latest.level;
  const comparable = sameScope(current, prior);
  // The number of questions with evidence is useful before either assessment
  // can support a level. Never include a prior level or a delta in that case.
  const counts = comparable && latest.coverage && previous.coverage && latest.coverage.total === previous.coverage.total
    && [latest, previous].every(row => ["READY", "INSUFFICIENT_EVIDENCE", "LIMITED"].includes(row.evidenceStatus))
    ? { previousMatched: previous.coverage.matched, coverageChange: coverageChange(current, prior) } : {};
  if (level === null || previousLevel === null) return { kind: "withheld", previousRunId, ...counts };
  if (!comparable) return { kind: "scope", previousRunId };
  const areas = current.layerScores.map((layer, i) => ({
    name: layer.layerName, previous: prior.layerScores[i]!.avgFinalLevel, current: layer.avgFinalLevel
  }));
  return { kind: "comparable", previousRunId, previousLevel, delta: level - previousLevel, areas, ...counts };
}

/** Workspace-only summary. Never use the unverified display history as an assessment. */
export function agentAssessmentStatus(workspace: string, agentId: string) {
  const unavailable = (state: "setup" | "empty" | "untrusted") => ({ agentId, state, latest: null, comparison: null });
  try {
    const paths = getAgentPaths(workspace, agentId);
    if (paths.agentId !== agentId) return unavailable("untrusted");
    if (!containedExists(workspace, relative(workspace, paths.contextGraph).split(sep).join("/"))) return unavailable("setup");
    const { current, prior, interrupted } = latestAnchoredAssessments(workspace, agentId);
    if (!current) return unavailable("empty");
    // A valid saved report cannot say whether the operator still trusts the live store.
    const verdict = verifyLedgerForIssuance(workspace);
    if (!verdict.ok) return verdict.notClean === "monitor-key-not-pinned"
      ? { ...unavailable("untrusted"), reason: "MONITOR_UNPINNED" } : unavailable("untrusted");
    const now = Date.now(), latest = assessment(workspace, current, now);
    const comparison = interrupted ? { kind: "unavailable" }
      : prior ? compare(workspace, current, prior, latest, now) : null;
    return { agentId, state: "reported", latest, comparison };
  } catch {
    // A missing, altered or foreign run must never reveal an older result in its place.
    return unavailable("untrusted");
  }
}
