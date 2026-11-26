import { realpathSync } from "node:fs";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { runErasureRefusal, verifyAgentRuns } from "../agent/runReport.js";
import { HEAD_ANCHOR_IDENTITY_CHANGED_NOTE, HEAD_ANCHOR_REANCHOR_NOTE } from "../session/ledgerHeadAnchor.js";
import { eventMeta, evidenceProducer } from "../claims/evidenceProvenance.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import type { Ledger } from "../ledger/ledger.js";
import { GATEWAY_SESSION_STALE_AFTER_MS, isLiveLegacySession } from "../ledger/sessionLiveness.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { verifyLiveSessionSeal } from "../session/liveSessionSealVerification.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { withContainedBlobReads } from "../storage/blobs/blobStore.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { isSha256HexDigest, sha256Hex } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { auditTypeOf, subjectRole } from "./evidenceBinding.js";
import { attributedValidationFinding, isDerivedPolicyFinding } from "./validationDiagnosticFinding.js";
import { captureValidationEvidenceKeys } from "./validationEvidenceKeys.js";
import { validationOperationsVerifier } from "./validationOperationsRows.js";
import { captureValidationLedgerSnapshot, ensureValidationInputsStable, readValidationSessionRows, selectedValidationBackend, ValidationSnapshotLimitError, ValidationWindowLimitError } from "./validationSessionStore.js";
import { collectSuiteResults, type SuiteSession } from "./validationSuiteResults.js";
import { servedRequests } from "./validationProviders.js";
import type { ValidationCollection, ValidationInput, ValidationObservation, ValidationReference } from "./validationControlEvidence.js";

type Facts = ValidationReference["facts"];
type SealScope = { workspace: string; backend: "sqlite" | "jsonl" };
function sessionRowReference(kind: string, row: EvidenceEvent, facts: Facts = {}): ValidationObservation {
  const seq = extractEnvelope(row.meta_json)?.seq ?? null;
  return { reference: { kind, id: row.id, digestSha256: row.event_hash, ts: row.ts,
    outcome: "support", facts: { sessionId: row.session_id, firstRowId: row.id, lastRowId: row.id, firstSequence: seq, lastSequence: seq, ...facts } } };
}

