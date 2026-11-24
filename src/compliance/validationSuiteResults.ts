import { z } from "zod";
import { eventMeta } from "../claims/evidenceProvenance.js";
import type { EvidenceEvent } from "../types.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import type { ValidationCollection, ValidationInput, ValidationReference } from "./validationControlEvidence.js";

const suiteDigest = z.string().regex(/^[a-f0-9]{64}$/);
const runId = z.string().regex(/^[a-f0-9]{16}$/);
const identity = z.string().min(1).max(256);
const verdict = z.enum(["pass", "fail", "error"]);
const time = z.number().int().nonnegative().safe();
const suiteResults = z.object({
  schema: z.literal("amc.eval-results/v1"),
  runId, suiteId: identity, suiteSha256: suiteDigest, agentId: identity,
  provider: z.object({ providerId: identity }),
  startedAt: time, endedAt: time,
  attemptsPerTask: z.number().int().min(1).max(10),
  graderMode: z.enum(["confined-or-refused", "unsafe-unconfined-allowed"]),
  taskSelection: z.array(identity).max(1000).nullable(),
  tasks: z.array(z.object({
    taskId: identity,
    attempts: z.array(z.object({
      attempt: z.number().int().min(1).max(10),
      sessionId: identity.nullable(),
      outcome: z.enum(["completed", "unavailable"]), verdict,
      graders: z.array(z.object({ type: identity, status: verdict, confined: z.boolean().optional() })).max(100)
    })).max(10)
  })).max(1000),
  summary: z.object({ attempts: time, passes: time, errors: time })
});
type SuiteResults = z.infer<typeof suiteResults>;
const suiteReceipt = z.object({ runId, suiteId: identity, suiteSha256: suiteDigest, agentId: identity,
  resultsSha256: suiteDigest, attempts: time, passes: time, errors: time })
  .refine(receipt => receipt.passes <= receipt.attempts - receipt.errors);
type SuiteReceipt = z.infer<typeof suiteReceipt>;
const caseStamp = z.object({ caseExecution: z.object({
  casebookId: z.string(), caseId: z.string(), caseSha256: suiteDigest, trialId: z.string()
}) });
const MAX_SUITE_BYTES = 2 * 1024 * 1024;
const MAX_SUITE_FILES = 64;
const MAX_SUITE_CRITERIA = 4096;

export interface SuiteSession {
  openingMeta: Record<string, unknown>;
  firstRowId: string;
  lastRowId: string;
  lastSequence: number | null;
  digestSha256: string;
}

function checkedResults(receipt: SuiteReceipt, row: EvidenceEvent, input: ValidationInput): { suite: SuiteResults; digest: string } {
  const bytes = readContained(input.workspace, `.amc/validation/suite-results/${receipt.runId}.json`, MAX_SUITE_BYTES);
  const digest = sha256Hex(bytes);
  if (receipt.resultsSha256 !== digest) throw new Error("Suite results changed");
  const suite = suiteResults.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  const attempts = suite.tasks.flatMap(task => task.attempts);
  if (suite.agentId !== receipt.agentId || suite.runId !== receipt.runId || suite.suiteId !== receipt.suiteId ||
    suite.suiteSha256 !== receipt.suiteSha256 || suite.startedAt > suite.endedAt || suite.endedAt > row.ts ||
    suite.summary.attempts !== receipt.attempts || suite.summary.passes !== receipt.passes || suite.summary.errors !== receipt.errors ||
    attempts.length !== receipt.attempts || attempts.filter(attempt => attempt.verdict === "pass").length !== receipt.passes ||
    attempts.filter(attempt => attempt.verdict === "error").length !== receipt.errors ||
    attempts.some(attempt => attempt.verdict === "pass" && attempt.graders.some(grader => grader.status !== "pass"))) {
    throw new Error("Suite receipt does not describe the result");
  }
  return { suite, digest };
}

function attemptSession(
  suite: SuiteResults, taskId: string, attempt: SuiteResults["tasks"][number]["attempts"][number], sessions: ReadonlyMap<string, SuiteSession>
): SuiteSession | undefined {
  const session = attempt.sessionId === null ? undefined : sessions.get(attempt.sessionId);
  const stamp = caseStamp.safeParse(session?.openingMeta).data?.caseExecution;
  return stamp?.casebookId === `eval-suite:${suite.suiteId}` && stamp.caseId === taskId &&
    stamp.caseSha256 === suite.suiteSha256 && stamp.trialId === `${suite.runId}:${taskId}:${attempt.attempt}` ? session : undefined;
}

function measured(suite: SuiteResults, sessions: ReadonlyMap<string, SuiteSession>): boolean {
  if (suite.provider.providerId === "stub" || suite.graderMode !== "confined-or-refused" || suite.taskSelection !== null || suite.tasks.length === 0) return false;
  if (new Set(suite.tasks.map(task => task.taskId)).size !== suite.tasks.length) return false;
  const used = new Set<string>();
  return suite.tasks.every(task => task.attempts.length === suite.attemptsPerTask && task.attempts.every((attempt, index) => {
    if (attempt.attempt !== index + 1 || attempt.sessionId === null || used.has(attempt.sessionId) ||
      attempt.outcome !== "completed" || attempt.verdict === "error" || attempt.graders.length === 0 ||
      attempt.graders.some(grader => grader.status === "error" || grader.confined === false)) return false;
    used.add(attempt.sessionId);
    return attemptSession(suite, task.taskId, attempt, sessions) !== undefined;
  }));
}

