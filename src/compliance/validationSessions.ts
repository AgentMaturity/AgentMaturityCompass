import { realpathSync } from "node:fs";
import { verifyAgentRuns } from "../agent/runReport.js";
import { eventMeta, evidenceProducer } from "../claims/evidenceProvenance.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { verifyLedgerIntegrity } from "../ledger/ledgerVerification.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { withContainedBlobReads } from "../storage/blobs/blobStore.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { isSha256HexDigest, sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { auditTypeOf, subjectRole } from "./evidenceBinding.js";
import { captureValidationEvidenceKeys } from "./validationEvidenceKeys.js";
import { ensureValidationInputsStable, readValidationSessionRows, selectedValidationBackend, ValidationWindowLimitError } from "./validationSessionStore.js";
import { collectSuiteResults, type SuiteSession } from "./validationSuiteResults.js";
import type { ValidationCollection, ValidationInput, ValidationObservation, ValidationReference } from "./validationControlEvidence.js";

type Facts = ValidationReference["facts"];
function sessionRowReference(kind: string, row: EvidenceEvent, facts: Facts = {}): ValidationObservation {
  const seq = extractEnvelope(row.meta_json)?.seq ?? null;
  return { reference: { kind, id: row.id, digestSha256: row.event_hash, ts: row.ts,
    outcome: "support", facts: { sessionId: row.session_id, firstRowId: row.id, lastRowId: row.id, firstSequence: seq, lastSequence: seq, ...facts } } };
}

function addApprovalRows(result: ValidationCollection, rows: readonly EvidenceEvent[], input: ValidationInput): void {
  const requests = new Map<string, { row: EvidenceEvent; turn: number; step: number | null } | null>();
  const answers = new Map<string, ValidationObservation | null>();
  for (const row of rows) {
    if (row.event_type === "approval/request") {
      const request = readApprovalRequestMeta(row.meta_json);
      if (request !== null) requests.set(request.approvalId, requests.has(request.approvalId) ? null : { row, turn: request.turn, step: request.step });
    }
    if (row.event_type !== "approval/answer") continue;
    const answer = readApprovalAnswerMeta(row.meta_json);
    if (answer === null) continue;
    const request = requests.get(answer.approvalId);
    const paired = request && request.turn === answer.turn && request.step === answer.step;
    if (!paired || answers.has(answer.approvalId) || !inWindow(row, input) || answer.answer === "unavailable" || !answer.approvalRequestId) {
      answers.set(answer.approvalId, null);
      continue;
    }
    answers.set(answer.approvalId, sessionRowReference("approval", row, { firstRowId: request.row.id,
      firstSequence: extractEnvelope(request.row.meta_json)?.seq ?? null, requestDigestSha256: request.row.event_hash,
      recordedRequestId: answer.approvalRequestId, decision: answer.answer, recordedBy: answer.answeredBy,
      evidenceScope: "recorded gate interaction" }));
  }
  for (const [id, answer] of answers) {
    if (answer && requests.get(id)) result.verified.push(answer);
  }
}

const inWindow = (row: EvidenceEvent, input: ValidationInput): boolean => Number.isSafeInteger(row.ts) && row.ts >= input.since && row.ts <= input.now;

function sameScope(meta: Record<string, unknown>, workspaceId: string): boolean {
  return (meta.tenantId === undefined || meta.tenantId === null || meta.tenantId === "") &&
    (meta.workspaceId === undefined || meta.workspaceId === null || meta.workspaceId === workspaceId);
}

function belongs(row: EvidenceEvent, input: ValidationInput, workspaceId: string, opening: EvidenceEvent | undefined): boolean {
  if (row.session_id === "system" || evidenceProducer(row) !== "amc-runtime") return false;
  const meta = eventMeta(row);
  if (!sameScope(meta, workspaceId) || meta.trustTier === "SELF_REPORTED") return false;
  const envelope = extractEnvelope(row.meta_json);
  if (envelope?.synthetic === true) return false;
  if ((meta.agentId !== undefined && meta.agentId !== null) || !opening || !envelope) return subjectRole(row, input.agentId, "agent") === "positive";
  return subjectRole(opening, input.agentId, "agent") === "positive";
}

