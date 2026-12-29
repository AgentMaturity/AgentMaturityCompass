/**
 * Resume and fork signed native sessions across processes (AMC-1511).
 *
 * A session written by process A can be continued by process B only through
 * this module. Before B appends anything it checks the following, in this
 * order, and each refusal happens BEFORE any model or tool dispatch:
 *
 *   MISSING             no sessions row for that id
 *   SEALED              the session was closed; its final hash is signed and
 *                       nothing may follow it — fork it instead
 *   UNSUPPORTED_FORMAT  a row carries an envelope version this writer does not
 *                       speak. Formats evolve by REFUSING the unknown and, when
 *                       a migration exists, by appending a `session/migration`
 *                       receipt that names the source rows — signed bytes are
 *                       never rewritten in place. Legacy sessions without signed
 *                       ownership are refused; JSONL uses a separate writer mutex.
 *   TAMPERED            the per-session chain (seq / prevSessionEventHash) or
 *                       the ledger's own hash/signature verification fails
 *   AGENT_MISMATCH      the requested agent differs from the signed session/open identity
 *   ROLLBACK_DETECTED   the session journal is older than this machine's mark, or
 *   FORK_DETECTED       holds other bytes at the marked sequence (P2-12)
 *   LIVE_WRITER         signed ownership still belongs to a live local process,
 *                       or a remote/unknown process whose death cannot be proved.
 *                       A turn seal and an elapsed timeout never release a writer;
 *                       only an explicit `takeover` with a stated reason claims
 *                       one whose lease lapsed one lease ago (P2-12).
 *   UNRECOVERED         recovery ran and did not reach RECOVERED
 *
 * What resumes is the SAME session: B's first row is `session/resume`, chained
 * onto A's last row, so the handover is signed evidence and A's signatures are
 * untouched. Byte-consistent history is a property of the ledger, not of this
 * module: B reads the rows A wrote.
 */
import { recordForkAfterRewind, rewindForFork } from "./sessionRewindEvidence.js";
import { randomUUID } from "node:crypto";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import type { SessionEventStore } from "../persistence/sessionEventStore.js";
import { verifyLedgerIntegrity, verifyNativeSessionContinuation } from "../ledger/ledgerVerification.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import type { EvidenceEvent, RuntimeName } from "../types.js";
import { hasUnsettledCompaction, settleInterruptedCompactions } from "./compactionRecovery.js";
import { FORK_TOKEN_COUNTS_AUDIT, sessionTokenCounts } from "./sessionTokenCounts.js";
import { recoverSession, type RecoveryClaimant, type RecoveryReport } from "./sessionRecovery.js";
import { SessionService } from "./sessionService.js";
import { recordHandoffNote } from "./handoffNote.js";
import { startNativeSessionService } from "./nativeSessionService.js";
import { nativeLeaseFields } from "../leases/nativeRunIdentity.js";
import type { SessionLineage } from "./sessionApiTypes.js";
import { assertSessionOwnerAvailable, readSessionWriter, SessionWriterRefused, type WriterTakeover } from "./sessionOwnership.js";
import { AntiRollbackError } from "../keys/highWater.js";
import type { InterruptedCallOutcome } from "./resumeRules.js";
import { assertSessionJournalCurrent, markSessionJournal } from "./writerFence.js";
import { extractEnvelope, SESSION_ENVELOPE_META_KEY, SESSION_GENESIS } from "./sessionTypes.js";
import { openHistoryReader, SessionHistoryRefused } from "./sessionHistoryReader.js";
import { lastFinishedTurn, selectForkPrefix, prepareForkConversation, copyForkConversation } from "./forkConversation.js";
import { prepareForkWords, type ForkWords } from "./forkWords.js";
import { answerWriters } from "./answerWriters.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import { authenticateJsonlContinuation, jsonlNativeContinuationPreflight, type AuthenticatedJsonlContinuation } from "./jsonlContinuation.js";
import { realpathSync } from "node:fs";
import { canonicalize } from "../utils/json.js";
import { copyOfRows, placeInCopy } from "./chatCopyRow.js";
import { loadCompleteSessionEventHistory, loadScopedSessionEventHistory, loadSessionEventHistory } from "./sessionEventHistory.js";
import { sessionResumeNotice, type SessionResumeNotice } from "./sessionOrphanDisposition.js";
import { closedToolsRow, SKILL_TOOLS_CLOSED_AUDIT, toolsClosedEarlier } from "../skills/skillEvidence.js";
import { assertSessionContinuationConfiguration, assertSessionContinuationControls, SessionContinuationControlRefused, type ContinuationControlRefusal } from "./sessionContinuationControls.js";

