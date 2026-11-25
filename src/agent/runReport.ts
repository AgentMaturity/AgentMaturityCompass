/**
 * What a run actually recorded — read back out of the log, never remembered.
 *
 * THE RULE THIS MODULE EXISTS TO KEEP. `amc agent-loop run` must not report from
 * counters it incremented while driving. A driver that failed to write a
 * `step/end` would still count the step, and the command would print a tidy
 * summary of a log that does not contain it. So every number below is a fold
 * over the committed rows, and the summary is a statement about the EVIDENCE
 * rather than about the process that produced it. When the two disagree, the log
 * wins and the operator sees the disagreement.
 *
 * WHY THE SUMMARY CARRIES `unsignedRows`. Because the answer must not be assumed.
 * `AMC_NO_SIGN=1` makes the ledger write the literal `"unsigned"` in place of a
 * signature, and a run summary that stayed silent about it would report a clean
 * agent turn over evidence nothing attests to. It is counted here and printed
 * even when it is zero, so its absence is an observation rather than a gap.
 *
 * WHY VERIFICATION IS A SEPARATE FUNCTION. Summarising is cheap and happens on
 * every run; verifying re-derives every model request from the log and re-walks
 * the chains, which is the expensive, load-bearing check. Keeping them apart
 * means the summary can never be mistaken for the verdict — `run` says what
 * happened, `verify` says whether the log can prove it.
 */