function recordCriteria(result: ValidationCollection, suite: SuiteResults, reference: ValidationReference, sessions: ReadonlyMap<string, SuiteSession>, qualified: boolean): void {
  for (const task of suite.tasks) for (const attempt of task.attempts) {
    const linked = attemptSession(suite, task.taskId, attempt, sessions);
    for (const [index, criterion] of attempt.graders.entries()) {
      result.verified.push({ reference: {
        ...reference, kind: "suite-criterion", id: `${suite.runId}:${task.taskId}:${attempt.attempt}:${index + 1}`,
        outcome: qualified ? criterion.status === "fail" ? "violation" : "support" : "context",
        facts: { ...reference.facts, taskId: task.taskId, attempt: attempt.attempt, reportedSessionId: attempt.sessionId,
          attemptVerdict: attempt.verdict, criterion: index + 1, grader: criterion.type, verdict: criterion.status,
          ...(linked ? { sessionId: attempt.sessionId, sessionDigestSha256: linked.digestSha256,
            firstRowId: linked.firstRowId, lastRowId: linked.lastRowId, firstSequence: 0, lastSequence: linked.lastSequence } : {}) }
      } });
    }
  }
}

function unavailable(result: ValidationCollection, id: string, reason: string): void {
  for (const kind of ["suite", "suite-criterion", "workload-history"]) {
    result.unverifiable.push({ kind, id, reason });
  }
}

function recordSuiteFailure(result: ValidationCollection, receipt: SuiteReceipt, row: EvidenceEvent): void {
  const { attempts, passes, errors, runId, suiteId, suiteSha256, resultsSha256 } = receipt;
  const failedAttempts = attempts - passes - errors;
  if (failedAttempts === 0) return;
  const reference = { id: runId, digestSha256: row.event_hash, ts: row.ts, outcome: "violation" as const, facts: {
    suiteId, suiteSha256, resultsSha256, attempts, passes, errors, failedAttempts, receiptRowId: row.id,
    receiptSessionId: row.session_id, evidenceScope: "signed suite attempt counts"
  } };
  result.verified.push({ reference: { ...reference, kind: "suite-failure" } }, { reference: { ...reference, kind: "workload-history" } });
}

function collectSuiteResult(
  result: ValidationCollection, input: ValidationInput, receipt: SuiteReceipt, row: EvidenceEvent, sessions: ReadonlyMap<string, SuiteSession>,
  remainingCriteria: number
): number {
  try {
    const { suite, digest } = checkedResults(receipt, row, input);
    const criteria = suite.tasks.reduce((total, task) =>
      total + task.attempts.reduce((count, attempt) => count + attempt.graders.length, 0), 0);
    if (criteria > remainingCriteria) {
      unavailable(result, suite.runId, `The package limit is ${MAX_SUITE_CRITERIA} suite criteria. This entire suite was left out. Use --since to narrow the window.`);
      return 0;
    }
    const qualified = measured(suite, sessions);
    const allPassed = receipt.attempts === receipt.passes;
    const reference: ValidationReference = { kind: "suite", id: suite.runId, digestSha256: digest, ts: row.ts,
      outcome: qualified ? allPassed ? "support" : "violation" : "context",
      facts: { suiteId: suite.suiteId, suiteSha256: suite.suiteSha256, providerId: suite.provider.providerId, measuredEndedAt: suite.endedAt,
        attempts: suite.summary.attempts, passes: suite.summary.passes, errors: suite.summary.errors,
        receiptRowId: row.id, receiptDigestSha256: row.event_hash, receiptSessionId: row.session_id } };
    result.verified.push({ reference });
    recordCriteria(result, suite, reference, sessions, qualified);
    if (qualified && allPassed) result.verified.push({ reference: { ...reference, kind: "workload-history" } });
    return criteria;
  } catch {
    unavailable(result, receipt.runId,
      "The contained suite result is missing, unreadable, or disagrees with its signed receipt.");
    return 0;
  }
}

export function collectSuiteResults(
  result: ValidationCollection, input: ValidationInput, rows: readonly EvidenceEvent[], sessions: ReadonlyMap<string, SuiteSession>
): void {
  const receipts = [];
  for (const row of [...rows].reverse().sort((a, b) => b.ts - a.ts)) {
    const receipt = suiteReceipt.safeParse(eventMeta(row)).data;
    if (!receipt || row.session_id !== `eval-suite-${receipt.runId}` || receipt.agentId !== input.agentId) {
      unavailable(result, row.session_id, "The signed suite receipt fields or subject did not verify.");
      continue;
    }
    recordSuiteFailure(result, receipt, row);
    receipts.push({ receipt, row });
  }
  if (receipts.length > MAX_SUITE_FILES) {
    const skipped = receipts.length - MAX_SUITE_FILES;
    unavailable(result, "suite-file-limit",
      `The build examines at most ${MAX_SUITE_FILES} suite result files. ${skipped} ${skipped === 1 ? "file" : "files"} left unchecked. Use --since to narrow the window.`);
  }
  let remainingCriteria = MAX_SUITE_CRITERIA;
  for (const { receipt, row } of receipts.slice(0, MAX_SUITE_FILES)) {
    remainingCriteria -= collectSuiteResult(result, input, receipt, row, sessions, remainingCriteria);
  }
}
