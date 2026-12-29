/**
 * The per-row and per-session halves of SQLite ledger verification, split from ledgerVerification.ts so a session start
 * can run them over the rows after its verified mark (sessionStartMark.ts) as well as over the whole store.
 */
import { verifyHexDigestAny } from "../crypto/keys.js";
import { inCheckPass } from "../utils/checkPass.js";
import { sha256Hex } from "../utils/hash.js";
import { buildRetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { verifyEvidencePayload } from "./retentionVerification.js";
import { evidenceForSessionVerification, openSealedMetadata, recomputeEventHash } from "./encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "./encryption/protectedProfile.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { readSessionWriter } from "../session/sessionOwnership.js";
import { describeSessionOrphan, findSessionLifecycleOrphans, sealedEndProblems, sessionLifecycleIdentityErrors, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { resolveSessionOrphanDispositions, type SessionOrphanFinding } from "../session/sessionOrphanDisposition.js";
import { verifySqliteSessionSeal } from "../session/sqliteSessionSealVerification.js";
import { sessionSealVerification, type SessionSealDowngradeStatus, type SessionSealVerification } from "../session/sessionSealVerification.js";
import { quarantineJournalProblems } from "../session/sessionQuarantineJournal.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { KeyProviderError } from "../keys/provider.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { VAULT_UNLOCK_PATHS } from "../vault/vaultLockedError.js";
import { isLiveLegacySession, type LiveLegacySession } from "./sessionLiveness.js";
import { gatewaySealWitnesses } from "./interruptedSessions.js";

export type AuditCollector = { wanted: ReadonlySet<string>; found: Map<string, Set<string>>; first?: string };

/**
 * Per-row checks over `events` in store order. `from` continues the global chain after a prefix this machine already
 * authenticated (sessionStartMark.ts): `previous` is that prefix's last hash, `knownHash` finds a receipt's row in it.
 * All rows are one check pass: every row and every payload is read and checked, the folder's own settings are read once.
 */
export function verifyEvents(...args: Parameters<typeof verifyEachEvent>): void {
  inCheckPass(() => { verifyEachEvent(...args); })();
}

function verifyEachEvent(
  events: readonly EvidenceEvent[],
  workspace: string,
  errors: string[],
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>,
  notEvaluated?: string[],
  audits?: AuditCollector,
  blobKeyOptional: boolean | "closed" = false,
  from: { readonly previous: string; readonly knownHash: (hash: string) => boolean } = { previous: "GENESIS", knownHash: () => false }
): void {
  const retentionProofs = events.some((event) => event.archived === 1 || event.payload_pruned === 1)
    ? buildRetentionProofIndex(workspace)
    : undefined;
  if (retentionProofs && !retentionProofs.ok) errors.push(...retentionProofs.errors);
  const monitorKeys = legacyLedgerRowKeys(workspace);
  const protectedLedger = protectedLedgerEnabled(workspace);
  const eventByHash = new Map<string, EvidenceEvent>();
  for (const event of events) {
    eventByHash.set(event.event_hash, event);
  }

  let previous = from.previous, closed = 0;
  for (const event of events) {
    if (protectedLedger) {
      try { openSealedMetadata(workspace, event.id, event.meta_json); }
      catch (error) { if (error instanceof KeyProviderError && error.code === "KEY_PROVIDER_UNAVAILABLE") closed += 1; else errors.push(`Event ${event.id} metadata authentication failed`); }
    }
    verifyEvidencePayload(event, workspace, errors, externallyAuthenticatedPayloads, retentionProofs, notEvaluated, blobKeyOptional);

    if (event.prev_event_hash !== previous) {
      errors.push(`Event ${event.id} previous hash mismatch`);
    }

    const recalculated = recomputeEventHash(workspace, event, errors);
    if (recalculated !== event.event_hash) {
      errors.push(`Event ${event.id} event_hash mismatch`);
    }

    if (!verifyHexDigestAny(event.event_hash, event.writer_sig, monitorKeys)) {
      errors.push(`Event ${event.id} writer signature invalid`);
    }

    try {
      const meta = JSON.parse(event.meta_json) as Record<string, unknown>;
      if (audits && event.event_type === "audit" && typeof meta.auditType === "string" && audits.wanted.has(meta.auditType)) {
        const agents = audits.found.get(meta.auditType) ?? new Set<string>();
        const id = typeof meta.subjectId === "string" ? meta.subjectId : meta.agentId;
        if (typeof id === "string") agents.add(id);
        audits.found.set(meta.auditType, agents);
        if (event === events[0]) audits.first = meta.auditType;
      }
      if (typeof meta.receipt === "string" && meta.receipt.length > 0) {
        const verifyReceiptResult = verifyReceipt(meta.receipt, getPurposeKeyHistory(workspace, "receipt"));
        if (!verifyReceiptResult.ok || !verifyReceiptResult.payload) {
          errors.push(`Event ${event.id} receipt verification failed: ${verifyReceiptResult.error ?? "unknown"}`);
        } else {
          const payload = verifyReceiptResult.payload;
          if (payload.event_hash !== event.event_hash) {
            errors.push(`Event ${event.id} receipt event_hash mismatch`);
          }
          if (payload.session_id !== event.session_id) {
            errors.push(`Event ${event.id} receipt session mismatch`);
          }
          if (typeof meta.receipt_id === "string" && meta.receipt_id !== payload.receipt_id) {
            errors.push(`Event ${event.id} receipt_id mismatch`);
          }
          const expectedBodySha =
            typeof meta.bodySha256 === "string" && meta.bodySha256.length === 64
              ? meta.bodySha256
              : event.payload_sha256;
          if (payload.body_sha256 !== expectedBodySha) {
            errors.push(`Event ${event.id} receipt body_sha256 mismatch`);
          }
          if (typeof meta.receipt_sha256 === "string") {
            const actualReceiptSha = sha256Hex(Buffer.from(meta.receipt, "utf8"));
            if (actualReceiptSha !== meta.receipt_sha256) {
              errors.push(`Event ${event.id} receipt_sha256 mismatch`);
            }
          }
          if (!eventByHash.has(payload.event_hash) && !from.knownHash(payload.event_hash)) {
            errors.push(`Event ${event.id} receipt references missing event_hash`);
          }
        }
      }
    } catch {
      // non-JSON or invalid meta is handled elsewhere.
    }

    previous = event.event_hash;
  }
  if (closed > 0) errors.unshift(`AMC could not open the key for the protected details of ${closed} record${closed === 1 ? "" : "s"}, so it did not check them. If the vault is locked: ${VAULT_UNLOCK_PATHS}, then retry.`);
}

/**
 * The verdict verifySessions reaches for each agent session, surfaced on
 * VerifyResult without weakening chain.ok, plus the live legacy sessions
 * (sessionLiveness.ts). Any other unsealed legacy session is an `errors` entry.
 */
export interface SessionLifecycle {
  open: string[];
  released: string[];
  interrupted: string[];
  closed: string[];
  liveLegacy: LiveLegacySession[];
  orphans?: readonly SessionOrphanFinding[];
  orphanWarnings?: readonly string[];
  rollbackChecked?: boolean;
  sealStatus?: SessionSealDowngradeStatus;
}

/** P0-14: the native session a continuation resumes; every recorded row and every present seal is still checked. */
export interface LiveScope { readonly targetSessionId?: string }

/** The rows and records verifySessions judges; a start past its mark passes only the sessions it must re-judge. */
export interface SessionView {
  readonly workspace: string;
  readonly events: readonly EvidenceEvent[];
  readonly sessions: readonly SessionRecord[];
  /** Seal cutover positions already observed for these rows (store-wide positions), when `events` is not the whole store. */
  readonly cutover?: SessionSealVerification;
}

export function verifySessions(
  view: SessionView,
  errors: string[],
  staleAfterMs: number,
  liveness: { readonly now: number; readonly legacyStaleAfterMs: number },
  continuation: LiveScope | undefined,
  scope?: "workspace" | "continuation"
): SessionLifecycle {
  const { workspace, sessions } = view;
  // Session envelope admission already recorded any malformed rows in the shared errors list.
  const events = view.events.map(event => evidenceForSessionVerification(workspace, event));
  const monitorKeys = legacyLedgerRowKeys(workspace);
  const cutover = view.cutover ?? sessionSealVerification(workspace, "sqlite", events);

  // One pass gathers the per-session facts. lastEvent* take the final value
  // because events arrive in rowid (append) order, so the last write wins.
  const lastEventBySession = new Map<string, EvidenceEvent>();
  const unsealedTurns = new Set<string>();
  const lastEventHashBySession = new Map<string, string>();
  const lastEventTsBySession = new Map<string, number>();
  const openedSessions = new Set<string>();
  const closedSessions = new Set<string>();
  const agentSessions = new Set<string>();
  const missingOpen = new Set<string>();
  for (const event of events) {
    lastEventBySession.set(event.session_id, event);
    if (event.event_type === "turn/start") unsealedTurns.add(event.session_id);
    if (event.event_type === "turn/seal") unsealedTurns.delete(event.session_id);
    lastEventHashBySession.set(event.session_id, event.event_hash);
    lastEventTsBySession.set(event.session_id, event.ts);
    if (event.event_type === "session/open") openedSessions.add(event.session_id);
    if (event.event_type === "session/close") closedSessions.add(event.session_id);
    const envelope = extractEnvelope(event.meta_json);
    if (envelope === null) continue;
    agentSessions.add(event.session_id);
    if (envelope.seq === 0 && event.event_type !== "session/open") missingOpen.add(event.session_id);
  }

  const knownSessionIds = new Set(sessions.map((session) => session.session_id));
  if (continuation?.targetSessionId !== undefined) {
    const opening = events.find(event => event.session_id === continuation.targetSessionId);
    const envelope = opening ? extractEnvelope(opening.meta_json) : null;
    if (!knownSessionIds.has(continuation.targetSessionId) || opening?.event_type !== "session/open"
      || envelope?.sessionId !== continuation.targetSessionId || envelope.seq !== 0) {
      errors.push("Native continuation requires an existing signed native session opening");
    }
  }
  errors.push(...sessionLifecycleIdentityErrors(events, sessions));
  const structural = findSessionLifecycleOrphans(events, sessions, liveness.now, liveness.legacyStaleAfterMs);
  const witnesses = gatewaySealWitnesses(events);
  for (const orphan of structural) {
    if (scope && orphan.record) verifySessionRecords(orphan.events, [orphan.record], monitorKeys, errors);
    if (witnesses.has(orphan.sessionId)) errors.push(describeSessionOrphan({ ...orphan, reason: "a signed gateway record witnessed its seal" }));
  }
  const resolved = scope && errors.length === 0 ? resolveSessionOrphanDispositions({ workspace, backend: "sqlite", events, sessionRecords: sessions,
    scope, ...liveness, ...(continuation ? { targetSessionId: continuation.targetSessionId } : {}) }) : undefined;
  const admitted = new Set(resolved?.findings.filter(finding => finding.sessionId !== continuation?.targetSessionId
    && (finding.disposition === "quarantined" || finding.disposition === "isolated")).map(finding => finding.sessionId));
  errors.push(...quarantineJournalProblems(resolved?.warnings ?? []));
  for (const event of events) {
    if (!knownSessionIds.has(event.session_id) && !admitted.has(event.session_id)) {
      errors.push(`Event ${event.id} references missing session ${event.session_id}`);
    }
  }
  for (const sessionId of missingOpen) {
    if (!admitted.has(sessionId)) errors.push(describeSessionOrphan({ sessionId, reason: "its first signed native event is not a session/open" }));
  }

  const lifecycle: SessionLifecycle = { open: [], released: [], interrupted: [], closed: [], liveLegacy: [], rollbackChecked: resolved?.rollbackChecked,
    ...(resolved?.findings.length ? { orphans: resolved.findings } : {}), ...(resolved?.warnings.length ? { orphanWarnings: resolved.warnings } : {}) };
  // verifyEvents and verifySessionChains ran first. Never accept a handoff
  // from unauthenticated evidence; lifecycle labels do not suppress their errors.
  const authenticatedEvidence = errors.length === 0;
  const now = Date.now();

  for (const session of sessions) {
    if (session.ended_ts !== null && session.ended_ts < session.started_ts) {
      errors.push(`Session ${session.session_id} has ended_ts earlier than started_ts`);
    }
    if (admitted.has(session.session_id) && session.ended_ts === null
      && session.session_final_event_hash === null && session.session_seal_sig === null) continue;

    const isAgentSession =
      openedSessions.has(session.session_id) || agentSessions.has(session.session_id);
    const isClosed = closedSessions.has(session.session_id);
    const tailHash = lastEventHashBySession.get(session.session_id);
    // A present seal still needs authentication on an unclosed native session.
    if (isAgentSession && !isClosed
      && (session.ended_ts !== null || session.session_final_event_hash !== null || session.session_seal_sig !== null)) {
      verifySqliteSessionSeal(session, tailHash, monitorKeys, errors, cutover);
    }

    // An agent session with no chained, signed session/close is live, not broken.
    // Its openness is read from the ABSENCE of that event — not from a nullable
    // seal column an attacker could NULL — so it cannot be manufactured. A recent
    // heartbeat reads as OPEN; a stale tail as INTERRUPTED, unless an explicit
    // verified handoff ended ownership after sealing the turn. Neither is an error,
    // and the two are kept distinct so an interruption is never mistaken for a
    // clean seal.
    if (isAgentSession && !isClosed) {
      if (missingOpen.has(session.session_id)) continue;
      const tail = lastEventBySession.get(session.session_id) ?? null;
      if (authenticatedEvidence && tail?.event_type === "session/release"
        && extractEnvelope(tail.meta_json) !== null && readSessionWriter(tail)?.state === "released"
        && !unsealedTurns.has(session.session_id)) {
        lifecycle.released.push(session.session_id);
        continue;
      }
      const lastTs = lastEventTsBySession.get(session.session_id) ?? session.started_ts;
      if (now - lastTs <= staleAfterMs) lifecycle.open.push(session.session_id);
      else lifecycle.interrupted.push(session.session_id);
      continue;
    }

    // A closed agent session and every legacy (non-agent) session must carry a valid row seal, except a legacy
    // session that is live by its signed tail (sessionLiveness.ts): named in liveLegacy, never an error. A tail is
    // evidence only when every row verified; otherwise nothing is live and the missing seal stands (fail closed).
    if (!session.session_final_event_hash || !session.session_seal_sig) {
      const lastSignedTs = lastEventTsBySession.get(session.session_id) ?? null;
      if (!isAgentSession && authenticatedEvidence && isLiveLegacySession(session, lastSignedTs, liveness.now, liveness.legacyStaleAfterMs)) {
        lifecycle.liveLegacy.push({ sessionId: session.session_id, runtime: session.runtime, lastSignedTs });
        continue;
      }
      errors.push(`Session ${session.session_id} missing seal`);
      continue;
    }
    const sealOk = verifySqliteSessionSeal(session, tailHash, monitorKeys, errors, cutover);
    // HP-56 review F7; "in the future" is judged at the later of now and the verification instant.
    errors.push(...sealedEndProblems(session, lastEventTsBySession.get(session.session_id), Math.max(Date.now(), liveness.now)));
    if (isAgentSession && isClosed && sealOk && !missingOpen.has(session.session_id)) lifecycle.closed.push(session.session_id);
  }

  // LIVE-INTEGRITY-07: a gateway session a signed start row witnessed as sealed keeps exactly that seal. A copied slice
  // may lack the session row; in a workspace ledger a removed session row is caught by the missing-session checks.
  const sessionById = new Map(sessions.map((session) => [session.session_id, session]));
  for (const [id, witness] of witnesses) {
    const row = sessionById.get(id);
    const seal = !row ? null : !row.session_final_event_hash || !row.session_seal_sig ? "missing"
      : row.session_final_event_hash !== witness.finalHash ? "changed" : null;
    if (seal) errors.push(`Session ${id} was sealed (witnessed by gateway start ${witness.eventId}) but its seal is ${seal}`);
  }
  const sealStatus = cutover.finish(errors, sessions);
  return cutover.hasObservation ? { ...lifecycle, sealStatus } : lifecycle;
}