export const SESSION_ENVELOPE_VERSION = 1;
const DEFAULT_STALE_AFTER_MS = 60_000;

export type ResumeRefusal = "MISSING" | "SEALED" | "UNSUPPORTED_FORMAT" | "TAMPERED" | "ROLLBACK_DETECTED" | "FORK_DETECTED" | "AGENT_MISMATCH"
  | "LIVE_WRITER" | "UNRECOVERED" | "SKILL_TOOLS_UNKNOWN" | ContinuationControlRefusal;

export class SessionResumeRefused extends Error {
  constructor(readonly code: ResumeRefusal, message: string, readonly details: readonly string[] = []) {
    super(`${code}: ${message}`);
    this.name = "SessionResumeRefused";
  }
}

interface OpenIdentity {
  readonly runtime?: RuntimeName;
  readonly agentId: string;
  readonly harnessVersion: string;
  readonly compositionDigest: string;
  readonly policyDigest: string;
  /** See assertSessionContinuationConfiguration: a session a skill turn opened before UX-02. */
  readonly legacyCompositionDigest?: (openingSkills: readonly string[]) => string;
}

export interface ResumeSessionParams extends OpenIdentity {
  readonly workspace: string;
  readonly sessionId: string;
  readonly claimant: RecoveryClaimant;
  /** How old an unsealed tail must be before it is taken over. Default 60s. */
  readonly staleAfterMs?: number;
  readonly store?: SessionEventStore;
  /** Claim a remote or unresponsive writer whose lease lapsed one lease ago; the reason is recorded in the claim row. */
  readonly takeover?: { readonly reason: string };
}

export interface ResumeReport {
  readonly verdict: "RESUMED";
  readonly sessionId: string;
  readonly observedHeadEventId: string;
  readonly resumedAfterSeq: number;
  /** Present when the tail was a crash and recovery closed it first. */
  readonly recovery: RecoveryReport | null;
  /** Unrelated sessions whose incomplete lifecycle was isolated during authentication. */
  readonly orphanSessions?: SessionResumeNotice;
  /** How each interrupted call was settled after resume (P2-12), when the caller ran `reconcileInterruptedCalls`. */
  readonly interruptedCalls?: readonly InterruptedCallOutcome[];
  /** Automatic compactions a crash or failure interrupted, settled on this resume (PI-025); absent when none. */
  readonly interruptedCompactions?: number;
}

export interface ForkSessionParams extends OpenIdentity {
  readonly leaseToken?: string;
  readonly workspace: string;
  readonly parentSessionId: string;
  /** Inclusive sealed parent turn, or the last finished one while a newer answer has no end; omit to snapshot its latest complete conversation. */
  readonly forkTurn?: number | "finished";
  /** Explicit legacy operation: record lineage without inheriting model context. */
  readonly inheritConversation?: boolean;
  /** Copy only the words, as text that every AI can read, instead of the exact conversation (./forkWords.ts). */
  readonly words?: ForkWords;
  /** Who answers in the copy. Some steps can go back only to the AI that took them (./forkConversation.ts). */
  readonly ai?: { readonly provider: string; readonly model: string };
  /** HL-22: a handoff note recorded once as the lineage-only child's first conversation row (./handoffNote.ts). */
  readonly handoffNote?: string;
  readonly claimant: RecoveryClaimant;
  readonly store?: SessionEventStore;
}

function meta(row: EvidenceEvent): Record<string, unknown> {
  try { return JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; }
}

/** Every enveloped row, with a refusal for any envelope version we do not speak. */
function envelopedRows(rows: readonly EvidenceEvent[]): EvidenceEvent[] {
  const out: EvidenceEvent[] = [];
  for (const row of rows) {
    // The version is read RAW, before validation: `extractEnvelope` returns
    // null for any version it does not recognise, which would let a future
    // format slip through as "not enveloped" and be judged as tampering instead.
    const raw = meta(row)[SESSION_ENVELOPE_META_KEY];
    if (raw && typeof raw === "object" && (raw as { v?: unknown }).v !== SESSION_ENVELOPE_VERSION) {
      throw new SessionResumeRefused(
        "UNSUPPORTED_FORMAT",
        `row ${row.id} carries session envelope v${String((raw as { v?: unknown }).v)}; this writer speaks v${SESSION_ENVELOPE_VERSION} and does not rewrite signed rows`
      );
    }
    const envelope = extractEnvelope(row.meta_json);
    if (envelope === null) continue;
    out.push(row);
  }
  return out;
}

