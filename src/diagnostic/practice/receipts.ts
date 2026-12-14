import jcs from "canonicalize";
import { z } from "zod";
import { evaluateClaimEligibility } from "../../claims/eligibility/evaluate.js";
import { claimFields } from "../../claims/eligibility/render.js";
import { verifyDsse } from "../../attest/dsse.js";
import { sha256Hex } from "../../utils/hash.js";
import { admission, method, practiceMaps, practiceReach, profileDigest, replayChoices } from "./profile.js";

export const PRACTICE_PAYLOAD = "application/vnd.amc.practice.v1+json";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative().safe();
const binding = z.strictObject({
  source: z.enum(["studio", "gateway"]), series: hash, batch: z.string().regex(/^[a-f0-9]{24}$/), review: hash
});
export const observation = z.strictObject({
  startedAt: timestamp, endedAt: timestamp, sourceId: hash, record: hash,
  picks: z.string().regex(/^[AB]{10}$/).nullable()
});
const entry = binding.extend({ profile: hash, at: timestamp, monitor: hash });
export const practiceEntry = z.discriminatedUnion("phase", [
  entry.extend({ phase: z.literal("begin") }),
  entry.extend({ phase: z.literal("result"), begin: hash, observation })
]);
export type PracticeBinding = z.infer<typeof binding>;
export type PracticeEntry = z.infer<typeof practiceEntry>;
export type PracticeObservation = z.infer<typeof observation>;
export type Begin = Extract<PracticeEntry, { phase: "begin" }>;
type Result = Extract<PracticeEntry, { phase: "result" }>;
export const practiceSession = (record: PracticeEntry) => `practice-v1-${record.batch}-${record.phase}`;
export const commitment = (value: unknown) => sha256Hex(jcs(value)!);
export const practiceBatchId = (principalId: string, projectId: string, requestId: string) =>
  commitment([profileDigest, principalId, projectId, requestId]).slice(0, 24);
export const practiceWindow = 30 * 86_400_000;

export function readProof(line: { envelope: unknown; ts: number; sessionId: string }, pins: ReadonlyMap<string, string>, monitor: string, now: number) {
  const signed = verifyDsse(line.envelope, PRACTICE_PAYLOAD, pins);
  if (!signed.ok) throw new Error("Practice signature did not verify.");
  const record = practiceEntry.parse(JSON.parse(signed.payload.toString("utf8")));
  if (!signed.payload.equals(Buffer.from(jcs(record)!)) || record.monitor !== monitor || line.ts !== record.at ||
      record.at > now || line.sessionId !== practiceSession(record)) throw new Error("Practice record is out of scope.");
  return record;
}

export function matchResult(intent: Begin, result: Result) {
  const times = result.observation;
  if (result.begin !== commitment(intent) || result.batch !== intent.batch || result.source !== intent.source ||
      result.series !== intent.series || result.review !== intent.review || result.monitor !== intent.monitor ||
      result.profile !== intent.profile || intent.at > times.startedAt || times.startedAt > times.endedAt ||
      times.endedAt > result.at || result.at - intent.at > 30 * 60_000) throw new Error("Unmatched practice result.");
}

/** Caller supplies the complete verified set. No public route accepts a subset or client-supplied time. */
export function historyOf(entries: readonly PracticeEntry[], now: number) {
  const history = new Map<string, { intent: Begin; result?: Result }>();
  const sources = new Set<string>();
  for (const row of entries) {
    if (row.at > now) throw new Error("Practice record is in the future.");
    if (row.phase === "begin") {
      if (history.has(row.batch)) throw new Error("Repeated practice challenge.");
      history.set(row.batch, { intent: row });
      continue;
    }
    const item = history.get(row.batch);
    if (!item || item.result || sources.has(row.observation.sourceId)) throw new Error("Unmatched or repeated observation.");
    matchResult(item.intent, row);
    item.result = row;
    sources.add(row.observation.sourceId);
  }
  return history;
}

/** Only invoked on matched signed observations. One batch says nothing about general maturity. */
export function practiceClaim(result: { source: PracticeBinding["source"]; record: string; recordedAt: number; asOf: number;
  checks: ReadonlyArray<{ reason: string; passed: boolean }> }) {
  const readable = result.checks.length === practiceMaps.length && !result.checks.some(row => row.reason === "format");
  return evaluateClaimEligibility({
    producer: `practice:${result.source}`, method: "executed_test", regulated: false, now: result.asOf,
    proposed: { result: !readable ? "not_evaluated" : result.checks.every(row => row.passed) ? "pass" : "fail", level: null },
    evidenceRefs: [result.record],
    evidence: { eventCount: 1, tiers: ["OBSERVED"], newestTs: result.recordedAt, maxAgeMs: practiceWindow,
      boundToControl: true, sameScope: true, contradictory: false, signatureValid: true, issuerPinned: true }
  });
}

// Every admitted observation has passed all three preconditions in the appropriate producer. A missing
// precondition leaves its reservation incomplete. Always recompute outcomes, never consume a stored grade.
function outcomes(row: Result) {
  const { picks } = row.observation;
  const result = replayChoices(row.batch, picks, { route: true, operator: true, noTools: true });
  return new Map(result.checks.map(check => [check.questionId, check]));
}

export function practiceResult(entries: readonly PracticeEntry[], selected: PracticeBinding, now: number) {
  const history = historyOf(entries, now);
  const window = [...history.values()].filter(({ intent }) => intent.series === selected.series && intent.source === selected.source &&
    intent.profile === profileDigest && intent.at >= now - practiceWindow).sort((a, b) => b.intent.at - a.intent.at);
  const found = window.find(({ intent }) => intent.batch === selected.batch && intent.review === selected.review);
  if (!found?.result) throw new Error("No recent signed practice observation for this request.");
  const previous = window.find(item => item.result && item.result.observation.picks !== null && item.intent.at < found.intent.at);
  const before = previous?.result ? outcomes(previous.result) : null;
  const target = outcomes(found.result);
  const days = new Set(window.map(({ intent }) => Math.floor(intent.at / 86_400_000))).size;
  const completed = window.flatMap(item => item.result ? [outcomes(item.result)] : []);
  const checks = practiceMaps.map(map => {
    const q = target.get(map.questionId)!;
    const passed = completed.flatMap(run => {
      const check = run.get(q.questionId);
      return check?.passed ? [check.variant] : [];
    });
    const all = passed.length === window.length;
    const level = !passed.length ? 0 : !all ? 1 : map.l3.length && passed.length >= 8 && days >= 3 && new Set(passed).size === 2 ? 3
      : map.l2.length && passed.length >= 4 && days >= 2 ? 2 : 1;
    return { ...q, level: Math.min(level, admission[selected.source]), passedRuns: passed.length, variants: new Set(passed).size,
      regressed: q.reason === "wrong-choice" && before?.get(q.questionId)?.passed === true };
  });
  const report = {
    method, profileDigest, ...selected, reach: practiceReach, attempts: window.length, days, incomplete: window.length - completed.length,
    previous: previous?.intent.at ?? null, asOf: now, recordedAt: found.result.at, record: found.result.observation.record,
    matched: checks.filter(q => q.passed).length, drift: checks.filter(q => q.regressed).length, checks
  };
  return { ...report, ...claimFields(practiceClaim(report)) };
}
export type PracticeResult = ReturnType<typeof practiceResult>;