function hasSeal(record: SessionRecord | undefined, rows: EvidenceEvent[], keys: string[]): boolean {
  if (!record || !Number.isSafeInteger(record.started_ts) || record.started_ts < 0 || record.ended_ts === null ||
    !Number.isSafeInteger(record.ended_ts) || record.ended_ts < record.started_ts || !record.session_seal_sig ||
    record.session_final_event_hash === null || !isSha256HexDigest(record.session_final_event_hash)) {
    return false;
  }
  const errors: string[] = [];
  verifySessionRecords(rows, [record], keys, errors);
  return errors.length === 0;
}

function addNative(result: ValidationCollection, rows: EvidenceEvent[], input: ValidationInput, workspaceId: string): void {
  const first = rows[0]!, last = rows[rows.length - 1]!;
  if (inWindow(last, input)) {
    const facts = { firstRowId: first.id, lastRowId: last.id, firstSequence: 0,
      lastSequence: extractEnvelope(last.meta_json)?.seq ?? null, verification: "amc agent-loop verify with the evidence authority's row and seal key" };
    const ref = sessionRowReference("session-chain", last, facts);
    result.verified.push({ reference: { ...ref.reference, id: last.session_id } },
      { reference: { ...ref.reference, id: last.session_id, kind: "run-signing" } });
  }
  const ownRows = rows.filter(row => belongs(row, input, workspaceId, first));
  addApprovalRows(result, ownRows, input);
  const windowRows = ownRows.filter(row => inWindow(row, input));
  const indexed = new Map(windowRows.map(row => [row.id, row]));
  for (const harness of harnessRowsOf(windowRows)) {
    const row = indexed.get(harness.eventId)!;
    if (harness.harnessDigest === null || harness.record?.agentId !== input.agentId) {
      result.unverifiable.push({ kind: "harness-history", id: row.id, reason: "The stored harness definition, digest or agent did not verify." });
    } else {
      const { reference } = sessionRowReference("harness-history", row, { eventId: row.id, harnessDigest: harness.harnessDigest, workspaceDigest: harness.workspaceDigest });
      result.verified.push({ reference: { ...reference, id: harness.harnessDigest } });
    }
  }
}

function addAudits(result: ValidationCollection, rows: EvidenceEvent[], input: ValidationInput, workspaceId: string, opening: EvidenceEvent | undefined): void {
  for (const row of rows) {
    if (!inWindow(row, input)) continue;
    const meta = eventMeta(row);
    const own = belongs(row, input, workspaceId, opening);
    const system = row.session_id === "system" && sameScope(meta, workspaceId) &&
      (meta.agentId === undefined || meta.agentId === null || meta.agentId === input.agentId) &&
      evidenceProducer(row) === "amc-runtime" && meta.trustTier !== "SELF_REPORTED" && extractEnvelope(row.meta_json)?.synthetic !== true;
    if (!own && !system) continue;
    if (own && row.event_type === "audit" && meta.auditType === "TOOL_CALL_DENIED" && meta.denialStage === "guard") {
      result.verified.push(sessionRowReference("guard-denial", row, { toolName: stringOrNull(meta.toolName), guard: stringOrNull(meta.denialGuard) }));
    }
    if (own && row.event_type === "audit" && meta.auditType === "DRIFT_REGRESSION_DETECTED") {
      const incidentId = stringOrNull(meta.incidentId);
      result.verified.push(sessionRowReference("drift", row, { incidentId, ruleId: stringOrNull(meta.ruleId) }));
      if (incidentId !== null) result.verified.push(sessionRowReference("incident", row, { incidentId }));
    }
    if (row.event_type !== "audit" && !Array.isArray(meta.controlIds)) continue;
    const event = { ...row, payload_inline: signedInlinePayload(input.workspace, row) };
    if (auditTypeOf(event) === null && !Array.isArray(meta.controlIds)) continue;
    result.verified.push({ ...sessionRowReference("ledger-event", row), event });
  }
}

function signedInlinePayload(workspace: string, row: EvidenceEvent): string | null {
  const inline = row.canonical_payload_inline ?? row.payload_inline;
  if (inline == null) return null;
  const payload = readEventPayload(workspace, { ...row, payload_inline: inline });
  return payload.status === "ok" && sha256Hex(payload.bytes) === row.payload_sha256 ? payload.bytes.toString("utf8") : null;
}