/** Mirror of the verifier's per-session chain rule; a break is TAMPERED. */
function assertChainIntact(sessionId: string, rows: readonly EvidenceEvent[]): void {
  let expectedSeq = 0;
  let expectedPrev: string = SESSION_GENESIS;
  for (const row of rows) {
    const envelope = extractEnvelope(row.meta_json)!;
    if (envelope.sessionId !== sessionId || envelope.seq !== expectedSeq || envelope.prevSessionEventHash !== expectedPrev) {
      throw new SessionResumeRefused("TAMPERED", `per-session chain breaks at row ${row.id} (seq ${String(envelope.seq)}, expected ${expectedSeq})`);
    }
    expectedSeq += 1;
    expectedPrev = row.event_hash;
  }
}

/** The ledger's own hash/signature verdict; refused on any chain error. */
function assertLedgerVerifies(workspace: string, sessionId: string, allowIncompleteLegacy: boolean, allowUnrelatedOrphans: boolean): void {
  // A writer's preflight: recording goes on after an incident, so the ledger is not compared with its checkpoints here.
  const verdict = allowIncompleteLegacy ? verifyNativeSessionContinuation(workspace, sessionId, { isolateSessionOrphans: allowUnrelatedOrphans })
    : verifyLedgerIntegrity(workspace, { checkpointComparison: false });
  if (!verdict.chain.ok) {
    throw new SessionResumeRefused("TAMPERED", "the evidence ledger does not verify", verdict.chain.errors);
  }
}

function verifiedRows(params: { workspace: string; sessionId: string; store: SessionEventStore }, allowSealed: boolean, allowUnrelatedOrphans = true,
  preserveStored = false): EvidenceEvent[] {
  if (params.store.backendId === "jsonl") return authenticateJsonlContinuation({ ...params, allowSealed, isolateOrphans: allowUnrelatedOrphans }).rows;
  const record = params.store.readSessionRecord(params.sessionId);
  if (record === null) throw new SessionResumeRefused("MISSING", `no session ${params.sessionId} in this workspace`);
  if (!allowSealed && (record.session_seal_sig !== null || record.ended_ts !== null)) {
    throw new SessionResumeRefused("SEALED", `session ${params.sessionId} is sealed; fork it to continue from it`);
  }
  const stored = params.store.readSessionEvents(params.sessionId);
  const opened = stored.map(row => evidenceWithOpenedMetadata(params.workspace, row));
  const rows = envelopedRows(opened);
  if (rows.length === 0) throw new SessionResumeRefused("MISSING", `session ${params.sessionId} has no enveloped rows`);
  assertChainIntact(params.sessionId, rows);
  assertLedgerVerifies(params.workspace, params.sessionId, !allowSealed || allowUnrelatedOrphans, allowUnrelatedOrphans);
  if (!preserveStored) return rows;
  const accepted = new Set(rows);
  return stored.filter((_, index) => accepted.has(opened[index]!));
}

/** Rows after the last turn/seal: the part no seal commits to yet. */
function unsealedTail(rows: readonly EvidenceEvent[]): EvidenceEvent[] {
  let lastSeal = -1;
  rows.forEach((row, index) => { if (row.event_type === "turn/seal") lastSeal = index; });
  return rows.slice(lastSeal + 1);
}

/** Read-only view for the checks; the writer store opens only once they pass. */
function withReadOnlyStore<T>(params: { workspace: string; store?: SessionEventStore }, use: (store: SessionEventStore) => T): T {
  const reader = openHistoryReader(params.workspace);
  try {
    if (params.store && (params.store.backendId !== reader.backend || realpathSync(params.store.workspace) !== reader.workspace)) {
      throw new SessionResumeRefused("TAMPERED", "the supplied store does not address the original selected workspace/backend");
    }
    return use(params.store ?? reader.store);
  } finally { reader.store.close(); }
}

