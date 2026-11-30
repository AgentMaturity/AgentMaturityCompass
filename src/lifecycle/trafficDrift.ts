import { projectNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import { projectTurnChecks } from "../agent/turnVerification.js";
import { median, quantile, wilsonInterval } from "../experiments/stats.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";
import { changeCanary, isShadowSession, PROPORTION_SIGNALS, readCanaryState, type CanaryState } from "./canaryPlan.js";
import { inMonitoringPeriod, monitoringMeta, readMonitoringEvidence, type MonitoringGap, type MonitoringScope } from "./monitoringEvidence.js";
import { sessionStartVersion } from "./monitoringProjection.js";
import { signedShadowSessionIds } from "./canaryShadow.js";
import { recordDriftReport, type RecordedDriftReport } from "./trafficDriftRecord.js";

/**
 * HP-42 traffic-level drift. Signals come only from verified, sealed session evidence (readMonitoringEvidence); no raw
 * text leaves the ledger. Each proportion compares a subject group with a reference group as a difference in proportions
 * with Newcombe's hybrid score interval built from two 95% Wilson intervals. The statistics are descriptive: turns and
 * tool calls are counted as if independent although they cluster by session, and no significance is claimed.
 */
const MIN_DENOMINATOR = 30;
const TOOL_AUDITS = new Set(["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED", "TOOL_CALL_FAILED"]);

type Ratio = readonly [number, number];
interface Tally {
  sessions: number; turns: number; toolCalls: number;
  ratios: Readonly<Record<string, Ratio>>;
  toolClasses: Readonly<Record<string, number>>;
  steps: readonly number[]; latencies: readonly number[];
}
const EMPTY: Tally = { sessions: 0, turns: 0, toolCalls: 0, ratios: {}, toolClasses: {}, steps: [], latencies: [] };

/** The turn from the signed session envelope (loop/retry rows carry it only there), else the row's own field. */
const turnOf = (row: EvidenceEvent): number | null => {
  const turn = extractEnvelope(row.meta_json)?.turn ?? monitoringMeta(row).turn;
  return Number.isSafeInteger(turn) ? turn as number : null;
};
const count = (rows: readonly EvidenceEvent[], test: (row: EvidenceEvent) => boolean): number => rows.filter(test).length;

function turnFacts(rows: readonly EvidenceEvent[]) {
  const ends = rows.filter(row => row.event_type === "turn/end");
  const startAt = new Map(rows.filter(row => row.event_type === "turn/start").map(row => [turnOf(row), row.ts]));
  const retried = new Set(rows.filter(row => row.event_type === "loop/retry").map(turnOf));
  const steps = ends.map(end => count(rows, row => row.event_type === "step/start" && turnOf(row) === turnOf(end)));
  const latencies = ends.flatMap(end => { const start = startAt.get(turnOf(end)); return start === undefined ? [] : [end.ts - start]; });
  return { turns: ends.length, errors: count(ends, row => monitoringMeta(row).reason !== "complete"),
    retried: count(ends, row => retried.has(turnOf(row))), steps, latencies };
}

function toolFacts(rows: readonly EvidenceEvent[]) {
  const audits = rows.filter(row => row.event_type === "audit" && TOOL_AUDITS.has(String(monitoringMeta(row).auditType)));
  const classes: Record<string, number> = {};
  for (const row of audits) {
    const actionClass = String(monitoringMeta(row).actionClass ?? "UNRECORDED").slice(0, 32);
    classes[actionClass] = (classes[actionClass] ?? 0) + 1;
  }
  const auditType = (row: EvidenceEvent) => monitoringMeta(row).auditType;
  return { calls: audits.length, classes, denied: count(audits, row => auditType(row) === "TOOL_CALL_DENIED"),
    failed: count(audits, row => auditType(row) === "TOOL_CALL_FAILED") };
}

/** One verified session's counts inside the period. Denominators are documented in POST_MARKET_MONITORING.md. */
function sessionTally(scope: MonitoringScope, id: string, rows: readonly EvidenceEvent[]): Tally {
  const inPeriod = rows.filter(row => inMonitoringPeriod(scope, row.ts));
  const turns = turnFacts(inPeriod), tools = toolFacts(inPeriod);
  const answers = inPeriod.filter(row => row.event_type === "approval/answer");
  const requests = count(inPeriod, row => row.event_type === "approval/request");
  const checks = projectTurnChecks(inPeriod).filter(row => row.status.startsWith("changed-and-checked"));
  const periodIds = new Set(inPeriod.map(row => row.id));
  const budgetStops = projectNativeRunDiagnostics(rows, id).filter(row => row.guidance.code === "AMC_NATIVE_BUDGET_REFUSED" && periodIds.has(row.eventId)).length;
  return { sessions: 1, turns: turns.turns, toolCalls: tools.calls, toolClasses: tools.classes, steps: turns.steps, latencies: turns.latencies,
    ratios: {
      guardDenialRate: [tools.denied, tools.calls], toolFailureRate: [tools.failed, tools.calls],
      approvalRequestRate: [Math.min(requests, tools.calls), tools.calls],
      approvalRefusalRate: [count(answers, row => monitoringMeta(row).answer !== "allow"), answers.length],
      verificationFailureRate: [checks.filter(row => row.status === "changed-and-checked-fail").length, checks.length],
      budgetStopRate: [Math.min(budgetStops, turns.turns), turns.turns],
      turnErrorRate: [turns.errors, turns.turns], retryRate: [turns.retried, turns.turns]
    } };
}

function addTally(left: Tally, right: Tally): Tally {
  const ratios = Object.fromEntries([...new Set([...Object.keys(left.ratios), ...Object.keys(right.ratios)])].map(key => {
    const [a, b] = left.ratios[key] ?? [0, 0], [c, d] = right.ratios[key] ?? [0, 0];
    return [key, [a + c, b + d] as const];
  }));
  const toolClasses = Object.fromEntries([...new Set([...Object.keys(left.toolClasses), ...Object.keys(right.toolClasses)])]
    .map(key => [key, (left.toolClasses[key] ?? 0) + (right.toolClasses[key] ?? 0)]));
  return { sessions: left.sessions + right.sessions, turns: left.turns + right.turns, toolCalls: left.toolCalls + right.toolCalls,
    ratios, toolClasses, steps: [...left.steps, ...right.steps], latencies: [...left.latencies, ...right.latencies] };
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

export interface SignalComparison {
  signal: string; status: "compared" | "insufficient-data";
  reference: Ratio; subject: Ratio; difference: number | null; lower: number | null; upper: number | null;
}

/** Subject minus reference, with Newcombe's hybrid score interval (method 10) from two 95% Wilson intervals. */
function compareProportions(signal: string, reference: Ratio, subject: Ratio): SignalComparison {
  if (reference[1] < MIN_DENOMINATOR || subject[1] < MIN_DENOMINATOR) {
    return { signal, status: "insufficient-data", reference, subject, difference: null, lower: null, upper: null };
  }
  const p0 = reference[0] / reference[1], p1 = subject[0] / subject[1];
  const w0 = wilsonInterval(reference[0], reference[1]), w1 = wilsonInterval(subject[0], subject[1]);
  const difference = p1 - p0;
  return { signal, status: "compared", reference, subject, difference: round(difference),
    lower: round(difference - Math.sqrt((p1 - w1.lower) ** 2 + (w0.upper - p0) ** 2)),
    upper: round(difference + Math.sqrt((w1.upper - p1) ** 2 + (p0 - w0.lower) ** 2)) };
}

function compareTallies(reference: Tally, subject: Tally): SignalComparison[] {
  const proportions = PROPORTION_SIGNALS.map(signal => compareProportions(signal, reference.ratios[signal] ?? [0, 0], subject.ratios[signal] ?? [0, 0]));
  const classes = [...new Set([...Object.keys(reference.toolClasses), ...Object.keys(subject.toolClasses)])].sort();
  const shares = classes.map(actionClass => compareProportions(`toolShare:${actionClass}`,
    [reference.toolClasses[actionClass] ?? 0, reference.toolCalls], [subject.toolClasses[actionClass] ?? 0, subject.toolCalls]));
  return [...proportions, ...shares];
}

/** Counts and medians only: step counts and latency are not proportions. */
function describe(tally: Tally) {
  const latency = (q: number) => tally.latencies.length === 0 ? null : Math.round(quantile(tally.latencies, q));
  return { sessions: tally.sessions, turns: tally.turns, toolCalls: tally.toolCalls,
    medianStepsPerTurn: tally.steps.length === 0 ? null : median(tally.steps), medianLatencyMs: latency(0.5), p90LatencyMs: latency(0.9) };
}

type VerifiedSession = { id: string; rows: readonly EvidenceEvent[] };

/** The whole-ledger status a drift report states when it is not clean (M2-5); the figures then cover fewer sessions. */
export const ledgerNotCleanNote = (status: string) =>
  `ledger not clean: ${status}; figures cover only sessions that verified individually under operator trust`;

async function verifiedSessions(scope: MonitoringScope, gaps: MonitoringGap[], notClean: Set<string>) {
  const evidence = await readMonitoringEvidence(scope, gaps, { wholeLedger: "reported" }); // a safety signal: see readMonitoringEvidence
  if (evidence.ledgerNotClean !== null) notClean.add(evidence.ledgerNotClean);
  // HP-42: a shadow session ran the candidate with tools denied; it is neither candidate nor baseline traffic. Only a
  // session that holds an admitted shadow row AND is named by a signed shadow link row is left out.
  const shadows = signedShadowSessionIds(scope.workspace, scope.agentId);
  return evidence.verified.filter(({ id, rows }) => !(shadows.has(id) && isShadowSession(rows)))
    .map(({ id, rows }) => ({ id, rows, version: sessionStartVersion(scope, rows).start?.versionDigest ?? null }));
}

const tallyOf = (scope: MonitoringScope, sessions: readonly VerifiedSession[]): Tally =>
  sessions.reduce((sum, { id, rows }) => addTally(sum, sessionTally(scope, id, rows)), EMPTY);

function window(scope: MonitoringScope, versionDigest: string | null) {
  return { since: scope.since, until: scope.until, versionDigest };
}

export interface DriftReport { body: Record<string, unknown>; tripped: { signal: string; difference: number; maxIncrease: number }[]; recorded: RecordedDriftReport | null }

/** Candidate (subject) against baseline (reference) over the canary's elapsed window. Records only when asked or tripped. */
export async function canaryDriftReport(workspace: string, agentId: string, record: "always" | "when-tripped", now = Date.now()) {
  const state = readCanaryState(workspace, agentId);
  if (state === null) throw new Error("This agent has no canary.");
  const { plan } = state.change;
  const scope = { workspace, agentId, since: plan.startAt, until: Math.max(plan.startAt + 1, Math.min(now, plan.endAt)) };
  const gaps: MonitoringGap[] = [], notClean = new Set<string>();
  const sessions = now <= plan.startAt ? [] : await verifiedSessions(scope, gaps, notClean);
  const subject = tallyOf(scope, sessions.filter(row => row.version === plan.candidateVersionDigest));
  const reference = tallyOf(scope, sessions.filter(row => row.version === plan.baselineVersionDigest));
  const signals = compareTallies(reference, subject);
  const ledgerNotClean = [...notClean][0] ?? null;
  const tripped = state.change.status !== "active" ? [] : [
    // Evidence that is not clean never reads as "no data": it holds the canary, named.
    ...(ledgerNotClean === null ? [] : [{ signal: `ledger-not-clean:${ledgerNotClean}`, difference: 1, maxIncrease: 0 }]),
    ...plan.stopConditions.flatMap(({ signal, maxIncrease }) => {
      const found = signals.find(row => row.signal === signal);
      return found?.difference != null && found.difference > maxIncrease ? [{ signal, difference: found.difference, maxIncrease }] : [];
    })];
  const body = { mode: "canary", planId: plan.planId, planSequence: state.sequence, subject: window(scope, plan.candidateVersionDigest),
    reference: window(scope, plan.baselineVersionDigest), statistic: "difference-in-proportions/newcombe-wilson-95",
    minimumDenominator: MIN_DENOMINATOR, describe: { subject: describe(subject), reference: describe(reference) },
    otherVersionSessions: sessions.filter(row => row.version !== plan.candidateVersionDigest && row.version !== plan.baselineVersionDigest).length,
    signals, tripped, unverifiedEntries: gaps.length, ...(ledgerNotClean === null ? {} : { ledgerNotClean, coverage: ledgerNotCleanNote(ledgerNotClean) }) };
  const recorded = record === "always" || tripped.length > 0 ? recordDriftReport(workspace, agentId, body) : null;
  const hold = recorded !== null && tripped.length > 0 ? holdOnTrip(workspace, agentId, state, recorded, tripped) : null;
  return { report: { body, tripped, recorded } satisfies DriftReport, state: hold ?? state };
}

/** The only automatic canary action: stop assigning the candidate, with the drift report that tripped it. */
function holdOnTrip(workspace: string, agentId: string, state: CanaryState, recorded: RecordedDriftReport, tripped: DriftReport["tripped"]): CanaryState {
  return changeCanary({ workspace, agentId, change: "hold", automatic: true, expectedSequence: state.sequence,
    reason: `A stop condition tripped: ${tripped.map(row => row.signal).join(", ")}.`,
    evidence: { driftReportSequence: recorded.sequence, reportSha256: recorded.reportSha256, tripped } });
}

/** The current window (subject) against a pinned reference window, optionally for one version. Always recorded. */
export async function windowDriftReport(input: { workspace: string; agentId: string; current: { since: number; until: number };
  reference: { since: number; until: number }; versionDigest: string | null }): Promise<DriftReport> {
  const { workspace, agentId, versionDigest } = input;
  if (input.reference.until > input.current.since) throw new Error("The reference window must end before the current window starts.");
  const gaps: MonitoringGap[] = [], notClean = new Set<string>();
  const pick = async (period: { since: number; until: number }) => {
    const scope = { workspace, agentId, ...period };
    const sessions = await verifiedSessions(scope, gaps, notClean);
    const selected = versionDigest === null ? sessions : sessions.filter(row => row.version === versionDigest);
    return { scope, tally: tallyOf(scope, selected), versions: [...new Set(selected.map(row => row.version ?? "unknown"))].sort() };
  };
  const current = await pick(input.current), reference = await pick(input.reference);
  const body = { mode: "window", planId: null, subject: window(current.scope, versionDigest), reference: window(reference.scope, versionDigest),
    statistic: "difference-in-proportions/newcombe-wilson-95", minimumDenominator: MIN_DENOMINATOR,
    describe: { subject: describe(current.tally), reference: describe(reference.tally) },
    versions: { subject: current.versions.slice(0, 32), reference: reference.versions.slice(0, 32) },
    signals: compareTallies(reference.tally, current.tally), tripped: [], unverifiedEntries: gaps.length,
    ...(notClean.size === 0 ? {} : { ledgerNotClean: [...notClean][0]!, coverage: ledgerNotCleanNote([...notClean][0]!) }) };
  return { body, tripped: [], recorded: recordDriftReport(workspace, agentId, body) };
}