const stringOrNull = (value: unknown): string | null => typeof value === "string" ? value : null;

function matchesNativeIdentity(
  rows: EvidenceEvent[], opening: EvidenceEvent | undefined, record: SessionRecord | undefined, input: ValidationInput, workspaceId: string
): boolean {
  const first = rows[0]!, last = rows[rows.length - 1]!;
  if (first !== opening || last.event_type !== "session/close" || record?.binary_path !== input.agentId ||
    record.runtime !== first.runtime || !belongs(first, input, workspaceId, undefined)) return false;
  const finalId = eventMeta(last).finalEventId;
  if (finalId !== undefined && finalId !== last.id) return false;
  return rows.every((row, index) => {
    const meta = eventMeta(row);
    return (index === 0 || row.event_type !== "session/open") && sameScope(meta, workspaceId) &&
      (meta.agentId === undefined || meta.agentId === null || meta.agentId === input.agentId);
  });
}

function exerciseTamperDetection(result: ValidationCollection, row: EvidenceEvent, keys: string[], now: number): void {
  const originalProblems: string[] = [], alteredProblems: string[] = [];
  verifyRowIntegrity(keys, row, originalProblems);
  if (originalProblems.length > 0) {
    result.unverifiable.push({ kind: "tamper-test", id: row.id, reason: "The unaltered input did not verify for the synthetic check." });
    return;
  }
  verifyRowIntegrity(keys, { ...row, ts: row.ts === 0 ? 1 : row.ts - 1 }, alteredProblems);
  const rejected = alteredProblems.length > 0;
  const { reference } = sessionRowReference("tamper-test", row, { synthetic: true, checkedAt: now, changedField: "timestamp",
    alteredRowRejected: rejected, evidenceScope: "synthetic in-memory check at package build" });
  result.verified.push({ reference: { ...reference, outcome: rejected ? "support" : "violation" } });
}

type Candidate = { readonly sessionId: string; readonly rows: EvidenceEvent[]; readonly opening?: EvidenceEvent; readonly record?: SessionRecord };

function checkCandidates(result: ValidationCollection, input: ValidationInput, workspaceId: string, keys: string[], nativeBackend: boolean,
  events: readonly EvidenceEvent[], records: readonly SessionRecord[]): Candidate[] {
  const byId = new Map(records.map(record => [record.session_id, record]));
  const grouped = new Map<string, EvidenceEvent[]>();
  for (const row of events) {
    const rows = grouped.get(row.session_id);
    if (rows) rows.push(row); else grouped.set(row.session_id, [row]);
  }
  const candidates: Candidate[] = [];
  for (const [sessionId, rows] of grouped) {
    const native = rows.find(row => extractEnvelope(row.meta_json) !== null);
    if (!nativeBackend && native !== undefined) continue;
    const opening = native?.event_type === "session/open" ? native : undefined;
    const subject = native !== undefined
      ? opening !== undefined && subjectRole(opening, input.agentId, "agent") === "positive"
      : rows.some(row => belongs(row, input, workspaceId, undefined));
    if (!subject && sessionId !== "system") continue;
    const record = byId.get(sessionId);
    const rowErrors: string[] = [];
    for (const row of rows) verifyRowIntegrity(keys, row, rowErrors);
    if (rowErrors.length > 0 || (sessionId !== "system" && !hasSeal(record, rows, keys)) ||
      (native !== undefined && !matchesNativeIdentity(rows, opening, record, input, workspaceId))) {
      result.unverifiable.push({ kind: "session-chain", id: sessionId, reason: "The session identity, row signatures or closing signature did not verify." });
      continue;
    }
    candidates.push({ sessionId, rows, opening, record });
  }
  return candidates;
}

function standaloneSuiteRows(candidates: readonly Candidate[], input: ValidationInput): EvidenceEvent[] {
  return candidates.flatMap(({ rows, record, opening }) => {
    const first = rows[0]!;
    const meta = eventMeta(first);
    return !opening && rows.length === 1 && record?.binary_path === "amc-eval-suite" && first.event_type === "audit" && inWindow(first, input) &&
      meta.auditType === "EVAL_SUITE_RUN" && meta.suiteSha256 === record.binary_sha256 ? [first] : [];
  });
}