/** P1-08's anti-rollback floor for the session journal (P2-12), decided from the rows just verified. */
function assertJournalCurrent(params: { workspace: string; sessionId: string }, rows: readonly EvidenceEvent[]): void {
  try { assertSessionJournalCurrent(params.workspace, params.sessionId, rows); }
  catch (error) {
    if (error instanceof AntiRollbackError) throw new SessionResumeRefused(error.code, error.message);
    throw error;
  }
}

function assertResumeAgent(rows: readonly EvidenceEvent[], agentId: string): void {
  const opened = rows.find(row => row.event_type === "session/open");
  if (opened === undefined || meta(opened).agentId !== agentId) {
    throw new SessionResumeRefused("AGENT_MISMATCH", "resume requires the agent recorded in session/open; inspect the session and select that agent explicitly");
  }
}

/** The tools a skill closed in these rows. Read before anything is written: a chat whose limits AMC cannot read does not go on. */
function closedTools(workspace: string, rows: readonly EvidenceEvent[], markersOnly = false): readonly string[] {
  try {
    const opened = rows.map(row => evidenceWithOpenedMetadata(workspace, row));
    // The web restriction is always recorded in a closure marker. A fresh child takes no skill text.
    return toolsClosedEarlier(markersOnly ? opened.filter(row => row.meta_json.includes(SKILL_TOOLS_CLOSED_AUDIT)) : opened);
  }
  catch (error) { throw new SessionResumeRefused("SKILL_TOOLS_UNKNOWN", error instanceof Error ? error.message : String(error)); }
}

/** Refuse a different signed identity before a caller starts an external MCP server. */
export function assertSessionResumeAgent(params: { workspace: string; sessionId: string; agentId: string }): void {
  withReadOnlyStore(params, store => assertResumeAgent(verifiedRows({ ...params, store }, false), params.agentId));
}