function addApprovalRows(result: ValidationCollection, rows: readonly EvidenceEvent[], input: ValidationInput, workspaceId: string): void {
  const requests = new Map<string, { row: EvidenceEvent; turn: number; step: number | null } | null>();
  const answers = new Map<string, ValidationObservation | null>();
  for (const row of rows) {
    if ((row.event_type !== "approval/request" && row.event_type !== "approval/answer") || !belongs(row, input, workspaceId, rows[0])) continue;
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

function hasSeal(record: SessionRecord | undefined, last: EvidenceEvent, keys: string[], scope: SealScope): boolean {
  if (!record || record.session_id !== last.session_id || !Number.isSafeInteger(record.started_ts) || record.started_ts < 0 || record.ended_ts === null ||
    !Number.isSafeInteger(record.ended_ts) || record.ended_ts < record.started_ts || !record.session_seal_sig ||
    record.session_final_event_hash === null || !isSha256HexDigest(record.session_final_event_hash)) {
    return false;
  }
  return verifyLiveSessionSeal(record, last.event_hash, keys, scope);
}

function addNative(result: ValidationCollection, rows: readonly EvidenceEvent[], input: ValidationInput, workspaceId: string): void {
  const first = rows[0]!, last = rows[rows.length - 1]!;
  if (inWindow(last, input)) {
    const facts = { firstRowId: first.id, lastRowId: last.id, firstSequence: 0,
      lastSequence: extractEnvelope(last.meta_json)?.seq ?? null, verification: "amc agent-loop verify with the evidence authority's row and seal key" };
    const ref = sessionRowReference("session-chain", last, facts);
    result.verified.push({ reference: { ...ref.reference, id: last.session_id } },
      { reference: { ...ref.reference, id: last.session_id, kind: "run-signing" } });
  }
  addApprovalRows(result, rows, input, workspaceId);
  const windowRows = rows.filter(row => inWindow(row, input) && belongs(row, input, workspaceId, first));
  const { served, unattributed } = servedRequests(windowRows, rows);
  result.served = [...(result.served ?? []), ...served];
  result.servedUnattributed = (result.servedUnattributed ?? 0) + unattributed;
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

function addAudits(result: ValidationCollection, candidate: Candidate, input: ValidationInput, workspaceId: string, keys: string[], ledger: Ledger | null): void {
  for (const row of candidate.rows) {
    if (!inWindow(row, input)) continue;
    const meta = eventMeta(row);
    const derived = candidate.record?.binary_path === "amc-diagnostic-audits" && isDerivedPolicyFinding(row);
    const attributed = derived
      ? attributedValidationFinding(row, input.agentId, workspaceId, keys, ledger) : null;
    if (derived && !attributed) continue;
    const own = attributed !== null || belongs(row, input, workspaceId, candidate.opening);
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
    const event = { ...(attributed ?? row), payload_inline: signedInlinePayload(input.workspace, row) };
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
  rows: readonly EvidenceEvent[], opening: EvidenceEvent | undefined, record: SessionRecord | undefined, input: ValidationInput, workspaceId: string
): boolean {
  const first = rows[0]!, last = rows[rows.length - 1]!;
  if (first.id !== opening?.id || first.event_hash !== opening.event_hash || last.event_type !== "session/close" || record?.binary_path !== input.agentId ||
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

type Candidate = {
  readonly sessionId: string; readonly rows: EvidenceEvent[]; readonly opening?: EvidenceEvent;
  readonly record?: SessionRecord; readonly first: EvidenceEvent; readonly last: EvidenceEvent;
};

function hasOperationsSeal(record: SessionRecord | undefined, last: EvidenceEvent, keys: string[], scope: SealScope): boolean {
  if (hasSeal(record, last, keys, scope)) return true;
  return last.session_id === "system" && record !== undefined &&
    isLiveLegacySession(record, last.ts, Date.now(), GATEWAY_SESSION_STALE_AFTER_MS);
}

function checkCandidates(result: ValidationCollection, input: ValidationInput, workspaceId: string, keys: string[], nativeBackend: boolean,
  stored: ReturnType<typeof readValidationSessionRows>, scope: SealScope): Candidate[] {
  const byId = new Map(stored.records.map(record => [record.session_id, record]));
  const grouped = new Map<string, EvidenceEvent[]>();
  for (const row of stored.events) {
    const rows = grouped.get(row.session_id);
    if (rows) rows.push(row); else grouped.set(row.session_id, [row]);
  }
  const candidates: Candidate[] = [];
  for (const [sessionId, rows] of grouped) {
    const { first, last } = stored.boundaries.get(sessionId)!;
    const record = byId.get(sessionId);
    const native = [first, ...rows, last].find(row => row.event_type === "session/open" || extractEnvelope(row.meta_json) !== null);
    if (!nativeBackend && native !== undefined) continue;
    const opening = native?.event_type === "session/open" ? native : undefined;
    const subject = native !== undefined
      ? opening !== undefined && subjectRole(opening, input.agentId, "agent") === "positive"
      : rows.some(row => belongs(row, input, workspaceId, undefined)
        || (record?.binary_path === "amc-diagnostic-audits" && isDerivedPolicyFinding(row)));
    if (!subject && sessionId !== "system") continue;
    const rowErrors: string[] = [];
    for (const row of native === undefined ? rows : [first]) verifyRowIntegrity(keys, row, rowErrors);
    if (native !== undefined || !rows.some(row => row.id === last.id)) verifyRowIntegrity(keys, last, rowErrors);
    if (rowErrors.length === 0 && opening && last.event_type !== "session/close" && record?.ended_ts === null) {
      result.unverifiable.push({ kind: "session-chain", id: sessionId,
        reason: `Native session "${oneLineText(sessionId)}" has no signed close. Close or seal it before rebuilding.` });
      continue;
    }
    const linked = rows.every(row => !stored.unlinked.has(row.id));
    if (rowErrors.length > 0 || !linked || (native === undefined ? !hasOperationsSeal(record, last, keys, scope) :
      !hasSeal(record, last, keys, scope))) {
      result.unverifiable.push({ kind: "session-chain", id: sessionId, reason: "The session identity, row signatures or closing signature did not verify." });
      continue;
    }
    candidates.push({ sessionId, rows, opening, record, first, last });
  }
  return candidates;
}

function nativeContextMatches(candidate: Candidate, rows: readonly EvidenceEvent[], input: ValidationInput, workspaceId: string, keys: string[]): boolean {
  if (!rows.length || rows.at(-1)?.event_hash !== candidate.last.event_hash ||
    !matchesNativeIdentity(rows, candidate.opening, candidate.record, input, workspaceId)) return false;
  // The whole-ledger proof supports historical keys elsewhere, but this package admits only its captured row key.
  const problems: string[] = [];
  for (const row of rows) verifyRowIntegrity(keys, row, problems);
  return problems.length === 0;
}

function standaloneSuiteRows(candidates: readonly Candidate[], input: ValidationInput): EvidenceEvent[] {
  return candidates.flatMap(({ first, last, record, opening }) => {
    const meta = eventMeta(first);
    return !opening && first.id === last.id && record?.binary_path === "amc-eval-suite" && first.event_type === "audit" && inWindow(first, input) &&
      meta.auditType === "EVAL_SUITE_RUN" && meta.suiteSha256 === record.binary_sha256 ? [first] : [];
  });
}

async function projectNativeSessions(result: ValidationCollection, input: ValidationInput, candidates: readonly Candidate[],
  workspaceId: string, keys: string[], attempts: Map<string, SuiteSession>, ledger: Ledger | null): Promise<void> {
  const targets = new Map(candidates.filter(candidate => candidate.opening).map(candidate => [candidate.sessionId, candidate] as const));
  const accepted = new Set<string>();
  const authority = input.validationAuthority ?? captureValidationEvidenceKeys(input.workspace);
  let tamperExerciseRecorded = false;
  // The shared full verifier still reads the workspace. The collector checks the
  // input stamps around this call and matches the verified rows to the capture.
  const proofs = await verifyAgentRuns(input.workspace, [...targets.keys()], authority.ledgerTrust, (id, rows) => {
    const candidate = targets.get(id)!;
    if (!nativeContextMatches(candidate, rows, input, workspaceId, keys)) return;
    const { first, last, opening } = candidate;
    accepted.add(id);
    addNative(result, rows, input, workspaceId);
    attempts.set(id, { openingMeta: eventMeta(opening!), firstRowId: first.id, lastRowId: last.id,
      lastSequence: extractEnvelope(last.meta_json)?.seq ?? null, digestSha256: last.event_hash });
    if (!tamperExerciseRecorded && inWindow(last, input)) {
      exerciseTamperDetection(result, last, keys, input.now);
      tamperExerciseRecorded = true;
    }
    addAudits(result, candidate, input, workspaceId, keys, ledger);
  });
  for (const proof of proofs) {
    if (!accepted.has(proof.sessionId)) {
      result.unverifiable.push({ kind: "session-chain", id: proof.sessionId, reason: nativeRefusal(proof) });
    }
  }
}

async function streamEvidence(result: ValidationCollection, input: ValidationInput, backend: "sqlite" | "jsonl", nativeBackend: boolean,
  attempts: Map<string, SuiteSession>, ledger: Ledger | null): Promise<EvidenceEvent[]> {
  const stored = readValidationSessionRows(input.workspace, backend, input, ledger);
  if (!stored.events.length) return [];
  const authority = input.validationAuthority ?? captureValidationEvidenceKeys(input.workspace);
  const keys = [authority.publicKey("ledger-row")];
  const workspaceId = workspaceIdFromDirectory(input.workspace);
  const candidates = checkCandidates(result, input, workspaceId, keys, nativeBackend, stored, { workspace: input.workspace, backend });
  // M2-5: suite and operations rows are labelled verified only on a fresh verdict of the whole ledger, under the trust
  // this package records in its evidenceKeys (authority.ledgerTrust), never on their own rows alone.
  const ledgerVerdict = verifyLedgerForIssuance(input.workspace, { trust: authority.ledgerTrust, checks: issuanceChecks(input.workspace) });
  if (!ledgerVerdict.ok) {
    const reason = `The workspace ledger is not clean enough to rely on: ${ledgerVerdict.errors.slice(0, 3).join("; ")}`;
    for (const candidate of candidates) result.unverifiable.push({ kind: "session-chain", id: candidate.sessionId, reason });
    return [];
  }
  await projectNativeSessions(result, { ...input, validationAuthority: authority }, candidates, workspaceId, keys, attempts, ledger);
  const operationsVerify = validationOperationsVerifier(input.workspace);
  const suites = standaloneSuiteRows(candidates, input);
  for (const candidate of candidates) {
    if (candidate.opening) continue;
    if (!operationsVerify(candidate.rows)) {
      result.unverifiable.push({ kind: "session-chain", id: candidate.sessionId, reason: "The selected operations rows' payloads or receipts did not verify." });
      continue;
    }
    addAudits(result, candidate, input, workspaceId, keys, ledger);
  }
  return suites;
}

function nativeRefusal(proof: Awaited<ReturnType<typeof verifyAgentRuns>>[number]): string {
  const blockers = proof.unfinalizedSessions?.filter(id =>
    proof.sessionChainErrors.includes(`Session ${id} is not finalized; a complete-ledger verdict needs every other session closed and sealed`)) ?? [];
  if (blockers.length) {
    return `Open or interrupted native sessions block full verification: ${blockers.map(id => oneLineText(id)).join(", ")}. Close or seal them before rebuilding.`;
  }
  if (proof.payloadsNotEvaluated?.length) return "A session payload could not be checked because its key was unavailable.";
  if (proof.headAnchor?.status === "identity-changed") return HEAD_ANCHOR_IDENTITY_CHANGED_NOTE;
  if (proof.headAnchor?.status === "reanchor-needed") return HEAD_ANCHOR_REANCHOR_NOTE;
  return runErasureRefusal(proof) ?? "The full agent run verifier did not accept this session.";
}

export async function collectValidationSessions(input: ValidationInput, captured?: Ledger | null): Promise<ValidationCollection> {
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
  let snapshot: ReturnType<typeof captureValidationLedgerSnapshot> = null;
  try {
    const unchanged = ensureValidationInputsStable(workspace);
    if (captured === undefined) snapshot = captureValidationLedgerSnapshot(workspace);
    await collectSessionBackends(result, scoped, selected, snapshot?.ledger ?? captured ?? null);
    unchanged();
  } catch (error) {
    if (error instanceof ValidationWindowLimitError || error instanceof ValidationSnapshotLimitError) throw error;
    return { verified: [], unverifiable: [{ kind: "session-chain", id: "workspace",
      reason: "The evidence inputs changed or the ledger snapshot could not be captured safely." }] };
  } finally {
    snapshot?.close();
  }
  return result;
}

async function collectSessionBackends(result: ValidationCollection, scoped: ValidationInput, selected: "sqlite" | "jsonl", ledger: Ledger | null): Promise<void> {
  const attempts = new Map<string, SuiteSession>();
  const suites: EvidenceEvent[] = [];
  for (const backend of selected === "jsonl" ? ["jsonl", "sqlite"] as const : ["sqlite"] as const) {
    try {
      const projected: ValidationCollection = { verified: [], unverifiable: [] };
      const projectedAttempts = new Map<string, SuiteSession>();
      const backendSuites = await withContainedBlobReads(16 * 1024 * 1024, () => withContainedJsonlReads(
        () => streamEvidence(projected, scoped, backend, backend === selected, projectedAttempts, ledger)));
      suites.push(...backendSuites);
      result.verified.push(...projected.verified);
      result.unverifiable.push(...projected.unverifiable);
      result.served = [...(result.served ?? []), ...(projected.served ?? [])];
      result.servedUnattributed = (result.servedUnattributed ?? 0) + (projected.servedUnattributed ?? 0);
      for (const [key, value] of projectedAttempts) attempts.set(key, value);
    } catch (error) {
      if (error instanceof ValidationWindowLimitError || error instanceof ValidationSnapshotLimitError) throw error;
      result.unverifiable.push({ kind: "session-chain", id: backend, reason: "The store could not be safely read or its signed chains did not verify." });
    }
  }
  collectSuiteResults(result, scoped, suites, attempts);
}
