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
import { anchorNeedsPerson } from "../session/ledgerHeadAnchor.js";
import { realpathSync } from "node:fs";
import { modelsAnswered, type AnsweredModel } from "../session/reportedModel.js";
import { harnessDigestsRecorded } from "../harness/harnessRows.js";
import { openLedger } from "../ledger/ledger.js";
import { LEDGER_UNANCHORED_MESSAGE, verifyLedgerIntegrity, verifyNativeSessionContinuation, type VerifyResult } from "../ledger/ledgerVerification.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { IssuerAdmission } from "../trust/admission.js";
import { isKeyRefused } from "../trust/signatureCheck.js";
import { unreadDetails, verifySessionChains } from "../ledger/sessionVerification.js";
import { openSessionEventStore, readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { DEFAULT_REQUEST_ENCODERS, deriveRequestsFromEvents } from "../llm/request/deriveRequest.js";
import type { RequestDerivationStatus } from "../llm/request/deriveRequest.js";
import type { RequestEncoderRegistry } from "../llm/request/requestEncoder.js";
import { readNominatedRequestSpills, resolveRequestSources, type RequestSpillBinding } from "../llm/request/requestSources.js";
import { evidenceForSessionVerification, evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readLoopRetryMeta } from "../session/loopEventMeta.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { loadBoundedSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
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
import { helperSearchesUsd } from "../budgets/helperSearches.js";
import { projectNativeRunDiagnostics, renderNativeRunDiagnostics, type NativeRunDiagnostic } from "./nativeFailureGuidance.js";
import { QUARANTINE_ROLLBACK_UNCHECKED, VERIFIED_WITH_QUARANTINE, type QuarantineVerification } from "../session/sessionOrphanDisposition.js";
import { compactionSummaryRows } from "./compaction/summaryPrompt.js";
import { failedRequestBlocks } from "../session/historyRule.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { findSubjectErasureCandidates, findSubjectErasureHistory, SubjectErasureLookupIncomplete } from "../vault/dsarErasure.js";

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

/**
 * Assistant text blocks, read from their payloads. Pruned or missing bytes are named, not skipped.
 * An automatic compaction summary is excluded: it is a self-reported context aid, not an answer.
 */
function assistantTextOf(workspace: string, events: readonly EvidenceEvent[]): string[] {
  const out: string[] = [];
  const inSummaryStep = compactionSummaryRows(events);
  const failed = failedRequestBlocks(events); // HP-54: a cut-off reply the loop asked again is not the answer
  for (const event of events) {
    if (event.event_type !== "assistant/block" || failed.get(event.id) === true) continue;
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
      const meta = JSON.parse(evidenceWithOpenedMetadata(workspace, event).meta_json) as { auditType?: unknown; effectiveMode?: unknown; toolName?: unknown; actionClass?: unknown };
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
  const stored = readNativeSessionEvents(workspace, sessionId);
  const events = stored.map(row => evidenceWithOpenedMetadata(workspace, row));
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
  const usage = projectNativeRunUsage(events, sessionId), byHelpers = helperSearchesUsd(workspace, sessionId, events);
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
    validation: projectNativeValidation(workspace, stored),
    usage: byHelpers === 0 ? usage : { ...usage, searchesUsd: (usage.searchesUsd ?? 0) + byHelpers },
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
const RESTORED_AFTER_ERASURE = "restored-after-erasure";
type ErasureHistory = NonNullable<ReturnType<typeof findSubjectErasureHistory>>;
type ErasedRunReference = ErasureHistory["erasures"][number] & { readonly latest: boolean };
type RestoredRunReference = { readonly reference: string; readonly requestId: string; readonly erasedAt: string };
type UnanchoredErasureRecord = ErasedRunReference & { readonly presence: ErasureHistory["presence"] };

export interface AgentRunVerification extends Partial<Omit<QuarantineVerification, "status">> {
  readonly status?: typeof VERIFIED_WITH_QUARANTINE | typeof VERIFIED_WITH_ERASURE | typeof RESTORED_AFTER_ERASURE;
  readonly erasedReferences?: readonly ErasedRunReference[];
  readonly restoredAfterErasure?: readonly RestoredRunReference[];
  readonly unanchoredErasureRecords?: readonly UnanchoredErasureRecord[];
  readonly erasureInspectionError?: string;
  /** This session's payloads the verifier could not evaluate (B1: a locked vault). Never verified; `ok` is false while any remain. */
  readonly payloadsNotEvaluated?: readonly string[];
  readonly sessionId: string;
  /** HP-22: the distinct organisation floors this session's effective-policy receipts claimed; empty when none. Absent before HP-22 and when its details did not open. */
  readonly managedFloors?: readonly string[];
  /** HP-35: the distinct harness digests the session recorded, from its verified rows; empty for a session from before HP-35, absent when its details did not open. */
  readonly harnessDigests?: readonly string[];
  /** Which model was asked and which one the provider says it answered with; without the requests whose row does not say. */
  readonly modelsAnswered?: readonly AnsweredModel[];
  /** HP-43: the replay result signed by the replay workspace. */
  readonly replay?: SessionReplayReceipt;
  /** agent-loop verify: whether the store still holds the head this machine recorded; absent when not compared. */
  readonly headAnchor?: VerifyResult["headAnchor"];
  /** agent-loop verify: what the signed ledger checkpoints say about the end of the evidence; absent when none exist. */
  readonly checkpointNotes?: readonly string[];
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

type BatchAgentRunVerification = AgentRunVerification;

export async function verifyAgentRun(workspace: string, sessionId: string, trust?: TrustContext,
  options: AgentRunVerifyOptions = {}): Promise<AgentRunVerification> {
  // Only a positively SQLite workspace gets the live scope; an unknown or missing marker keeps the strict verifier.
  const live = options.allowLiveLegacySessions === true && readSessionStoreMarker(workspace) === "sqlite"
    ? verifyNativeSessionContinuation(workspace, sessionId, { ...(trust ? { trust } : {}), headAnchor: true, checkpointComparison: true }) : null;
  // HP-56: every caller (agent-loop verify, harness verify, A4 Review) compares this machine's head mark.
  const result = live ?? verifyLedgerIntegrity(workspace, { ...(trust ? { trust } : {}), headAnchor: true,
    ...(options.allowQuarantinedSessions ? { sessionQuarantine: true, targetSessionId: sessionId } : {}) });
  return verifyAgentRunSession(workspace, sessionId, result, live !== null, trust, options.reportSubjectErasures === true);
}

type RunLedgerProof = Pick<VerifyResult, "chain" | "trustRoot" | "sessions" | "payloadsNotEvaluated" | "status" | "quarantinedSessions" | "rollbackChecked" | "headAnchor" | "checkpointNotes">;
type AgentRunInputs = { readonly rows: readonly EvidenceEvent[]; readonly errors: readonly string[]; readonly unread: boolean };

function readAgentRunInputs(workspace: string, ids: ReadonlySet<string>, batch: boolean): (id: string) => AgentRunInputs {
  const marker = readSessionStoreMarker(workspace);
  const rows = new Map<string, EvidenceEvent[]>();
  const errors: string[] = [], unread = new Set<string>();
  let records: ReadonlyMap<string, SessionRecord>;
  const add = (row: EvidenceEvent) => {
    if (!ids.has(row.session_id)) return;
    // The ledger proof above authenticates stored bytes. The turn, review and replay projections need readable fields.
    if (!unread.has(row.session_id)) {
      try { row = evidenceForSessionVerification(workspace, row); }
      catch (cause) { unread.add(row.session_id); errors.push(unreadDetails(row.session_id, cause)); }
    }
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
      verifySessionChains(ledger, errors).forEach(id => unread.add(id));
      for (const row of ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid").iterate()) add(row as EvidenceEvent);
    } finally { ledger.close(); }
  }
  return id => {
    const selected = rows.get(id) ?? [], record = records.get(id);
    const problem = !record ? `Session ${oneLineText(id)} not found` : selected.length === 0 && record.ended_ts === null
      ? `Session ${oneLineText(id)} has a lifecycle start record with no signed events` : null;
    return { rows: selected, errors: problem === null ? errors : [problem, ...errors], unread: unread.has(id) };
  };
}

/** Run the same complete-ledger verifier for each target and share the common ledger proof. */
export async function verifyAgentRuns(workspace: string, ids: readonly string[], trust?: TrustContext,
  onVerifiedRows?: (sessionId: string, rows: readonly EvidenceEvent[]) => void): Promise<readonly BatchAgentRunVerification[]> {
  if (ids.length === 0) return [];
  const ledger = verifyLedgerIntegrity(workspace, { ...(trust ? { trust } : {}), headAnchor: true });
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

type ErasureInputs = {
  rows: readonly EvidenceEvent[];
  monitorFingerprint: string;
  anchored: boolean;
  quarantined: readonly string[];
};
type RunErasureFindings = Pick<AgentRunVerification, "erasedReferences" | "restoredAfterErasure" | "unanchoredErasureRecords" | "erasureInspectionError">;
type RunRequestProof = RunErasureFindings & { requests: readonly RequestDerivationRow[] };
type LoadedErasureSnapshot = ReturnType<typeof loadBoundedSessionEventHistory>;
const ERASURE_HISTORY_LIMITS = {
  sqlite: { rows: 65_536, sessions: 8_192, fileBytes: 64 * 1024 * 1024 },
  jsonl: { rows: 65_536, sessions: 8_192, fileBytes: 32 * 1024 * 1024 }
};
/** The detail of a request whose words a deletion note explains, when no confirmed key signed that note. */
export const UNANCHORED_ERASURE = "A signed erasure record exists for this input. It cannot be relied on without the monitor pin.";
const ERASURE_INSPECTION_INCOMPLETE = "AMC could not finish checking the signed erasure records for this session.";

function storedErasureSnapshot(workspace: string, sessionId: string, captured: ErasureInputs) {
  const head = captured.rows.at(-1);
  if (head === undefined) return null;
  try {
    // The workspace key may be used for a consistency check. Only the outer verdict can admit it as a trust root.
    const history = loadBoundedSessionEventHistory({ workspace: realpathSync(workspace), sessionId, requireSealed: true,
      expectedMonitorFingerprint: captured.monitorFingerprint, expectedHeadEventHash: head.event_hash }, ERASURE_HISTORY_LIMITS, captured.quarantined);
    const matches = history.events.length === captured.rows.length && history.events.every((row, index) => {
      const previous = captured.rows[index]!;
      return row.id === previous.id && row.event_hash === previous.event_hash && row.writer_sig === previous.writer_sig;
    });
    return matches && history.verification.trustRoot.anchored ? history : null;
  } catch {
    return null; // No verdict about erasure can use an unreadable or changed snapshot.
  }
}

function missingRequestSpills(workspace: string, header: EvidenceEvent, rows: readonly EvidenceEvent[], monitorFingerprint: string,
  encoders: RequestEncoderRegistry): readonly RequestSpillBinding[] {
  const meta = parseRequestHeaderMeta(header.meta_json);
  if (meta === null || encoders.get(meta.encoderId, meta.encoderVersion) === null) return [];
  const resolution = resolveRequestSources({ ...meta, workspace, events: rows, inspectMissingSpills: true,
    expectedMonitorFingerprint: monitorFingerprint });
  const missing = resolution.failure?.missingSpills;
  if (resolution.failure?.kind !== "payload-missing" || !missing?.length || resolution.notes.length
    || resolution.projectionDigest !== meta.projectionDigest || resolution.sourceEventIds.length !== meta.sourceEventIds.length
    || resolution.sourceEventIds.some((id, index) => id !== meta.sourceEventIds[index])) return [];
  return missing;
}

function matchingErasureHistories(presence: ErasureHistory["presence"], bindings: readonly RequestSpillBinding[],
  lookup: (ref: RequestSpillBinding) => ErasureHistory | null): ErasureHistory[] {
  const proofs = bindings.map(lookup);
  if (presence === "missing" && proofs.some(proof => proof?.presence !== presence)) return [];
  if (presence === "present" && proofs.some(proof => proof?.presence === "missing")) throw new SubjectErasureLookupIncomplete();
  return proofs.filter((proof): proof is ErasureHistory => proof?.presence === presence);
}

function requestErasureHistories(snapshot: LoadedErasureSnapshot, requests: readonly RequestDerivationRow[], erasure: ErasureInputs,
  candidates: ReadonlyMap<string, readonly string[]>, encoders: RequestEncoderRegistry): RunRequestProof {
  const { workspace, events } = snapshot, { monitorFingerprint, anchored } = erasure;
  const headers = new Map(events.filter(row => row.event_type === "request/header").map(row => [row.id, row]));
  const eventIds = new Set(events.map(row => row.id));
  const references = readNominatedRequestSpills(workspace, events, new Set(candidates.keys()), monitorFingerprint);
  const cache = new Map<string, ErasureHistory | null>(), findings = new Map<string, ErasureHistory>();
  const lookup = (ref: RequestSpillBinding) => {
    const id = ref.carrierEventId, requestIds = candidates.get(id);
    if (requestIds === undefined) return null;
    if (!cache.has(id)) cache.set(id, findSubjectErasureHistory(workspace, events, ref, requestIds, monitorFingerprint));
    return cache.get(id) ?? null;
  };
  const checked = requests.map(request => {
    const header = headers.get(request.headerEventId);
    const meta = header && parseRequestHeaderMeta(header.meta_json);
    if (!header || !meta || (request.status !== "payload-missing" && request.status !== "reconstructed")) return request;
    if (meta.sourceEventIds.some(id => !eventIds.has(id))) throw new SubjectErasureLookupIncomplete();
    const missing = request.status === "payload-missing";
    const sources = new Set(meta.sourceEventIds);
    const absent = missing ? missingRequestSpills(workspace, header, events, monitorFingerprint, encoders) : [];
    if (missing && absent.length === 0) return request;
    const absentIds = new Set(absent.map(ref => ref.carrierEventId));
    const present = references.filter(ref => !absentIds.has(ref.carrierEventId) && sources.has(ref.carrierEventId) && sources.has(ref.commitmentEventId));
    const removals = matchingErasureHistories("missing", absent, lookup);
    const restorations = matchingErasureHistories("present", present, lookup);
    for (const proof of [...removals, ...restorations]) findings.set(proof.erasures[0]!.carrierEventId, proof);
    if (removals.length === 0) return request;
    return anchored ? { ...request, status: "payload-erased" as const, detail: "Not reconstructable: erased under a signed request." }
      : { ...request, detail: UNANCHORED_ERASURE };
  });
  return { requests: checked, ...formatErasureFindings([...findings.values()], anchored) };
}

function formatErasureFindings(histories: readonly ErasureHistory[], anchored: boolean): RunErasureFindings {
  const erasedReferences: ErasedRunReference[] = [], restoredAfterErasure: RestoredRunReference[] = [];
  const unanchoredErasureRecords: UnanchoredErasureRecord[] = [];
  for (const { presence, erasures } of histories) {
    const records = erasures.map((item, index) => ({ ...item, latest: index === erasures.length - 1 }));
    const latest = records.at(-1);
    if (!latest) continue;
    if (!anchored) unanchoredErasureRecords.push(...records.map(record => ({ ...record, presence })));
    else if (presence === "missing") erasedReferences.push(...records);
    else restoredAfterErasure.push({ reference: latest.carrierEventId, requestId: latest.requestId, erasedAt: new Date(latest.erasedTs).toISOString() });
  }
  return {
    ...(erasedReferences.length ? { erasedReferences } : {}),
    ...(restoredAfterErasure.length ? { restoredAfterErasure } : {}),
    ...(unanchoredErasureRecords.length ? { unanchoredErasureRecords } : {})
  };
}

function requestErasureCandidates(candidates: ReadonlyMap<string, readonly string[]>, rows: readonly EvidenceEvent[],
  requests: readonly RequestDerivationRow[]) {
  const headers = new Set(requests.filter(row => row.status === "reconstructed" || row.status === "payload-missing").map(row => row.headerEventId));
  const ids = new Set(rows.filter(row => headers.has(row.id)).flatMap(row => parseRequestHeaderMeta(row.meta_json)?.sourceEventIds ?? []));
  if ([...ids].some(id => id.includes(","))) return null; // The ordinary derivation's joined ID check cannot disambiguate commas.
  return new Map([...candidates].filter(([id]) => ids.has(id)));
}

async function runRequestDerivations(workspace: string, sessionId: string, captured: readonly EvidenceEvent[],
  erasure?: ErasureInputs): Promise<RunRequestProof> {
  const piAi = await import("../llm/providers/piAi/piAiAdapter.js");
  const encoders = await piAi.piAiEncodersFromEvents(captured) ?? undefined;
  const derivations = deriveRequestsFromEvents(workspace, captured, encoders);
  const requests = derivations.map(({ headerEventId, status, detail }) => ({ headerEventId, status, detail }));
  if (erasure === undefined || !requests.some(row => row.status === "reconstructed" || row.status === "payload-missing")
    || !erasure.rows.some(row => row.event_type === "user/attachment" && extractSpillRef(row.meta_json)?.v === 2)) return { requests };
  const nominated = findSubjectErasureCandidates(workspace, sessionId);
  if (!nominated) return { requests, erasureInspectionError: ERASURE_INSPECTION_INCOMPLETE };
  if (nominated.size === 0) return { requests };
  const candidates = requestErasureCandidates(nominated, erasure.rows, requests);
  if (candidates === null) return { requests, erasureInspectionError: ERASURE_INSPECTION_INCOMPLETE };
  if (candidates.size === 0) return { requests };
  const snapshot = storedErasureSnapshot(workspace, sessionId, erasure);
  // The legacy derivation compares source IDs joined on commas. A nominated erasure needs unambiguous IDs.
  if (snapshot === null || snapshot.events.some(row => row.id.includes(","))) return { requests, erasureInspectionError: ERASURE_INSPECTION_INCOMPLETE };
  try {
    return requestErasureHistories(snapshot, requests, erasure, candidates, encoders ?? DEFAULT_REQUEST_ENCODERS);
  } catch (error) {
    if (!(error instanceof SubjectErasureLookupIncomplete)) throw error;
    return { requests, erasureInspectionError: ERASURE_INSPECTION_INCOMPLETE };
  }
}

type CapturedRun = { inputs: AgentRunInputs; rewind: ReturnType<typeof readRewindVerifier> };

/** A target that is still open cannot stand in for a finished run. */
export const targetSessionOpen = (id: string): string => `Session ${id} is not closed and sealed`;

/** Another session of the folder is open or broke off. This says nothing about the session that is checked. */
export const otherSessionOpen = (id: string): string => `Session ${id} is not finalized; a complete-ledger verdict needs every other session closed and sealed`;

/** The other sessions of the folder that keep its check waiting, as the lines that the report names them with. */
export function waitingSessions(run: Pick<AgentRunVerification, "sessionId" | "unfinalizedSessions" | "sessionChainErrors">): readonly string[] {
  const errors = new Set(run.sessionChainErrors);
  return [...new Set(run.unfinalizedSessions)].filter(id => id !== run.sessionId).map(otherSessionOpen).filter(line => errors.has(line));
}

/** Whether this session is sound and only other open sessions can still hold up the folder check. */
export function soundBesideOpenSessions(run: AgentRunVerification): boolean {
  if (!run.ledgerOk || run.ledgerErrors.length || run.unsignedRowIds.length || run.payloadsNotEvaluated?.length
    || run.quarantinedSessions?.includes(run.sessionId) || run.erasureInspectionError !== undefined || runErasureRefusal(run) !== undefined
    || run.requests.some(({ status }) => status !== "reconstructed")) return false;
  return run.sessionChainErrors.length === 0 ? run.integrityOk : waitingSessions(run).length === run.sessionChainErrors.length;
}

function sessionVerificationFindings(workspace: string, sessionId: string, result: RunLedgerProof, live: boolean, batch?: CapturedRun) {
  // Another native session that is open or interrupted is unfinalized too: a cut session/close leaves that shape. A live
  // legacy session (a running Studio's gateway, sessionLiveness.ts) is named in both scopes and is never a chain error.
  const unfinished = [...result.sessions.open, ...result.sessions.interrupted];
  const otherLive = unfinished.filter(id => id !== sessionId);
  const unfinalizedSessions = [...new Set([...result.sessions.liveLegacy.map((open) => open.sessionId), ...otherLive])];
  const sessionChainErrors = live ? [] : otherLive.map(otherSessionOpen);
  const targetFinalized = result.sessions.closed.includes(sessionId);
  const finalizationErrors = live && !targetFinalized ? 1 : 0;
  if (finalizationErrors) {
    sessionChainErrors.push(`Session ${sessionId} is not closed and sealed; a verified prefix needs a finalized target`);
  }
  if (!live && unfinished.includes(sessionId)) sessionChainErrors.push(targetSessionOpen(sessionId));
  const { rows: sessionRows, errors, unread } = batch?.inputs ?? readAgentRunInputs(workspace, new Set([sessionId]), false)(sessionId);
  sessionChainErrors.push(...errors);
  // These checks read the details. Over details that did not open they would name faults the run does not have.
  if (!unread) {
    sessionChainErrors.push(...turnVerificationErrors(sessionRows));
    sessionChainErrors.push(...(batch ? batch.rewind(sessionId, sessionRows) : rewindVerificationErrors(workspace, sessionId, sessionRows)));
  }
  const replay = unread ? { receipt: null, problem: null } : readSessionReplayReceipt(sessionRows);
  if (replay.problem !== null) sessionChainErrors.push(replay.problem);
  return { unfinalizedSessions, sessionChainErrors, sessionRows, unread, replay, targetFinalized, finalizationErrors };
}

/** M2-3: a run passes only intact, anchored, complete, with no erasure finding and every one of its payloads evaluated. */
export function runPasses(run: { integrityOk: boolean; anchoredOk: boolean; scope: string; erasureFinding: boolean; payloadsNotEvaluated: readonly string[] }): boolean {
  return run.integrityOk && run.anchoredOk && run.scope === "complete-ledger" && !run.erasureFinding && run.payloadsNotEvaluated.length === 0;
}

function runErasureStatus(findings: RunErasureFindings, integrityOk: boolean, anchored: boolean, quarantined: boolean,
  ledgerStatus?: RunLedgerProof["status"]) {
  if (!integrityOk) return undefined;
  if (quarantined) return ledgerStatus;
  if (!anchored) return undefined;
  if (findings.restoredAfterErasure?.length) return RESTORED_AFTER_ERASURE;
  if (findings.erasedReferences?.length) return VERIFIED_WITH_ERASURE;
  return undefined;
}

async function verifyAgentRunSession(workspace: string, sessionId: string, result: RunLedgerProof, live: boolean,
  trust: TrustContext | undefined, reportErasures: boolean, batch?: CapturedRun): Promise<BatchAgentRunVerification> {
  const { unfinalizedSessions, sessionChainErrors, sessionRows, unread, replay, targetFinalized, finalizationErrors } =
    sessionVerificationFindings(workspace, sessionId, result, live, batch);
  const quarantined = result.quarantinedSessions ?? [];
  const unsignedRowIds = sessionRows.filter(event => event.writer_sig === UNSIGNED).map(event => event.id);
  const payloadsNotEvaluated = (result.payloadsNotEvaluated ?? []).filter(detail =>
    sessionRows.some(event => detail.startsWith(`Event ${event.id} payload not evaluated:`)));
  const { anchored, monitorFingerprint } = result.trustRoot;
  // The sealed history reader checks the target for either backend. `result.sessions.closed` lists SQLite records only.
  // Another open session says nothing about this one, so words that were erased here are looked up beside it too.
  const erasure = reportErasures && !live && monitorFingerprint !== null && result.chain.ok
    && unsignedRowIds.length === 0 && sessionChainErrors.length === waitingSessions({ sessionId, unfinalizedSessions, sessionChainErrors }).length && !result.payloadsNotEvaluated?.length
    ? { rows: sessionRows, monitorFingerprint, anchored, quarantined } : undefined;
  const { requests, ...findings }: RunRequestProof = unread
    ? { requests: sessionRows.filter(row => row.event_type === "request/header").map(row =>
      ({ headerEventId: row.id, status: "unreconstructable", detail: "protected metadata could not be authenticated" })) }
    : await runRequestDerivations(workspace, sessionId, sessionRows, erasure);
  const evidenceOk = result.chain.ok && unsignedRowIds.length === 0 && findings.erasureInspectionError === undefined
    && requests.every(request => request.status === "reconstructed" || request.status === "payload-erased");
  const integrityOk = evidenceOk && sessionChainErrors.length === 0;
  const status = runErasureStatus(findings, integrityOk, anchored, quarantined.length > 0, result.status);
  const erasureFinding = findings.erasedReferences !== undefined || findings.restoredAfterErasure !== undefined || findings.unanchoredErasureRecords !== undefined;
  const intactUnlessUnfinalized = evidenceOk && sessionChainErrors.length === finalizationErrors;
  // HP-56: evidence under a workspace identity this machine did not anchor at the path is never a plain pass.
  const anchoredOk = (trust === undefined || result.trustRoot.anchored) && !anchorNeedsPerson(result.headAnchor?.status);
  const scope = live && unfinalizedSessions.length > 0 ? "verified-prefix"
    : quarantined.length > 0 ? "ledger-with-quarantined-sessions" : "complete-ledger";
  return {
    sessionId,
    ok: runPasses({ integrityOk, anchoredOk, scope, erasureFinding, payloadsNotEvaluated }),
    prefixVerified: live && integrityOk && anchoredOk && scope === "verified-prefix" && payloadsNotEvaluated.length === 0,
    integrityOk,
    ledgerOk: result.chain.ok,
    ledgerErrors: result.chain.errors,
    sessionChainErrors,
    unsignedRowIds,
    ...(payloadsNotEvaluated.length > 0 ? { payloadsNotEvaluated } : {}),
    requests,
    ...findings,
    scope,
    unfinalizedSessions,
    ...(quarantined.length ? { quarantinedSessions: quarantined, rollbackChecked: result.rollbackChecked } : {}),
    ...(status ? { status } : {}),
    ...(result.headAnchor ? { headAnchor: result.headAnchor } : {}),
    ...(result.checkpointNotes ? { checkpointNotes: result.checkpointNotes } : {}),
    // Only the live scope requires a finalized target (P0-14); the strict verifier keeps its own rules.
    ...(live ? { targetFinalized, intactUnlessUnfinalized } : {}),
    trustRoot: result.trustRoot,
    ...(unread ? {} : { managedFloors: managedFloorsRecorded(sessionRows), harnessDigests: harnessDigestsRecorded(sessionRows), modelsAnswered: modelsAnswered(sessionRows) }),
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
  if (report.status === VERIFIED_WITH_ERASURE) return "INCOMPLETE RUN: input erased under a signed request";
  if (report.status === RESTORED_AFTER_ERASURE) return "INCOMPLETE RUN: erased input is present again";
  if (report.unanchoredErasureRecords?.length) return "INCOMPLETE RUN: signed erasure record has no monitor pin";
  if (report.status === VERIFIED_WITH_QUARANTINE && (report.erasedReferences?.length || report.restoredAfterErasure?.length)) {
    return "INCOMPLETE RUN: signed erasure and quarantined sessions";
  }
  if (report.erasedReferences?.length || report.restoredAfterErasure?.length) return "RUN VERIFICATION FAILED";
  if (report.payloadsNotEvaluated?.length) return `NOT EVALUATED: ${report.payloadsNotEvaluated.length} payload(s) could not be read (the vault holding their key is locked), so the run is not verified`;
  if (report.status === VERIFIED_WITH_QUARANTINE && report.trustRoot.anchored) return "VERIFIED WITH QUARANTINED SESSIONS";
  if (report.scope === "verified-prefix") {
    if (report.prefixVerified) return `VERIFIED PREFIX (not finalized: ${(report.unfinalizedSessions ?? []).map(id => oneLineText(id)).join(", ")})`;
    return report.integrityOk ? "NOT VERIFIED: UNANCHORED PREFIX (prefix integrity verified, authorship not)" : "NOT VERIFIED";
  }
  if (report.ok) return "VERIFIED";
  return report.integrityOk && !report.trustRoot.anchored ? "NOT VERIFIED: UNANCHORED (integrity verified, authorship not)" : "NOT VERIFIED";
}

/**
 * The status a caller that refuses an erasure finding names. An unanchored erasure record and a request counted as erased
 * carry no verifier status of their own, so each gets a name here and is never reported under a plain one.
 */
export function runErasureStatusName(report: RunErasureFindings & { readonly status?: string }): string {
  return report.status ?? (report.unanchoredErasureRecords?.length ? "unanchored-erasure-record" : "erasure-finding");
}

/** Why a caller that needs a fully verified run leaves this session out because of an erasure finding. */
export function runErasureRefusal(report: RunErasureFindings & { readonly requests?: readonly RequestDerivationRow[] }): string | undefined {
  if (report.restoredAfterErasure?.length) return "A model input erased under a signed request is present again.";
  const erased = "A model input was erased under a signed request. AMC could not rebuild the recorded model request.";
  if (report.erasedReferences?.length) return erased;
  if (report.unanchoredErasureRecords?.length) return "A signed erasure record names a model input. Its monitor key needs an independent pin.";
  // Fail closed: a request counted as erased is an erasure finding even if no erasure record above was listed.
  if (report.requests?.some(request => request.status === "payload-erased")) return erased;
  return undefined;
}

function describeRunErasureFindings(report: RunErasureFindings): string[] {
  const lines = (report.erasedReferences ?? []).map(erased =>
    `  ! ${oneLineText(erased.carrierEventId)}: ${erased.latest ? "payload erased" : "payload previously erased"} under signed request ${oneLineText(erased.requestId)} on ${new Date(erased.erasedTs).toISOString()}`);
  for (const restored of report.restoredAfterErasure ?? []) {
    lines.push(`  ! ${oneLineText(restored.reference)}: this input was erased under signed request ${oneLineText(restored.requestId)} on ${oneLineText(restored.erasedAt)} and is present again`);
  }
  for (const record of report.unanchoredErasureRecords ?? []) {
    const detail = record.presence === "present" ? `${UNANCHORED_ERASURE} ` : "";
    lines.push(`  ! ${oneLineText(record.carrierEventId)}: ${detail}Unanchored erasure record for request ${oneLineText(record.requestId)}.`);
  }
  if (report.erasureInspectionError !== undefined) lines.push(`  ! ${oneLineText(report.erasureInspectionError)}`);
  return lines;
}

/** What to do when another session is not finalized; an interrupted session from an earlier build is the usual cause after an upgrade. */
const UNFINALIZED_NEXT_STEP = "  Next: amc session verify lists which of these sessions were interrupted. Close an interrupted one with "
  + "amc session recover <id> --close, or finish an open one with amc agent-loop run --session <id>, then verify again.";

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
    `  managed floor       ${report.managedFloors === undefined ? "not read" : report.managedFloors.length ? report.managedFloors.join("; ") : "no managed floor recorded"}`,
    // HP-35: more than one digest means the harness changed between two compositions of this session.
    `  harness record      ${report.replay !== undefined ? "recorded replay (see source and replay digests below)"
      : report.harnessDigests === undefined ? "not read"
      : report.harnessDigests.length ? report.harnessDigests.join("; ") : "no harness record (session from before harness records)"}`,
    ...(report.modelsAnswered ?? []).map(({ providerId, asked, answered, requests }) => `  model               asked ${asked}, ${
      answered === null ? `${providerId} did not say which one answered` : `answered ${answered} (the name that ${providerId} gave)`}, ${requests} request(s)`),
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
  if (report.scope === "complete-ledger" && report.unfinalizedSessions?.length) lines.push(UNFINALIZED_NEXT_STEP);
  for (const request of report.requests) {
    if (request.status === "reconstructed") continue;
    lines.push(`  ! ${oneLineText(request.headerEventId)}: ${request.status}${request.detail === null ? "" : ` — ${oneLineText(request.detail, 1024)}`}`);
  }
  lines.push(...describeRunErasureFindings(report));
  return lines.join("\n");
}