export function resumeSession(params: ResumeSessionParams, { allowUnrelatedOrphans = true }: { readonly allowUnrelatedOrphans?: boolean } = {}):
  { service: SessionService; report: ResumeReport; closedTools: readonly string[] } {
  const staleAfterMs = params.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  let recovery: RecoveryReport | null = null;
  let jsonl: AuthenticatedJsonlContinuation | null = null;
  let orphanSessions: SessionResumeNotice | undefined;

  // 1. Verify and classify through a read-only handle: no writer lock is held
  //    while the answer may still be "refuse".
  let rows = withReadOnlyStore(params, (store) => {
    if (store.backendId === "jsonl") {
      jsonl = authenticateJsonlContinuation({ ...params, store, isolateOrphans: allowUnrelatedOrphans });
      return jsonl.rows;
    }
    return verifiedRows({ workspace: params.workspace, sessionId: params.sessionId, store }, false, allowUnrelatedOrphans);
  });
  // Check identity before ownership takeover or crash recovery can append rows.
  assertResumeAgent(rows, params.agentId);
  assertJournalCurrent(params, rows);
  const closed = closedTools(params.workspace, rows);
  if (!jsonl) {
    // SQLite's chain verifier alone does not pin the replacement composition or
    // reconstruct a missing parent controller. Authenticate the full original
    // store so a child's apparently ordinary root-agent opening cannot hide its
    // parent's grant/stop boundary. This is not used by read-only fork lineage.
    const historyOptions = { workspace: params.workspace };
    const scoped = allowUnrelatedOrphans ? loadScopedSessionEventHistory(historyOptions, "continuation", params.sessionId) : null;
    const rawHistory = scoped?.history ?? loadCompleteSessionEventHistory(historyOptions);
    const history = { ...rawHistory, events: rawHistory.events.map(row => evidenceWithOpenedMetadata(params.workspace, row)) };
    if (scoped) orphanSessions = sessionResumeNotice(scoped.findings);
    const current = history.events.filter(row => row.session_id === params.sessionId);
    if (history.backend !== "sqlite" || current.at(-1)?.event_hash !== rows.at(-1)?.event_hash) {
      // Rows after the ones that were just checked: another program writes in this session. Anything else is another history.
      if (history.backend === "sqlite" && current.some(row => row.event_hash === rows.at(-1)?.event_hash)) throw new SessionResumeRefused("LIVE_WRITER", "another writer added to this session while it was read");
      throw new SessionResumeRefused("TAMPERED", "the authenticated continuation history changed before control inspection");
    }
    if (params.runtime !== undefined && history.sessions.find(record => record.session_id === params.sessionId)?.runtime !== params.runtime) {
      throw new SessionResumeRefused("AGENT_MISMATCH", "resume requires the original native runtime");
    }
    try {
      assertSessionContinuationConfiguration(current, params);
      assertSessionContinuationControls(history, params.sessionId);
    } catch (error) {
      if (error instanceof SessionContinuationControlRefused) throw new SessionResumeRefused(error.code, error.message);
      throw error;
    }
  }
  let takeover: WriterTakeover | null;
  try { takeover = assertSessionOwnerAvailable(rows[rows.length - 1]!, params.takeover); }
  catch (error) {
    if (error instanceof SessionWriterRefused) throw new SessionResumeRefused(error.code === "LIVE_WRITER" ? "LIVE_WRITER" : "UNSUPPORTED_FORMAT", error.message);
    throw error;
  }
  const tail = unsealedTail(rows);
  // endTurn is not a seal: a crash between them still needs a recovery receipt.
  const openTurn = tail.some((row) => row.event_type === "turn/start");
  if (openTurn) {
    // 2. A crash after a side effect: recovery (its own writer, released when
    //    it returns) closes the turn synthetically and records what is unknown.
    //    Nothing is re-executed.
    // An open turn whose writer is active and may be replaced without a takeover: its process on this computer was just seen to be gone.
    const gone = takeover === null ? readSessionWriter(rows[rows.length - 1]!) : null;
    recovery = recoverSession({ workspace: params.workspace, sessionId: params.sessionId, claimant: params.claimant, staleAfterMs,
      ...(params.store ? { store: params.store } : {}), ...(takeover === null ? {} : { takeover: { reason: takeover.reason } }),
      ...(gone?.state === "active" ? { observedExit: gone } : {}) });
    if (recovery.verdict !== "RECOVERED") {
      throw new SessionResumeRefused("UNRECOVERED", `crash recovery ended ${recovery.verdict}${recovery.reason ? `: ${recovery.reason}` : ""}`);
    }
    // Recovery released its own claim, so the resume below claims a released owner: no takeover is left to record.
    takeover = null;
    rows = withReadOnlyStore(params, (store) => verifiedRows({ workspace: params.workspace, sessionId: params.sessionId, store }, false, allowUnrelatedOrphans));
  }
  const head = rows[rows.length - 1]!;
  // This machine accepted this head: an older journal restored later, or a fork of it, is refused from now on.
  markSessionJournal(params.workspace, params.sessionId, head);

  // Re-authenticate under the JSONL mutex, before append descriptors are opened.
  // The SQLite path retains its existing immediate-transaction head fence.
  const checked = { ...params, expectedHeadEventHash: head.event_hash };
  const beforeWriterOpen = allowUnrelatedOrphans ? jsonlNativeContinuationPreflight(checked, notice => { orphanSessions = notice; })
    : () => { authenticateJsonlContinuation({ ...checked, isolateOrphans: false }); };
  const store = params.store ?? openSessionEventStore(params.workspace, undefined, jsonl ? { beforeWriterOpen } : {});
  try {
    if (jsonl && params.store) beforeWriterOpen();
    const service = new SessionService(params.workspace, store);
    service.attach({
      sessionId: params.sessionId,
      runtime: params.runtime ?? head.runtime,
      agentId: params.agentId,
      harnessVersion: params.harnessVersion,
      compositionDigest: params.compositionDigest,
      policyDigest: params.policyDigest,
      claimant: params.claimant,
      observedHeadEventId: head.id,
      observedHeadEventHash: head.event_hash,
      ...(takeover === null ? {} : { takeover })
    });
    if (jsonl) {
      const boundary = { auditType: "NATIVE_JSONL_RESUME_BOUNDARY", agentId: params.agentId,
        version: 1, originalSessionId: params.sessionId, observedHeadEventId: head.id,
        continuation: "new-explicit-turn-only", pendingInputIds: (jsonl as AuthenticatedJsonlContinuation).pendingInputIds,
        unknownToolCallIds: (jsonl as AuthenticatedJsonlContinuation).unknownToolCallIds,
        unsettledRequestIds: (jsonl as AuthenticatedJsonlContinuation).unsettledRequestIds,
        retainedOutput: "not-decrypted-by-recovery" };
      service.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(boundary), meta: boundary });
    }
    const interruptedCompactions = settleInterruptedCompactions(service);
    return {
      service,
      closedTools: closed,
      report: {
        verdict: "RESUMED",
        sessionId: params.sessionId,
        observedHeadEventId: head.id,
        resumedAfterSeq: extractEnvelope(head.meta_json)!.seq,
        recovery,
        ...(orphanSessions === undefined ? {} : { orphanSessions }),
        ...(interruptedCompactions === 0 ? {} : { interruptedCompactions })
      }
    };
  } catch (error) {
    if (params.store === undefined) store.close();
    if (error instanceof SessionWriterRefused) throw new SessionResumeRefused(error.code === "LIVE_WRITER" ? "LIVE_WRITER" : "UNRECOVERED", error.message);
    throw error;
  }
}

