import { z } from "zod";
import { verifyLedgerIntegrity } from "../ledger/ledgerVerification.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { updatePolicyRowsOf } from "./updatePolicyEvidence.js";
import { manifestDigest, type AgentVersionManifest } from "./versionManifest.js";

export interface NativeUpdateSuite {
  id: string;
  sha256: string;
  result: string;
  resultSha256: string;
}

const resultSchema = z.object({
  schema: z.literal("amc.eval-results/v1"),
  agentId: z.string().min(1).max(128),
  suiteId: z.string().min(1).max(128),
  suiteSha256: z.string().regex(/^[a-f0-9]{64}$/),
  runId: z.string().min(1).max(128),
  taskSelection: z.null(),
  graderMode: z.literal("confined-or-refused"),
  attemptsPerTask: z.number().int().min(1).max(10),
  summary: z.object({
    attempts: z.number().int().min(1).max(2000),
    passes: z.number().int().min(1).max(2000),
    errors: z.literal(0)
  }),
  tasks: z.array(z.object({
    taskId: z.string().min(1).max(128),
    attempts: z.array(z.object({
      sessionId: z.string().min(1).max(128),
      attempt: z.number().int().min(1).max(10),
      outcome: z.literal("completed"),
      verdict: z.literal("pass")
    })).min(1).max(10)
  })).min(1).max(200)
});
type EvalResult = z.infer<typeof resultSchema>;
type SessionEvidence = { record: SessionRecord; rows: EvidenceEvent[] };

function sessionEvidence(workspace: string, ids: ReadonlySet<string>): Map<string, SessionEvidence> | null {
  const evidence = new Map<string, SessionEvidence>();
  let conflict = false;
  const verified = verifyLedgerIntegrity(workspace, {
    evidenceSnapshotLimits: { maxEvents: 100_000, maxSessions: 20_000, maxBytes: 128 * 1024 * 1024, maxPayloadBytes: 16 * 1024 * 1024 },
    onEvidenceSnapshot: (_backend, rows, sessions) => {
    const snapshot = new Map<string, SessionEvidence>();
    for (const record of sessions) {
      if (!ids.has(record.session_id)) continue;
      if (evidence.has(record.session_id) || snapshot.has(record.session_id)) conflict = true;
      snapshot.set(record.session_id, { record, rows: [] });
    }
    for (const row of rows) snapshot.get(row.session_id)?.rows.push(row);
    for (const [id, session] of snapshot) evidence.set(id, session);
  } });
  return verified.ok && !verified.payloadsNotEvaluated?.length && !conflict && evidence.size === ids.size ? evidence : null;
}

function isSealed(session: SessionEvidence): boolean {
  return session.record.session_seal_sig !== null && session.record.session_seal_sig !== "unsigned"
    && session.rows.at(-1)?.event_hash === session.record.session_final_event_hash;
}

function matchesRun(session: SessionEvidence, result: EvalResult, resultsSha256: string): boolean {
  if (!isSealed(session) || session.rows.length !== 1 || session.rows[0]?.event_type !== "audit") return false;
  const meta = JSON.parse(session.rows[0].meta_json) as Record<string, unknown>;
  return meta.auditType === "EVAL_SUITE_RUN" && meta.agentId === result.agentId && meta.suiteId === result.suiteId
    && meta.suiteSha256 === result.suiteSha256 && meta.runId === result.runId && meta.resultsSha256 === resultsSha256
    && meta.attempts === result.summary.attempts && meta.passes === result.summary.passes && meta.errors === 0;
}

function matchesAttempt(session: SessionEvidence, result: EvalResult, taskId: string, attempt: number, liveDigest: string): boolean {
  if (!isSealed(session) || session.rows.at(-1)?.event_type !== "session/close" || session.rows[0]?.event_type !== "session/open") return false;
  const open = JSON.parse(session.rows[0].meta_json) as { agentId?: unknown; compositionDigest?: unknown; harnessVersion?: unknown; caseExecution?: Record<string, unknown> };
  const stamp = open.caseExecution;
  if (open.agentId !== result.agentId || stamp?.v !== 1 || stamp.casebookId !== `eval-suite:${result.suiteId}`
    || stamp.caseId !== taskId || stamp.caseSha256 !== result.suiteSha256 || stamp.trialId !== `${result.runId}:${taskId}:${attempt}`) return false;
  const decisions = updatePolicyRowsOf(session.rows);
  const decision = decisions[0];
  return decisions.length === 1 && decision?.decision !== "refuse" && decision?.versionDigest === liveDigest
    && decision.agentId === result.agentId && decision.manifest?.compositionDigest === open.compositionDigest
    && decision.manifest?.harnessVersion === open.harnessVersion;
}

/** The suite's signed results bytes and each sealed attempt must independently bind this exact manifest. */
export function verifiedNativeUpdateSuite(workspace: string, live: AgentVersionManifest, suite: NativeUpdateSuite): string | null {
  try {
    const bytes = readContained(workspace, suite.result, 16 * 1024 * 1024);
    const digest = sha256Hex(bytes);
    if (digest !== suite.resultSha256) return null;
    const result = resultSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
    if (result.agentId !== live.agentId || result.suiteId !== suite.id || result.suiteSha256 !== suite.sha256
      || result.summary.attempts !== result.tasks.length * result.attemptsPerTask || result.summary.passes !== result.summary.attempts
      || new Set(result.tasks.map(task => task.taskId)).size !== result.tasks.length) return null;
    const runSession = `eval-suite-${result.runId}`;
    const ids = new Set([runSession, ...result.tasks.flatMap(task => task.attempts.map(attempt => attempt.sessionId))]);
    if (ids.size !== result.summary.attempts + 1) return null;
    const evidence = sessionEvidence(workspace, ids);
    const run = evidence?.get(runSession);
    if (evidence === null || run === undefined || !matchesRun(run, result, digest)) return null;
    const liveDigest = manifestDigest(live);
    const allAttemptsMatch = result.tasks.every(task => task.attempts.length === result.attemptsPerTask
      && task.attempts.every((attempt, index) => attempt.attempt === index + 1
        && matchesAttempt(evidence.get(attempt.sessionId)!, result, task.taskId, attempt.attempt, liveDigest)));
    return allAttemptsMatch ? digest : null;
  } catch {
    return null;
  }
}