async function streamEvidence(result: ValidationCollection, input: ValidationInput, backend: "sqlite" | "jsonl", nativeBackend: boolean,
  attempts: Map<string, SuiteSession>): Promise<EvidenceEvent[]> {
  const { events, records } = readValidationSessionRows(input.workspace, backend, input);
  if (!events.length) return [];
  const authority = input.validationAuthority ?? captureValidationEvidenceKeys(input.workspace);
  const keys = [authority.publicKey("ledger-row")];
  const workspaceId = workspaceIdFromDirectory(input.workspace);
  const candidates = checkCandidates(result, input, workspaceId, keys, nativeBackend, events, records);
  const nativeIds = candidates.filter(candidate => candidate.opening).map(candidate => candidate.sessionId);
  const proofs = await verifyAgentRuns(input.workspace, nativeIds, authority.ledgerTrust);
  const accepted = new Set(proofs.flatMap(proof => proof.ok && !proof.payloadsNotEvaluated?.length ? [proof.sessionId] : []));
  const suites = standaloneSuiteRows(candidates, input);
  let tamperExerciseRecorded = false;
  let operationsVerified: boolean | undefined;
  for (const { sessionId, rows, opening } of candidates) {
    const first = rows[0]!, last = rows[rows.length - 1]!;
    if (opening) {
      if (!accepted.has(sessionId)) {
        result.unverifiable.push({ kind: "session-chain", id: sessionId, reason: "The full agent run verifier did not accept this session." });
        continue;
      }
      addNative(result, rows, input, workspaceId);
      attempts.set(sessionId, { openingMeta: eventMeta(opening), firstRowId: first.id, lastRowId: last.id,
        lastSequence: extractEnvelope(last.meta_json)?.seq ?? null, digestSha256: last.event_hash });
      if (!tamperExerciseRecorded && inWindow(last, input)) {
        exerciseTamperDetection(result, last, keys, input.now);
        tamperExerciseRecorded = true;
      }
    } else {
      if (operationsVerified === undefined) {
        const proof = verifyLedgerIntegrity(input.workspace, { trust: authority.ledgerTrust });
        operationsVerified = proof.chain.ok && proof.trustRoot.anchored && !proof.payloadsNotEvaluated?.length;
        if (!operationsVerified) result.unverifiable.push({ kind: "session-chain", id: backend, reason: "The ledger verifier did not accept the operations rows." });
      }
      if (!operationsVerified) continue;
    }
    addAudits(result, rows, input, workspaceId, opening);
  }
  return suites;
}

export async function collectValidationSessions(input: ValidationInput): Promise<ValidationCollection> {
  const result: ValidationCollection = { verified: [], unverifiable: [] };
  let workspace: string, selected: "sqlite" | "jsonl";
  try {
    workspace = realpathSync(input.workspace);
    selected = selectedValidationBackend(workspace);
  } catch {
    result.unverifiable.push({ kind: "session-chain", id: "workspace", reason: "The persisted session store could not be safely selected." });
    return result;
  }
  const scoped = { ...input, workspace };
  const attempts = new Map<string, SuiteSession>();
  const suites: EvidenceEvent[] = [];
  for (const backend of selected === "jsonl" ? ["jsonl", "sqlite"] as const : ["sqlite"] as const) {
    try {
      const unchanged = ensureValidationInputsStable(workspace);
      const projected: ValidationCollection = { verified: [], unverifiable: [] };
      const projectedAttempts = new Map<string, SuiteSession>();
      const backendSuites = await withContainedBlobReads(16 * 1024 * 1024, () => withContainedJsonlReads(
        () => streamEvidence(projected, scoped, backend, backend === selected, projectedAttempts)));
      unchanged();
      suites.push(...backendSuites);
      result.verified.push(...projected.verified);
      result.unverifiable.push(...projected.unverifiable);
      for (const [key, value] of projectedAttempts) attempts.set(key, value);
    } catch (error) {
      if (error instanceof ValidationWindowLimitError) throw error;
      result.unverifiable.push({ kind: "session-chain", id: backend, reason: "The store could not be safely read or its signed chains did not verify." });
    }
  }
  collectSuiteResults(result, scoped, suites, attempts);
  return result;
}