/** A fresh signed conversation snapshot at a verified parent prefix. Parent rows are never written. */
export function forkSession(params: ForkSessionParams): { service: SessionService; parent: SessionLineage; closedTools: readonly string[] } {
  const prepared = (() => {
    try {
      return withReadOnlyStore(params, store => {
        const { workspace, parentSessionId } = params;
        const isolateOrphans = params.store === undefined;
        const stored = verifiedRows({ workspace, sessionId: parentSessionId, store }, true, isolateOrphans, true);
        const all = stored.map(row => evidenceWithOpenedMetadata(workspace, row));
        const history = isolateOrphans ? loadScopedSessionEventHistory({ workspace }, "continuation", parentSessionId).history
          : loadSessionEventHistory({ workspace, sessionId: parentSessionId });
        // Authenticate the actual selected rows too: a supplied store is not authority to change their roles or metadata.
        const persisted = history.events.filter(row => row.session_id === parentSessionId
          && extractEnvelope(evidenceWithOpenedMetadata(workspace, row).meta_json) !== null);
        // A parent that is still being written can have more rows by now.
        if (canonicalize(stored) !== canonicalize(persisted.slice(0, stored.length))) {
          throw new SessionResumeRefused("TAMPERED", "the supplied parent rows differ from authenticated persisted history");
        }
        // A fork inherits the parent's conversation and lineage: only the agent that opened the parent may fork it.
        assertResumeAgent(all, params.agentId);
        if (params.inheritConversation !== undefined && typeof params.inheritConversation !== "boolean") {
          throw new SessionResumeRefused("UNSUPPORTED_FORMAT", "inheritConversation must be a boolean");
        }
        // Continuing the conversation keeps the controls resume enforces: a session a parent or hook stopped, a
        // delegated one, or one with an unresolved child is refused. A lineage-only fork carries no conversation, but one
        // that starts from a handoff note carries the parent's work on (HL-22), so it is refused the same way.
        if (params.inheritConversation !== false || params.handoffNote !== undefined) {
          const complete = isolateOrphans ? history : loadCompleteSessionEventHistory({ workspace });
          const events = complete.events.map(row => evidenceWithOpenedMetadata(workspace, row));
          try { assertSessionContinuationControls({ ...complete, events }, parentSessionId); }
          catch (error) { throw error instanceof SessionContinuationControlRefused ? new SessionResumeRefused(error.code, error.message) : error; }
        }
        // HL-22: a note continues the parent's work, so a parent whose writer is still live is refused as resume refuses it.
        if (params.handoffNote !== undefined && readSessionWriter(all.at(-1)!)?.state === "active") {
          try { assertSessionOwnerAvailable(all.at(-1)!); }
          catch (error) { throw error instanceof SessionWriterRefused ? new SessionResumeRefused("LIVE_WRITER", error.message) : error; }
        }
        // HP-06: a fork of a rewound parent continues from the rewind's turn and cites it (./sessionRewindEvidence.ts).
        const { words } = params;
        const rewind = params.inheritConversation === false || typeof params.forkTurn === "number" || words?.upTo !== undefined ? null : rewindForFork(params.workspace, params.parentSessionId, all);
        const finished = params.forkTurn === "finished" ? lastFinishedTurn(all) : params.forkTurn, upTo = rewind?.toTurn ?? finished;
        if (params.forkTurn === "finished" && finished === 0) throw new SessionResumeRefused("UNRECOVERED", "no answer of this chat is finished yet, so there is nothing to copy");
        const copied = words === undefined ? null : prepareForkWords(workspace, upTo === undefined ? all : selectForkPrefix(all, upTo).rows, words);
        // An answer that is still being written is not finished. One whose process is gone will never be, so it stays out.
        if (copied?.openTurn) {
          try { assertSessionOwnerAvailable(all.at(-1)!); }
          catch (error) { throw error instanceof SessionWriterRefused ? new SessionResumeRefused("LIVE_WRITER", error.message) : error; }
        }
        const selected = copied ?? (params.inheritConversation === false ? { rows: all, forkTurn: undefined } : selectForkPrefix(all, upTo));
        // HL-23: a summary step left half done (a crash, or an evidence or contract failure that aborted it) stays unsettled
        // after `amc session recover`; resume settles it.
        if (params.inheritConversation !== false && copied === null && hasUnsettledCompaction(selected.rows)) throw new SessionResumeRefused("UNRECOVERED",
          `session ${params.parentSessionId} has an unsettled automatic compaction (interrupted or failed); resume it once to settle it, then fork again`);
        const parts = copied?.parts ?? (params.inheritConversation === false ? [] : prepareForkConversation(params.workspace, selected.rows, params.ai));
        const last = selected.rows.at(-1)!;
        const parent: SessionLineage = { sessionId: params.parentSessionId, finalEventHash: last.event_hash,
          seq: extractEnvelope(last.meta_json)!.seq, ...(selected.forkTurn === undefined ? {} : { forkTurn: selected.forkTurn }) };
        // PXA-12: the parent's measured counts at the fork point travel with the inherited conversation. They count another
        // AI's request, so a copy of the words starts without any.
        const tokenCounts = params.inheritConversation === false || copied !== null ? null : sessionTokenCounts(selected.rows);
        // The words keep the skill's text, so its limits go along: up to the last copied word, or all of them with a note.
        const carried = params.handoffNote !== undefined ? all : all.slice(0, all.findIndex(row => row.id === parts.at(-1)?.source.id) + 1);
        const closed = closedTools(workspace, carried);
        // Even a lineage-only fork or rewind cannot give a web chat new tools.
        const web = !closed.includes("amc:web-only") && closedTools(workspace, all, carried.length === 0).includes("amc:web-only");
        return { parent, parts, writers: answerWriters(all), tokenCounts, rewind, closed: web ? [...closed, "amc:web-only"] : closed, folderCopy: copyOfRows(all) };
      });
    } catch (error) {
      if (error instanceof SessionHistoryRefused) throw new SessionResumeRefused(
        error.code === "UNSUPPORTED_FORMAT" || error.code === "MISSING" ? error.code : error.code === "UNSEALED" ? "UNRECOVERED" : "TAMPERED", error.message);
      throw error;
    }
  })();
  const opening = { sessionId: randomUUID(), runtime: params.runtime, agentId: params.agentId, harnessVersion: params.harnessVersion,
    compositionDigest: params.compositionDigest, policyDigest: params.policyDigest, parent: prepared.parent,
    ...nativeLeaseFields(params.workspace, params.agentId, params.leaseToken) };
  const service = params.store === undefined ? startNativeSessionService(params.workspace, opening)
    : new SessionService(params.workspace, params.store);
  try {
    if (params.store !== undefined) service.open(opening);
    if (prepared.rewind !== null) recordForkAfterRewind(service, prepared.rewind);
    if (prepared.closed.length > 0) { // before the words that carry the skill's text
      const row = closedToolsRow(prepared.parent.sessionId, opening.sessionId, prepared.closed);
      service.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row });
    }
    placeInCopy(service, prepared.folderCopy); // it goes on in the copy of the folder that the parent worked in
    copyForkConversation(redactingSessionFor(service), prepared.parts, prepared.writers);
    if (params.handoffNote !== undefined) {
      if (params.inheritConversation !== false) throw new SessionResumeRefused("UNSUPPORTED_FORMAT", "a handoff note opens a lineage-only child; no conversation is copied with it");
      recordHandoffNote(redactingSessionFor(service), params.handoffNote, prepared.parent.sessionId);
    }
    if (prepared.tokenCounts !== null) {
      const inherited = { auditType: FORK_TOKEN_COUNTS_AUDIT, version: 1, parentSessionId: prepared.parent.sessionId, counts: prepared.tokenCounts };
      service.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(inherited), meta: inherited });
    }
    return { service, parent: prepared.parent, closedTools: prepared.closed };
  } catch (error) {
    // Retain failed child evidence without returning a partially copied context.
    try { service.close({ reason: "fork_failed" }); } catch { service.disposeWithoutClosing(); }
    throw error;
  }
}