import { realpathSync } from "node:fs";
import { harnessDigestsRecorded } from "../harness/harnessRows.js";
import { openLedger } from "../ledger/ledger.js";
import { LEDGER_UNANCHORED_MESSAGE, verifyLedgerIntegrity, verifyNativeSessionContinuation, type VerifyResult } from "../ledger/ledgerVerification.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { IssuerAdmission } from "../trust/admission.js";
import { isKeyRefused } from "../trust/signatureCheck.js";
import { verifySessionChains } from "../ledger/sessionVerification.js";
import { openSessionEventStore, readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { DEFAULT_REQUEST_ENCODERS, deriveRequestsFromEvents, deriveSessionRequests } from "../llm/request/deriveRequest.js";
import type { RequestDerivationStatus } from "../llm/request/deriveRequest.js";
import type { RequestEncoderRegistry } from "../llm/request/requestEncoder.js";
import { resolveRequestSources } from "../llm/request/requestSources.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readLoopRetryMeta } from "../session/loopEventMeta.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { loadBoundedSessionEventHistory } from "../session/sessionEventHistory.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import type { AgentStatus } from "./loopTypes.js";
import type { NativeValidationResult } from "./nativeValidation.js";
import { projectNativeValidation } from "./nativeValidationProjection.js";
import { describeTurnCheck, projectTurnChecks, turnVerificationErrors, type TurnCheckRow } from "./turnVerification.js";
import { readRewindVerifier, rewindVerificationErrors } from "../session/sessionRewindEvidence.js";
import { readSessionReplayReceipt, renderSessionReplayReceipt, type SessionReplayReceipt } from "../session/sessionReplayReceipt.js";
import { visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { projectNativeRunUsage, renderNativeRunUsage, type NativeRunUsage } from "./nativeRunUsage.js";
import { projectNativeRunDiagnostics, renderNativeRunDiagnostics, type NativeRunDiagnostic } from "./nativeFailureGuidance.js";
import { QUARANTINE_ROLLBACK_UNCHECKED, VERIFIED_WITH_QUARANTINE, type QuarantineVerification } from "../session/sessionOrphanDisposition.js";
import { compactionSummaryRows } from "./compaction/summaryPrompt.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { findVerifiedSubjectErasure } from "../vault/dsarErasure.js";

/** The literal a ledger writes in place of a signature under `AMC_NO_SIGN=1`. */
/** The marker a row carries instead of a signature when signing is off. */
export const UNSIGNED = "unsigned";

/** How one turn ended, as the signed closer says. */
export interface TurnEndingRow {
  readonly turn: number;
  readonly reason: string;
  /** `{kind}` of the cancel cause, or null. Present exactly when reason is `cancelled`. */
  readonly cancelCause: string | null;
  /**
   * True only when a CRASH REPAIR wrote this closer. A live cancel is
   * `reason: "cancelled"`; `interrupted` means the process died. The two are
   * different facts and this report keeps them apart.
   */
  readonly interrupted: boolean;
}

export interface AgentRunSummary {
  readonly sessionId: string;
  /** What the driver reported. Shown BESIDE the log's own counts, never instead of them. */
  readonly driverStatus: AgentStatus;
  readonly events: number;
  readonly turns: number;
  readonly steps: number;
  /** `request/header` rows. Exceeds `steps` exactly when a step was retried. */
  readonly requests: number;
  readonly retried: number;
  readonly retriesAbandoned: number;
  readonly toolCalls: number;
  /** Allowed tool calls that ran as SIMULATE (H-3): nothing was executed or written. Optional for older summaries. */
  readonly simulatedToolCalls?: number;
  readonly endings: readonly TurnEndingRow[];
  /** Assistant text, in commit order, exactly as the signed rows carry it. */
  readonly assistantText: readonly string[];
  /** Rows whose `writer_sig` is the literal "unsigned". Zero is the only acceptable value. */
  readonly unsignedRows: number;
  /** Public operator checks for the latest turn, independent of model completion. */
  readonly validation: NativeValidationResult;
  /** Read-back usage; optional only for consumers of older serialized summaries. */
  readonly usage?: NativeRunUsage;
  /** Cumulative recorded failed attempts; not the latest turn's success verdict. */
  readonly diagnostics?: readonly NativeRunDiagnostic[];
  /** HP-04: each turn's recorded check status; optional for older summaries. */
  readonly turnChecks?: readonly TurnCheckRow[];
}

/** Read one session's committed rows in commit order. */
function sessionEvents(workspace: string, sessionId: string): EvidenceEvent[] {
  return readNativeSessionEvents(workspace, sessionId);
}

/**
 * Assistant text blocks, read from their payloads. Pruned or missing bytes are named, not skipped.
 * An automatic compaction summary is excluded: it is a self-reported context aid, not an answer.
 */
function assistantTextOf(workspace: string, events: readonly EvidenceEvent[]): string[] {
  const out: string[] = [];
  const inSummaryStep = compactionSummaryRows(events);
  for (const event of events) {
    if (event.event_type !== "assistant/block") continue;
    const meta = JSON.parse(event.meta_json) as { blockKind?: unknown };
    if (meta.blockKind !== "text" || inSummaryStep(event)) continue;
    const payload = readEventPayload(workspace, event);
    out.push(
      payload.status === "ok"
        ? payload.bytes.toString("utf8")
        : `[amc:payload ${payload.status}] ${event.id}`
    );
  }
  return out;
}

/** The session's allowed calls with an effect that ran as SIMULATE, from the signed audit rows (kept on every backend). */
function simulatedToolCalls(workspace: string, sessionId: string): number {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().filter((event) => {
      if (event.session_id !== sessionId || event.event_type !== "audit") return false;
      const meta = JSON.parse(event.meta_json ?? "{}") as { auditType?: unknown; effectiveMode?: unknown; toolName?: unknown; actionClass?: unknown };
      // A READ_ONLY body has no effect to withhold: fs.read, glob and grep return real results under SIMULATE (simulationNotice).
      return meta.auditType === "TOOL_CALL_ALLOWED" && meta.effectiveMode === "SIMULATE" && typeof meta.toolName === "string" && meta.actionClass !== "READ_ONLY";
    }).length;
  } finally {
    ledger.close();
  }
}

/** Fold one session's rows into what the run actually recorded. */
export function readAgentRunSummary(
  workspace: string,
  sessionId: string,
  driverStatus: AgentStatus
): AgentRunSummary {
  const events = sessionEvents(workspace, sessionId);
  const endings: TurnEndingRow[] = [];
  let retried = 0;
  let retriesAbandoned = 0;
  for (const event of events) {
    if (event.event_type === "turn/end") {
      const meta = readTurnEndMeta(event.meta_json);
      if (meta !== null) {
        endings.push({
          turn: meta.turn,
          reason: meta.reason,
          cancelCause: meta.cancelCause?.kind ?? null,
          interrupted: meta.interrupted
        });
      }
      continue;
    }
    if (event.event_type === "loop/retry") {
      const meta = readLoopRetryMeta(event.meta_json);
      if (meta === null) continue;
      if (meta.decision === "retry") retried += 1;
      else retriesAbandoned += 1;
    }
  }
  const count = (type: string): number => events.filter((event) => event.event_type === type).length;
  return {
    sessionId,
    driverStatus,
    events: events.length,
    turns: count("turn/start"),
    steps: count("step/start"),
    requests: count("request/header"),
    retried,
    retriesAbandoned,
    toolCalls: count("tool/call"),
    simulatedToolCalls: simulatedToolCalls(workspace, sessionId),
    endings,
    assistantText: assistantTextOf(workspace, events),
    unsignedRows: events.filter((event) => event.writer_sig === UNSIGNED).length,
    validation: projectNativeValidation(workspace, events),
    usage: projectNativeRunUsage(events, sessionId),
    diagnostics: projectNativeRunDiagnostics(events, sessionId),
    turnChecks: projectTurnChecks(events)
  };
}

/** One model request, and whether the log can still produce its exact bytes. */
export interface RequestDerivationRow {
  readonly headerEventId: string;
  readonly status: RequestDerivationStatus | "payload-erased";
  readonly detail: string | null;
}

const VERIFIED_WITH_ERASURE = "verified-with-erasure";
type ErasedRunReference = NonNullable<ReturnType<typeof findVerifiedSubjectErasure>>;

export interface AgentRunVerification extends Partial<Omit<QuarantineVerification, "status">> {
  readonly status?: typeof VERIFIED_WITH_QUARANTINE | typeof VERIFIED_WITH_ERASURE;
  readonly erasedReferences?: readonly ErasedRunReference[];
  readonly sessionId: string;
  /** HP-22: the distinct organisation floors this session's effective-policy receipts claimed; empty when none. Absent before HP-22. */
  readonly managedFloors?: readonly string[];
  /** HP-35: the distinct harness digests the session recorded, from its verified rows; empty for a session from before HP-35. */
  readonly harnessDigests?: readonly string[];
  /** HP-43: the replay result signed by the replay workspace. */
  readonly replay?: SessionReplayReceipt;
  /**
   * Every check below, conjoined, over the reported ledger scope. With a trust context (P0-09) it also needs the monitor
   * key admitted (anchored). Always false for a verified prefix, which is `prefixVerified`, never `ok`.
   */
  readonly ok: boolean;
  /** The same conjunction over a verified prefix (P0-14): a distinct, weaker state that never sets `ok`. */
  readonly prefixVerified?: boolean;
  /** Chains, signatures, unsigned rows and request derivation, including signed erasure evidence in an erasure report. */
  readonly integrityOk: boolean;
  /** The workspace-wide chain verdict, which a session cannot be sound without. */
  readonly ledgerOk: boolean;
  readonly ledgerErrors: readonly string[];
  /** Session presence and SQLite linkage checks; selected JSONL chains are also enforced by ledgerErrors. */
  readonly sessionChainErrors: readonly string[];
  /** Rows whose signature is the literal "unsigned". */
  readonly unsignedRowIds: readonly string[];
  readonly requests: readonly RequestDerivationRow[];
  /**
   * "complete-ledger": every session in the workspace verified, finalized ones sealed. "verified-prefix": the same
   * row checks, but the unended, unsealed legacy sessions in `unfinalizedSessions` (a running gateway's) were named
   * instead of failed, so nothing is claimed about how they end (verifyNativeSessionContinuation). Absent from
   * reports written before P0-14. The quarantine scope reports signed acknowledgments of missing lifecycle evidence.
   */
  readonly scope?: "complete-ledger" | "verified-prefix" | "ledger-with-quarantined-sessions";
  readonly unfinalizedSessions?: readonly string[];
  /**
   * P0-57, live scope only: whether the target session is closed with a valid seal, and whether every check other than
   * that one passed, both from the same read as the chain verdict, so a caller decides finalization and integrity on
   * one snapshot.
   */
  readonly targetFinalized?: boolean;
  readonly intactUnlessUnfinalized?: boolean;
  /**
   * What the verdict above rests on.
   *
   * `anchored` is false when no expected monitor fingerprint was supplied,
   * which means this run proved internal consistency and NOTHING about
   * authorship: the key every signature was checked against lives inside the
   * workspace being checked. Reporting a bare "VERIFIED" for that case is the
   * overstatement this project has now had to correct four times, so the flag
   * is part of the result rather than a detail of the renderer.
   */
  readonly trustRoot: {
    readonly anchored: boolean;
    readonly monitorFingerprint: string | null;
    readonly expectedFingerprint: string | null;
    readonly monitorAdmission?: IssuerAdmission;
  };
}

/**
 * Re-derive every request in a session and re-walk its chains.
 *
 * `reconstructed` is the ONLY status that counts as sound here.
 * `payload-pruned` is deliberately not treated as a pass: retention deleting a
 * source is lawful, and it is still true that this session can no longer prove
 * what it sent. An operator asking "can this run be reconstructed" deserves
 * "no, lawfully" rather than a green tick.
 */
export interface AgentRunVerifyOptions {
  /** P0-14's native continuation scope (SQLite only): the target must be finalized, and the verdict reads verified-prefix while any session is open. */
  readonly allowLiveLegacySessions?: boolean;
  /** CLI verification can explicitly report acknowledged omissions in other sessions. */
  readonly allowQuarantinedSessions?: boolean;
  /** Report signed subject erasure without treating the request as reconstructable. */
  readonly reportSubjectErasures?: boolean;
}

type BatchAgentRunVerification = AgentRunVerification & { readonly payloadsNotEvaluated?: readonly string[] };

export async function verifyAgentRun(workspace: string, sessionId: string, trust?: TrustContext,
  options: AgentRunVerifyOptions = {}): Promise<AgentRunVerification> {
  // Only a positively SQLite workspace gets the live scope; an unknown or missing marker keeps the strict verifier.
  const live = options.allowLiveLegacySessions === true && readSessionStoreMarker(workspace) === "sqlite"
    ? verifyNativeSessionContinuation(workspace, sessionId, trust ? { trust } : {}) : null;
  const result = live ?? verifyLedgerIntegrity(workspace, { ...(trust ? { trust } : {}),
    ...(options.allowQuarantinedSessions ? { sessionQuarantine: true, targetSessionId: sessionId } : {}) });
  return verifyAgentRunSession(workspace, sessionId, result, live !== null, trust, options.reportSubjectErasures === true);
}

type RunLedgerProof = Pick<VerifyResult, "chain" | "trustRoot" | "sessions" | "payloadsNotEvaluated" | "status" | "quarantinedSessions" | "rollbackChecked">;
type AgentRunInputs = { readonly rows: readonly EvidenceEvent[]; readonly errors: readonly string[] };

function readAgentRunInputs(workspace: string, ids: ReadonlySet<string>, batch: boolean): (id: string) => AgentRunInputs {
  const marker = readSessionStoreMarker(workspace);
  const rows = new Map<string, EvidenceEvent[]>();
  const errors: string[] = [];
  let records: ReadonlyMap<string, SessionRecord>;
  const add = (row: EvidenceEvent) => {
    if (!ids.has(row.session_id)) return;
    const existing = rows.get(row.session_id);
    if (existing) existing.push(row); else rows.set(row.session_id, [row]);
  };
  if (marker === "jsonl" && batch) {
    visitEventRows(workspace, add);
    records = readSessionRecords(workspace);
  } else if (marker === "jsonl" || marker === "postgres") {
    const store = openSessionEventStore(workspace, marker, { readOnly: true });
    try {
      const selected = new Map<string, SessionRecord>();
      for (const id of ids) {
        const record = store.readSessionRecord(id);
        if (record) selected.set(id, record);
        store.readSessionEvents(id).forEach(add);
      }
      records = selected;
    } finally { store.close(); }
  } else {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      records = new Map(ledger.getAllSessions().map(record => [record.session_id, record]));
      verifySessionChains(ledger, errors);
      for (const row of ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid").iterate()) add(row as EvidenceEvent);
    } finally { ledger.close(); }
  }
  return id => {
    const selected = rows.get(id) ?? [], record = records.get(id);
    const problem = !record ? `Session ${oneLineText(id)} not found` : selected.length === 0 && record.ended_ts === null
      ? `Session ${oneLineText(id)} has a lifecycle start record with no signed events` : null;
    return { rows: selected, errors: problem === null ? errors : [problem, ...errors] };
  };
}

/** Run the same complete-ledger verifier for each target and share the common ledger proof. */
export async function verifyAgentRuns(workspace: string, ids: readonly string[], trust?: TrustContext,
  onVerifiedRows?: (sessionId: string, rows: readonly EvidenceEvent[]) => void): Promise<readonly BatchAgentRunVerification[]> {
  if (ids.length === 0) return [];
  const ledger = verifyLedgerIntegrity(workspace, trust ? { trust } : {});
  const inputs = readAgentRunInputs(workspace, new Set(ids), true);
  const rewind = readRewindVerifier(workspace);
  const verifications: BatchAgentRunVerification[] = [];
  for (const id of ids) {
    const captured = inputs(id);
    const proof = await verifyAgentRunSession(workspace, id, ledger, false, trust, true, { inputs: captured, rewind });
    if (proof.ok && !proof.payloadsNotEvaluated?.length) onVerifiedRows?.(id, captured.rows);
    verifications.push(proof);
  }
  return verifications;
}

type RunRequestProof = { requests: readonly RequestDerivationRow[]; erasedReferences: readonly ErasedRunReference[] };
type ErasureInputs = { rows: readonly EvidenceEvent[]; monitorFingerprint: string };
const ERASURE_HISTORY_LIMITS = {
  sqlite: { rows: 65_536, sessions: 8_192, fileBytes: 64 * 1024 * 1024 },
  jsonl: { rows: 65_536, sessions: 8_192, fileBytes: 32 * 1024 * 1024 }
};

function storedErasureSnapshot(workspace: string, sessionId: string, captured: ErasureInputs) {
  const head = captured.rows.at(-1);
  if (head === undefined) return null;
  try {
    const history = loadBoundedSessionEventHistory({ workspace: realpathSync(workspace), sessionId, requireSealed: true,
      expectedMonitorFingerprint: captured.monitorFingerprint, expectedHeadEventHash: head.event_hash }, ERASURE_HISTORY_LIMITS);
    const matches = history.events.length === captured.rows.length && history.events.every((row, index) => {
      const previous = captured.rows[index]!;
      return row.id === previous.id && row.event_hash === previous.event_hash && row.writer_sig === previous.writer_sig;
    });
    return matches && history.verification.trustRoot.anchored ? history : null;
  } catch {
    return null; // An unreadable or changed snapshot leaves the original missing-payload finding in place.
  }
}

function verifiedRequestErasures(workspace: string, header: EvidenceEvent, rows: readonly EvidenceEvent[], monitorFingerprint: string,
  encoders: RequestEncoderRegistry): ErasedRunReference[] {
  const meta = parseRequestHeaderMeta(header.meta_json);
  if (meta === null || encoders.get(meta.encoderId, meta.encoderVersion) === null) return [];
  const resolution = resolveRequestSources({ ...meta, workspace, events: rows, inspectMissingSpills: true });
  const missing = resolution.failure?.missingSpills;
  if (resolution.failure?.kind !== "payload-missing" || !missing?.length || resolution.notes.length
    || resolution.projectionDigest !== meta.projectionDigest || resolution.sourceEventIds.length !== meta.sourceEventIds.length
    || resolution.sourceEventIds.some((id, index) => id !== meta.sourceEventIds[index])) return [];
  const proofs = missing.map(ref => findVerifiedSubjectErasure(workspace, rows, ref, monitorFingerprint));
  return proofs.every(proof => proof !== null) ? proofs : [];
}

async function runRequestDerivations(workspace: string, sessionId: string, captured?: readonly EvidenceEvent[],
  erasure?: ErasureInputs): Promise<RunRequestProof> {
  const piAi = await import("../llm/providers/piAi/piAiAdapter.js");
  const encoders = (captured ? await piAi.piAiEncodersFromEvents(captured) : await piAi.piAiDerivationEncoders(workspace, sessionId)) ?? undefined;
  const derivations = captured ? deriveRequestsFromEvents(workspace, captured, encoders) : deriveSessionRequests({ workspace, sessionId, encoders });
  const snapshot = erasure !== undefined && derivations.some(row => row.status === "payload-missing")
    ? storedErasureSnapshot(workspace, sessionId, erasure) : null;
  const headers = new Map(snapshot?.events.filter(row => row.event_type === "request/header").map(row => [row.id, row]));
  const erasedReferences = new Map<string, ErasedRunReference>();
  const requests = derivations.map(({ headerEventId, status, detail }): RequestDerivationRow => {
    const header = status === "payload-missing" ? headers.get(headerEventId) : undefined;
    if (header === undefined || snapshot === null || erasure === undefined) return { headerEventId, status, detail };
    const proofs = verifiedRequestErasures(snapshot.workspace, header, snapshot.events, erasure.monitorFingerprint, encoders ?? DEFAULT_REQUEST_ENCODERS);
    if (!proofs.length) return { headerEventId, status, detail };
    for (const proof of proofs) erasedReferences.set(proof.carrierEventId, proof);
    return { headerEventId, status: "payload-erased", detail: "Not reconstructable: erased under a signed request." };
  });
  return { requests, erasedReferences: [...erasedReferences.values()] };
}

type CapturedRun = { inputs: AgentRunInputs; rewind: ReturnType<typeof readRewindVerifier> };

function sessionVerificationFindings(workspace: string, sessionId: string, result: RunLedgerProof, live: boolean, batch?: CapturedRun) {
  // Another native session that is open or interrupted is unfinalized too: a cut session/close leaves that shape. A live
  // legacy session (a running Studio's gateway, sessionLiveness.ts) is named in both scopes and is never a chain error.
  const otherLive = [...result.sessions.open, ...result.sessions.interrupted].filter((id) => id !== sessionId);
  const unfinalizedSessions = [...new Set([...result.sessions.liveLegacy.map((open) => open.sessionId), ...otherLive])];
  const sessionChainErrors = live ? [] : otherLive.map(id =>
    `Session ${id} is not finalized; a complete-ledger verdict needs every other session closed and sealed`);
  const targetFinalized = result.sessions.closed.includes(sessionId);
  const finalizationErrors = live && !targetFinalized ? 1 : 0;
  if (finalizationErrors) {
    sessionChainErrors.push(`Session ${sessionId} is not closed and sealed; a verified prefix needs a finalized target`);
  }
  const { rows: sessionRows, errors } = batch?.inputs ?? readAgentRunInputs(workspace, new Set([sessionId]), false)(sessionId);
  sessionChainErrors.push(...errors);
  sessionChainErrors.push(...turnVerificationErrors(sessionRows));
  sessionChainErrors.push(...(batch ? batch.rewind(sessionId, sessionRows) : rewindVerificationErrors(workspace, sessionId, sessionRows)));
  const replay = readSessionReplayReceipt(sessionRows);
  if (replay.problem !== null) sessionChainErrors.push(replay.problem);
  return { unfinalizedSessions, sessionChainErrors, sessionRows, replay, targetFinalized, finalizationErrors };
}

async function verifyAgentRunSession(workspace: string, sessionId: string, result: RunLedgerProof, live: boolean,
  trust: TrustContext | undefined, reportErasures: boolean, batch?: CapturedRun): Promise<BatchAgentRunVerification> {
  const { unfinalizedSessions, sessionChainErrors, sessionRows, replay, targetFinalized, finalizationErrors } =
    sessionVerificationFindings(workspace, sessionId, result, live, batch);
  const quarantined = result.quarantinedSessions ?? [];
  const unsignedRowIds = sessionRows.filter(event => event.writer_sig === UNSIGNED).map(event => event.id);
  const payloadsNotEvaluated = (result.payloadsNotEvaluated ?? []).filter(detail =>
    sessionRows.some(event => detail.startsWith(`Event ${event.id} payload not evaluated:`)));
  const { anchored, monitorFingerprint } = result.trustRoot;
  // The sealed history reader checks the target for either backend. `result.sessions.closed` lists SQLite records only.
  const erasure = reportErasures && !live && quarantined.length === 0 && anchored && monitorFingerprint !== null && result.chain.ok
    && unsignedRowIds.length === 0 && sessionChainErrors.length === 0 && !result.payloadsNotEvaluated?.length
    ? { rows: sessionRows, monitorFingerprint } : undefined;
  const { requests, erasedReferences } = await runRequestDerivations(workspace, sessionId, erasure?.rows ?? batch?.inputs.rows, erasure);
  const evidenceOk = result.chain.ok && unsignedRowIds.length === 0
    && requests.every(request => request.status === "reconstructed" || request.status === "payload-erased");
  const integrityOk = evidenceOk && sessionChainErrors.length === 0;
  const intactUnlessUnfinalized = evidenceOk && sessionChainErrors.length === finalizationErrors;
  const anchoredOk = trust === undefined || result.trustRoot.anchored;
  const scope = live && unfinalizedSessions.length > 0 ? "verified-prefix"
    : quarantined.length > 0 ? "ledger-with-quarantined-sessions" : "complete-ledger";
  return {
    sessionId,
    ok: integrityOk && anchoredOk && scope === "complete-ledger" && erasedReferences.length === 0,
    prefixVerified: live && integrityOk && anchoredOk && scope === "verified-prefix",
    integrityOk,
    ledgerOk: result.chain.ok,
    ledgerErrors: result.chain.errors,
    sessionChainErrors,
    unsignedRowIds,
    ...(batch && payloadsNotEvaluated.length > 0 ? { payloadsNotEvaluated } : {}),
    requests,
    ...(erasedReferences.length ? { erasedReferences } : {}),
    scope,
    unfinalizedSessions,
    ...(quarantined.length ? { quarantinedSessions: quarantined, rollbackChecked: result.rollbackChecked } : {}),
    ...(integrityOk && erasedReferences.length ? { status: VERIFIED_WITH_ERASURE }
      : integrityOk && result.status === VERIFIED_WITH_QUARANTINE ? { status: VERIFIED_WITH_QUARANTINE } : {}),
    // Only the live scope requires a finalized target (P0-14); the strict verifier keeps its own rules.
    ...(live ? { targetFinalized, intactUnlessUnfinalized } : {}),
    trustRoot: result.trustRoot,
    managedFloors: managedFloorsRecorded(sessionRows),
    harnessDigests: harnessDigestsRecorded(sessionRows),
    ...(replay.receipt !== null && integrityOk ? { replay: replay.receipt } : {})
  };
}

/** HP-22: each distinct floor named in the session's `EFFECTIVE_POLICY` rows; a receipt written before HP-22 names none. */
export function managedFloorsRecorded(rows: readonly EvidenceEvent[]): string[] {
  const floors = rows.flatMap(row => {
    if (row.event_type !== "audit") return [];
    try {
      const meta = JSON.parse(row.meta_json) as { auditType?: unknown; managedFloor?: { policyId?: unknown; sequence?: unknown; sha256?: unknown } | null };
      // A receipt carries it as `managedFloor`; the session-start row (HP-22 review L6) carries the fields themselves.
      const floor = meta.auditType === "EFFECTIVE_POLICY" ? meta.managedFloor : meta.auditType === "MANAGED_FLOOR" ? meta as { policyId?: unknown; sequence?: unknown; sha256?: unknown } : null;
      return floor && typeof floor.sha256 === "string" ? [`${String(floor.policyId)} #${String(floor.sequence)} (sha256 ${floor.sha256.slice(0, 16)})`] : [];
    } catch {
      return []; // An unreadable row is reported by the chain checks above; it names no floor.
    }
  });
  return [...new Set(floors)];
}

/** Render a summary for a terminal. Numbers first; the model's words last. */
export function renderRunSummary(summary: AgentRunSummary): string {
  const lines = [
    `session ${summary.sessionId}`,
    `  driver     ${summary.driverStatus}`,
    `  turns      ${summary.turns}`,
    `  steps      ${summary.steps}`,
    `  requests   ${summary.requests}${summary.requests > summary.steps ? " (a step was retried)" : ""}`,
    `  retries    ${summary.retried} taken, ${summary.retriesAbandoned} abandoned`,
    `  tool calls ${summary.toolCalls}`,
    ...((summary.simulatedToolCalls ?? 0) > 0
      ? [`  simulated  ${summary.simulatedToolCalls} tool call(s) ran as SIMULATE: nothing was executed or written (each tool result says why)`] : []),
    `  events     ${summary.events}`,
    `  unsigned   ${summary.unsignedRows}`
  ];
  for (const ending of summary.endings) {
    const cause = ending.cancelCause === null ? "" : ` (cause: ${ending.cancelCause})`;
    // `interrupted` can only come from crash repair, so saying so here keeps the
    // two facts apart at the surface an operator actually reads.
    const origin = ending.interrupted ? " [written by crash repair]" : "";
    lines.push(`  turn ${ending.turn} → ${ending.reason}${cause}${origin}`);
  }
  for (const text of summary.assistantText) {
    lines.push(`  assistant: ${text}`);
  }
  // Right after the model's words, so a claim of "done" is read beside what the record shows (HP-04).
  for (const row of summary.turnChecks ?? []) if (row.status !== "no-changes") lines.push(`  check: ${describeTurnCheck(row)}`);
  lines.push(renderNativeRunUsage(summary.usage));
  lines.push(renderNativeRunDiagnostics(summary.diagnostics));
  lines.push(`  validation ${summary.validation.status}${summary.validation.turn === null ? "" : ` (turn ${summary.validation.turn})`}`);
  for (const check of summary.validation.checks) lines.push(`    ${check.id}: ${check.status}${check.exitCode === null ? "" : ` (exit ${check.exitCode})`}${check.reason === null ? "" : ` — ${check.reason}`}`);
  if (summary.unsignedRows > 0) {
    lines.push(
      `  WARNING: ${summary.unsignedRows} row(s) carry the literal "unsigned" signature; ` +
        "this run's evidence attests to nothing (AMC_NO_SIGN=1?)."
    );
  }
  return lines.join("\n");
}

function runVerificationHeadline(report: AgentRunVerification): string {
  if (report.status === VERIFIED_WITH_ERASURE && report.trustRoot.anchored) return "VERIFIED WITH ERASURE";
  if (report.status === VERIFIED_WITH_QUARANTINE && report.trustRoot.anchored) return "VERIFIED WITH QUARANTINED SESSIONS";
  if (report.scope === "verified-prefix") {
    if (report.prefixVerified) return `VERIFIED PREFIX (not finalized: ${(report.unfinalizedSessions ?? []).map(id => oneLineText(id)).join(", ")})`;
    return report.integrityOk ? "NOT VERIFIED: UNANCHORED PREFIX (prefix integrity verified, authorship not)" : "NOT VERIFIED";
  }
  if (report.ok) return "VERIFIED";
  return report.integrityOk && !report.trustRoot.anchored ? "NOT VERIFIED: UNANCHORED (integrity verified, authorship not)" : "NOT VERIFIED";
}

/** Render a verification report for a terminal. */
export function renderVerifyReport(report: AgentRunVerification): string {
  const lines = [
    `session ${oneLineText(report.sessionId)}: ${runVerificationHeadline(report)}`,
    `  ledger chain        ${report.ledgerOk ? "ok" : `${report.ledgerErrors.length} error(s)`}`,
    `  session chain       ${report.sessionChainErrors.length === 0 ? "ok" : `${report.sessionChainErrors.length} error(s)`}`,
    `  unsigned rows       ${report.unsignedRowIds.length}`,
    `  requests derived    ${report.requests.filter((request) => request.status === "reconstructed").length}/${report.requests.length}`,
    ...(report.scope ? [`  scope               ${report.scope}${report.unfinalizedSessions?.length ? ` (not finalized: ${report.unfinalizedSessions.join(", ")})` : ""}`] : []),
    ...(report.quarantinedSessions?.length ? [`  quarantined         ${report.quarantinedSessions.map(id => oneLineText(id)).join(", ")}. Run amc session verify --orphans for details.`] : []),
    ...(report.rollbackChecked === false ? [`  ${QUARANTINE_ROLLBACK_UNCHECKED}`] : []),
    // Say what the verdict rests on. VERIFIED over an unanchored run means the
    // rows are internally consistent, not that this workspace wrote them: the
    // key they were checked against lives inside the workspace being checked.
    `  trust root          ${
      report.trustRoot.anchored
        ? `anchored to ${report.trustRoot.monitorFingerprint ?? ""}`
        : "UNANCHORED — internal consistency only, not authorship"
    }`,
    // HP-22: the floor the session's receipts claimed, as recorded; not proof that it was enforced.
    `  managed floor       ${report.managedFloors?.length ? report.managedFloors.join("; ") : "no managed floor recorded"}`,
    // HP-35: more than one digest means the harness changed between two compositions of this session.
    `  harness record      ${report.replay !== undefined ? "recorded replay (see source and replay digests below)"
      : report.harnessDigests?.length ? report.harnessDigests.join("; ") : "no harness record (session from before harness records)"}`,
    ...(report.replay === undefined ? [] : renderSessionReplayReceipt(report.replay).map(line => `  ${line}`))
  ];
  const admission = report.trustRoot.monitorAdmission;
  if (admission && isKeyRefused(admission)) {
    lines.push(`  ! monitor key ${admission.status}: ${admission.detail ?? ""}`);
  } else if (!report.trustRoot.anchored) {
    // Step 9's message, word for word on every ledger surface, then the full key id to compare with the recorded one.
    lines.push(`  ${LEDGER_UNANCHORED_MESSAGE}`, `  monitor key read from the workspace: ${report.trustRoot.monitorFingerprint ?? "(absent)"}`);
  }
  for (const error of [...report.ledgerErrors, ...report.sessionChainErrors]) {
    lines.push(`  ! ${oneLineText(error, 1024)}`);
  }
  for (const request of report.requests) {
    if (request.status === "reconstructed") continue;
    lines.push(`  ! ${oneLineText(request.headerEventId)}: ${request.status}${request.detail === null ? "" : ` — ${oneLineText(request.detail, 1024)}`}`);
  }
  for (const erased of report.erasedReferences ?? []) {
    lines.push(`  ! ${oneLineText(erased.carrierEventId)}: payload erased under signed request ${oneLineText(erased.requestId)} on ${new Date(erased.erasedTs).toISOString()}`);
  }
  return lines.join("\n");
}
