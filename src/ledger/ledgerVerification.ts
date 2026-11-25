import { runHashVerificationKeys } from "./runHashSignature.js";
/**
 * Verification of the evidence ledger.
 *
 * Split out of ledger.ts as part of P2.1's decomposition. Two things follow
 * from putting it here rather than beside the writers:
 *
 * The evidence chain and the configuration signatures are verified separately.
 * They used to share one error list, so a gateway config that had been edited
 * reported as "ledger integrity failed" — indistinguishable from a rewritten
 * event. One is an operational problem, the other is a breach, and collapsing
 * them devalues the alarm that matters. `VerifyResult` now carries both halves
 * as well as the conjoined verdict, so no caller gets a weaker answer than it
 * had while every caller can tell the two apart.
 *
 * Verification does not initialize trust keys, migrate the schema, or rewrite
 * evidence data. SQLite may create WAL coordination sidecars while opening a
 * read-only connection; live WAL contents must remain visible to verification.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getPublicKeyHistory, getPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { verifyGatewayConfigSignature } from "../gateway/config.js";
import { buildRetentionProofIndex, type RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { listAgents, verifyAgentConfigSignature, verifyFleetConfigSignature } from "../fleet/registry.js";
import { listWorkOrders, verifyWorkOrder } from "../workorders/workorderEngine.js";
import { verifyActionPolicySignature } from "../governor/actionPolicyEngine.js";
import { verifyToolsConfigSignature } from "../toolhub/toolhubValidators.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { verifyEvidencePayload } from "./retentionVerification.js";
import { recomputeEventHash } from "./encryption/ledgerCipher.js";
import { openLedger, targetsDir, type Ledger, type EvidenceLedgerReader } from "./ledger.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { readSessionWriter } from "../session/sessionOwnership.js";
import { verifySessionChains } from "./sessionVerification.js";
import { verifyOutcomeEvents } from "./outcomeVerification.js";
import { verifyAlternateBackendEvidence } from "./alternateBackendVerification.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { describeSessionOrphan, findSessionLifecycleOrphans, sessionLifecycleIdentityErrors, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { resolveSessionOrphanDispositions, VERIFIED_WITH_QUARANTINE, type QuarantineVerification, type SessionOrphanFinding } from "../session/sessionOrphanDisposition.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { selectSqliteSealPrefix, verifySqliteSessionSeal } from "../session/sqliteSessionSealVerification.js";
import { combinedSealDowngradeStatus, recordSessionSealStatus, sessionSealVerification, type SessionSealDowngradeStatus } from "../session/sessionSealVerification.js";
import { quarantineJournalProblems } from "../session/sessionQuarantineJournal.js";
import { captureHeadMarks, inspectSqliteHeadAnchor, inspectStoreHead, workspaceHeadAnchor, type HeadAnchorReport, type SqliteHeadView, type StoreHeadView } from "../session/ledgerHeadAnchor.js";
import type { EvidenceEvent } from "../types.js";
import { admitKey, type IssuerAdmission } from "../trust/admission.js";
import type { TrustContext } from "../trust/trustContext.js";
import { legacyLedgerRowKeys, operationalLedgerProblems } from "../keys/operationalLedgerReader.js";
import { boundProviderKey } from "../keys/keyset.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { receiptLedgerProblems } from "../keys/receiptSqlAuthority.js";
import { GATEWAY_SESSION_STALE_AFTER_MS, isLiveLegacySession, type LiveLegacySession } from "./sessionLiveness.js";
import { gatewaySealWitnesses } from "./interruptedSessions.js";

/**
 * Default heartbeat window for the OPEN vs INTERRUPTED verdict on an unsealed,
 * unclosed agent session without a completed signed handoff. 60s: long enough
 * that a slow turn is not misread as a crash, short enough to surface a stale tail. A
 * caller can override it per verification via LedgerVerifyOptions.
 */
export const SESSION_STALE_AFTER_MS = 60_000;

export interface VerifyResult extends Partial<QuarantineVerification>, Partial<SessionSealDowngradeStatus> {
  /** Everything below, conjoined. Unchanged: no caller gets a weaker verdict. */
  ok: boolean;
  /** Every error, in one list. Unchanged: no caller loses information. */
  errors: string[];
  /**
   * The evidence chain alone: hash linkage and signatures over events,
   * sessions, runs and outcome events.
   *
   * Kept apart from `governance` because the two answer different questions. A
   * misconfigured gateway and a rewritten event both used to surface as
   * "ledger integrity failed", which reads as tampering. One is an operational
   * problem; the other is a breach. Reporting them as the same thing devalues
   * the alarm that matters.
   */
  chain: { ok: boolean; errors: string[] };
  /**
   * Configuration and governance signatures: targets, fleet, action policy,
   * gateway config. A failure here means a config is unsigned or was edited,
   * not that recorded evidence was altered.
   */
  governance: { ok: boolean; errors: string[] };
  /**
   * What the verdict above actually rests on.
   *
   * `anchored` is false when no expected fingerprint was supplied, which means
   * the run proved internal consistency and nothing about authorship. Reporting
   * a bare "PASSED" for that case overstates it, so the flag is part of the
   * result rather than a detail of the CLI.
   */
  trustRoot: {
    anchored: boolean;
    monitorFingerprint: string | null;
    expectedFingerprint: string | null;
    /** With a trust context: the monitor key's ledger-row admission (a distrusted or revoked key is a failure, not UNANCHORED). */
    monitorAdmission?: IssuerAdmission;
  };
  /**
   * Per-session lifecycle verdicts for agent sessions — those whose events carry
   * a SessionEnvelope, or that opened with a `session/open` event.
   *
   * Openness is derived from the ABSENCE of a chained, signed `session/close`
   * event, not from a nullable seal column, so it cannot be manufactured by
   * NULLing a field. RELEASED identifies a verified explicit handoff with no unsealed turn.
   * OPEN and INTERRUPTED are surfaced here rather than pushed to
   * `chain.errors`: a running or crashed agent must not make its own workspace
   * fail verification, yet an interrupted session must never be laundered into a
   * clean seal — the two are reported distinctly. Legacy (non-agent) sessions
   * must carry a valid row seal unless they are live (`liveLegacy`).
   */
  sessions: {
    /** Unclosed agent sessions without an accepted handoff, within the staleness window. Not an error. */
    open: readonly string[];
    /** Verified terminal signed handoff with a released owner and no unsealed turn; remains resumable regardless of age. */
    released: readonly string[];
    /** Agent sessions with no `session/close` without an accepted handoff whose last event is older than the staleness window. */
    interrupted: readonly string[];
    /** Agent sessions closed by a `session/close` event and carrying a valid row seal. */
    closed: readonly string[];
    /**
     * Unended, unsealed legacy (non-agent) sessions whose last signed event is within `legacyStaleAfterMs` of `now`: a
     * running writer's own session (the gateway's, an in-flight bridge request, a tool run). Not an error; nothing is
     * claimed about how it ends. Any other unended or unsealed legacy session is a `chain` error (missing seal), and so
     * is every unsealed legacy session when any row failed verification. `lastSignedTs` is the last signed event's
     * time, or null for a session with no signed event yet (open only briefly after its unsigned recorded start).
     */
    liveLegacy: readonly LiveLegacySession[];
    orphans?: readonly SessionOrphanFinding[];
    orphanWarnings?: readonly string[];
  };
  /**
   * P2-09: encrypted inline payloads this verifier could not check because the ledger key was out of reach (provider
   * unreachable or vault locked), and with blobKeyOptional encrypted blobs whose key a locked vault holds. Not errors,
   * and not verified: the chain over their ciphertext was still checked, so a caller must never report them as a pass.
   */
  payloadsNotEvaluated?: readonly string[];
  /** With options.auditTypes: each requested audit type found among the verified rows, with the meta subjectId (else agentId) of its rows. */
  audits?: ReadonlyMap<string, ReadonlySet<string>>;
  /** With options.auditTypes: the requested audit type of the ledger's first row, when that row is one. */
  firstAudit?: string;
  /** With options.headAnchor: whether the store still holds the head this machine recorded (ledgerHeadAnchor.ts). */
  headAnchor?: HeadAnchorReport;
}

/** P0-09 step 9: what a ledger verdict says when no pinned monitor key anchors it. */
// CLI-11: nothing failed on a healthy workspace; the verdict is withheld because the key is not anchored, and says so.
export const LEDGER_UNANCHORED_MESSAGE = "Ledger verification NOT ANCHORED (UNANCHORED): the records are internally consistent, but they were checked " +
  "against the monitor key stored in this workspace, which anyone able to rewrite the records could also replace. " +
  "Pin it with --expect-monitor, AMC_EXPECTED_MONITOR_FINGERPRINT or a trust list, using a fingerprint recorded outside this workspace.";

export interface LedgerVerifyOptions {
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>;
  /**
   * SHA-256 of the monitor public key PEM this workspace is expected to use.
   *
   * Without it, verification is not adversarial. Every signature is checked
   * against `.amc/keys/monitor_ed25519.pub`, which lives inside the workspace,
   * so anyone who can rewrite the evidence can also replace the key it is
   * checked against and re-sign everything. Demonstrated, not theorised: doing
   * exactly that yields chain.ok = true with no errors.
   *
   * The fingerprint therefore has to come from outside the workspace — an
   * operator's records, a deployment manifest, a notary — or the verdict says
   * only "these bytes are internally consistent".
   */
  expectedMonitorFingerprint?: string;
  /**
   * How long an agent session may go without a new event before an unsealed,
   * unclosed session without an accepted handoff is judged INTERRUPTED rather
   * than OPEN. Defaults to SESSION_STALE_AFTER_MS. Exposed so a caller — or a test — can pin the window
   * instead of depending on wall-clock timing.
   */
  sessionStaleAfterMs?: number;
  /** The verification instant for legacy-session liveness only (a copy is verified as of its signed time); default Date.now(). */
  now?: number;
  /** The liveness window for unsealed legacy sessions; default GATEWAY_SESSION_STALE_AFTER_MS. */
  legacyStaleAfterMs?: number;
  /** P0-09: when given, trustRoot.anchored means the monitor key is admitted for ledger-row by this context. */
  trust?: TrustContext;
  /** Audit types to report (result.audits), read from the very rows this verification checked, never a second read. */
  auditTypes?: readonly string[];
  /** Runs on the verified read-only handle after its checks, before it closes, so a caller's own reads see the rows verified. */
  onVerifiedLedger?: (ledger: Ledger) => void;
  /**
   * B1: an encrypted blob payload whose vaulted key a locked vault holds is listed in payloadsNotEvaluated instead of
   * failing (verifyEvidencePayload). Only for a caller that reports payloadsNotEvaluated as not verified (the CLI verify
   * commands); every other caller still fails such a row.
   */
  blobKeyOptional?: boolean;
  /** Workspace-facing verdict that reports a signed acknowledgment of missing lifecycle evidence. */
  sessionQuarantine?: boolean;
  /** Selected verification must reject a quarantined subject regardless of the workspace verdict. */
  targetSessionId?: string;
  /** Native resume preflight only. Unrelated lifecycle omissions cannot become writer or seal authority. */
  isolateSessionOrphans?: boolean;
  /** Verify commands only: compare with this machine's head mark; a store that no longer holds it fails. Readers and writers never set it. */
  headAnchor?: boolean;
}
type AuditCollector = { wanted: ReadonlySet<string>; found: Map<string, Set<string>>; first?: string };


export function verifyEvidenceEventIntegrity(input: {
  ledger: EvidenceLedgerReader;
  eventId: string;
  requireReceipt?: boolean;
  requireSealedSession?: boolean;
  trust?: TrustContext;
  /** WP35c: an encrypted blob payload whose key is out of reach is listed as not evaluated (verifyEvidencePayload). */
  blobKeyOptional?: boolean;
}): VerifyResult {
  const errors: string[] = [];
  const event = input.ledger.db.prepare(
    "SELECT rowid AS row_id, * FROM evidence_events WHERE id = ? LIMIT 1"
  ).get(input.eventId) as (EvidenceEvent & { row_id: number }) | undefined;
  if (!event) {
    return chainOnlyResult([`Missing evidence event ${input.eventId}`]);
  }

  const monitorKeys = legacyLedgerRowKeys(input.ledger.workspace);
  errors.push(...operationalLedgerProblems(input.ledger.workspace, input.ledger, input.trust));
  errors.push(...receiptLedgerProblems(input.ledger, input.trust));
  const retentionProofs = event.archived === 1 || event.payload_pruned === 1
    ? buildRetentionProofIndex(input.ledger.workspace)
    : undefined;
  if (retentionProofs && !retentionProofs.ok) errors.push(...retentionProofs.errors);
  const notEvaluated: string[] = [];
  verifyEvidencePayload(event, input.ledger.workspace, errors, undefined, retentionProofs, notEvaluated, input.blobKeyOptional);
  const sealPrefix = input.requireSealedSession ? selectSqliteSealPrefix(input.ledger, event) : undefined;
  const prefix = input.ledger.db.prepare(
    "SELECT * FROM evidence_events WHERE rowid <= ? ORDER BY rowid ASC"
  ).all(sealPrefix?.lastRowId ?? event.row_id) as EvidenceEvent[];
  let previousHash = "GENESIS";
  for (const prefixEvent of prefix) {
    if (prefixEvent.prev_event_hash !== previousHash) {
      errors.push(`Event ${prefixEvent.id} previous hash mismatch`);
    }
    const recalculated = recomputeEventHash(input.ledger.workspace, prefixEvent, errors);
    if (recalculated !== prefixEvent.event_hash) errors.push(`Event ${prefixEvent.id} event_hash mismatch`);
    if (!verifyHexDigestAny(prefixEvent.event_hash, prefixEvent.writer_sig, monitorKeys)) {
      errors.push(`Event ${prefixEvent.id} writer signature invalid`);
    }
    previousHash = prefixEvent.event_hash;
  }

  let meta: Record<string, unknown> | null = null;
  try {
    meta = JSON.parse(event.meta_json) as Record<string, unknown>;
  } catch {
    errors.push(`Event ${event.id} metadata is invalid JSON`);
  }
  const receipt = typeof meta?.receipt === "string" && meta.receipt.length > 0 ? meta.receipt : null;
  if (!receipt) {
    if (input.requireReceipt) errors.push(`Event ${event.id} receipt missing`);
  } else {
    const verified = verifyReceipt(receipt, getPurposeKeyHistory(input.ledger.workspace, "receipt"));
    if (!verified.ok || !verified.payload) {
      errors.push(`Event ${event.id} receipt verification failed`);
    } else {
      if (verified.payload.event_hash !== event.event_hash) errors.push(`Event ${event.id} receipt event_hash mismatch`);
      if (verified.payload.session_id !== event.session_id) errors.push(`Event ${event.id} receipt session mismatch`);
      const expectedBodySha = typeof meta?.bodySha256 === "string" && meta.bodySha256.length === 64
        ? meta.bodySha256
        : event.payload_sha256;
      if (verified.payload.body_sha256 !== expectedBodySha) errors.push(`Event ${event.id} receipt body_sha256 mismatch`);
      if (typeof meta?.receipt_id !== "string" || meta.receipt_id !== verified.payload.receipt_id) {
        errors.push(`Event ${event.id} receipt_id mismatch`);
      }
    }
    if (typeof meta?.receipt_sha256 !== "string" || sha256Hex(Buffer.from(receipt, "utf8")) !== meta.receipt_sha256) {
      errors.push(`Event ${event.id} receipt_sha256 mismatch`);
    }
  }

  const sealStatus = sealPrefix?.verify(prefix, monitorKeys, errors);
  return { ...chainOnlyResult(errors), ...sealStatus, ...(notEvaluated.length ? { payloadsNotEvaluated: notEvaluated } : {}) };
}

/**
 * A verdict from a check that only inspects the evidence chain.
 *
 * Its governance half is vacuously clean because it examined no configuration —
 * which is different from having examined it and found it sound, and callers
 * that need the latter run verifyLedgerIntegrity.
 */
function chainOnlyResult(errors: string[]): VerifyResult {
  return {
    ok: errors.length === 0,
    errors,
    chain: { ok: errors.length === 0, errors },
    governance: { ok: true, errors: [] },
    // Unanchored: this check inspected rows, not the key they were signed with.
    trustRoot: { anchored: false, monitorFingerprint: null, expectedFingerprint: null },
    // This check inspects a single event, not the whole session population, so it
    // makes no lifecycle claim about any session.
    sessions: { open: [], released: [], interrupted: [], closed: [], liveLegacy: [] }
  };
}

function verifyEvents(
  ledger: Ledger,
  workspace: string,
  errors: string[],
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>,
  notEvaluated?: string[],
  audits?: AuditCollector,
  blobKeyOptional = false
): void {
  const events = ledger.getAllEvents();
  const retentionProofs = events.some((event) => event.archived === 1 || event.payload_pruned === 1)
    ? buildRetentionProofIndex(workspace)
    : undefined;
  if (retentionProofs && !retentionProofs.ok) errors.push(...retentionProofs.errors);
  const monitorKeys = legacyLedgerRowKeys(workspace);
  const eventByHash = new Map<string, EvidenceEvent>();
  for (const event of events) {
    eventByHash.set(event.event_hash, event);
  }

  let previous = "GENESIS";
  for (const event of events) {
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
          if (!eventByHash.has(payload.event_hash)) {
            errors.push(`Event ${event.id} receipt references missing event_hash`);
          }
        }
      }
    } catch {
      // non-JSON or invalid meta is handled elsewhere.
    }

    previous = event.event_hash;
  }
}

/**
 * The verdict verifySessions reaches for each agent session, surfaced on
 * VerifyResult without weakening chain.ok, plus the live legacy sessions
 * (sessionLiveness.ts). Any other unsealed legacy session is an `errors` entry.
 */
interface SessionLifecycle {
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
interface LiveScope { readonly targetSessionId?: string }

function verifySessions(
  ledger: Ledger,
  workspace: string,
  errors: string[],
  staleAfterMs: number,
  liveness: { readonly now: number; readonly legacyStaleAfterMs: number },
  continuation: LiveScope | undefined,
  scope?: "workspace" | "continuation"
): SessionLifecycle {
  const monitorKeys = legacyLedgerRowKeys(workspace);
  const sessions = ledger.getAllSessions();
  const events = ledger.getAllEvents();
  const cutover = sessionSealVerification(workspace, "sqlite", events);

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

function verifyRuns(ledger: Ledger, workspace: string, errors: string[]): void {
  const auditorKeys = runHashVerificationKeys(workspace);
  const runs = ledger.getAllRuns();
  for (const run of runs) {
    if (!verifyHexDigestAny(run.report_json_sha256, run.run_seal_sig, auditorKeys)) {
      errors.push(`Run ${run.run_id} seal signature invalid`);
    }
  }

  const assuranceRuns = ledger.getAllAssuranceRuns();
  for (const run of assuranceRuns) {
    if (!verifyHexDigestAny(run.report_json_sha256, run.run_seal_sig, auditorKeys)) {
      errors.push(`Assurance run ${run.assurance_run_id} seal signature invalid`);
    }
  }
}

function verifyTargets(workspace: string, errors: string[]): void {
  const auditorKeys = getPublicKeyHistory(workspace, "auditor");
  const dir = targetsDir(workspace);
  if (!pathExists(dir)) {
    return;
  }

  const files = readdirSync(dir).filter((f) => f.endsWith(".target.json"));

  for (const file of files) {
    const full = join(dir, file);
    const raw = readFileSync(full, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const signature = String(parsed.signature ?? "");
    const clone = { ...parsed };
    delete clone.signature;
    const digest = sha256Hex(canonicalize(clone));

    if (!verifyHexDigestAny(digest, signature, auditorKeys)) {
      errors.push(`Target profile signature invalid: ${file}`);
    }
  }
}

function verifyFleetAndAgents(workspace: string, errors: string[]): void {
  const fleetSig = verifyFleetConfigSignature(workspace);
  if (fleetSig.signatureExists && !fleetSig.valid) {
    errors.push(`Fleet config signature invalid: ${fleetSig.reason ?? "unknown reason"}`);
  }

  const actionPolicySig = verifyActionPolicySignature(workspace);
  if (actionPolicySig.signatureExists && !actionPolicySig.valid) {
    errors.push(`Action policy signature invalid: ${actionPolicySig.reason ?? "unknown reason"}`);
  }

  const toolsSig = verifyToolsConfigSignature(workspace);
  if (toolsSig.signatureExists && !toolsSig.valid) {
    errors.push(`Tools config signature invalid: ${toolsSig.reason ?? "unknown reason"}`);
  }

  const agents = listAgents(workspace);
  for (const agent of agents) {
    if (!agent.hasConfig) {
      continue;
    }
    const sig = verifyAgentConfigSignature(workspace, agent.id);
    if (!sig.valid) {
      errors.push(`Agent config signature invalid for ${agent.id}: ${sig.reason ?? "unknown reason"}`);
    }

    for (const row of listWorkOrders({ workspace, agentId: agent.id })) {
      const verify = verifyWorkOrder({ workspace, agentId: agent.id, workOrderId: row.workOrderId });
      if (!verify.valid) {
        errors.push(`Work order signature invalid for ${agent.id}/${row.workOrderId}: ${verify.reason ?? "unknown reason"}`);
      }
    }
  }
}

/**
 * Synchronous, and deliberately so.
 *
 * This was declared `async` while its body awaited nothing — every read is a
 * better-sqlite3 call or a `readFileSync`. The Promise bought no concurrency and
 * cost callers their own colour: anything wanting to verify a ledger had to
 * become async too, which is how `exportSessionAnchorProof` acquired an async
 * signature and ~20 call sites acquired an `await`, for a function that never
 * yielded.
 *
 * Existing `await verifyLedgerIntegrity(...)` call sites keep working unchanged:
 * awaiting a non-thenable is legal and still queues a microtask, so ordering is
 * preserved. They are now redundant rather than wrong, and can go one at a time.
 */
export function verifyLedgerIntegrity(
  workspacePath: string,
  options: LedgerVerifyOptions = {}
): VerifyResult {
  return verifyLedger(workspacePath, options);
}

/** A verified recorded prefix for native takeover, never a complete-ledger verdict.
 * Live legacy sessions (sessionLiveness.ts) are named in incompleteLegacySessions;
 * every recorded row and every present seal is checked. The native caller must
 * separately enforce the selected opening/owner and atomically claim its verified exact head.
 */
export function verifyNativeSessionContinuation(workspacePath: string, targetSessionId: string, options: LedgerVerifyOptions = {}): {
  scope: "verified-prefix"; targetSessionId: string; chain: VerifyResult["chain"];
  trustRoot: VerifyResult["trustRoot"]; sessions: VerifyResult["sessions"]; incompleteLegacySessions: readonly string[]; headAnchor?: HeadAnchorReport;
} {
  const result = verifyLedger(workspacePath, options, { targetSessionId });
  return { scope: "verified-prefix", targetSessionId, chain: result.chain, trustRoot: result.trustRoot, sessions: result.sessions,
    incompleteLegacySessions: result.sessions.liveLegacy.map((session) => session.sessionId), ...(result.headAnchor ? { headAnchor: result.headAnchor } : {}) };
}

/** Validate the existing prefix before opening a new native SQLite session. */
export function verifyNativeSessionStart(workspacePath: string, options: LedgerVerifyOptions = {}): Pick<VerifyResult, "chain" | "sessions"> {
  const { chain, sessions } = verifyLedger(workspacePath, { ...options, isolateSessionOrphans: true }, {});
  return { chain, sessions };
}

function verifyLedger(workspacePath: string, options: LedgerVerifyOptions, continuation?: LiveScope): VerifyResult {
  let ledger: Ledger | null = null;
  const chainErrors: string[] = [];
  const payloadsNotEvaluated: string[] = [];
  const governanceErrors: string[] = [];
  const staleAfterMs = options.sessionStaleAfterMs ?? SESSION_STALE_AFTER_MS;
  const liveness = { now: options.now ?? Date.now(), legacyStaleAfterMs: options.legacyStaleAfterMs ?? GATEWAY_SESSION_STALE_AFTER_MS };
  let sessionLifecycle: SessionLifecycle = { open: [], released: [], interrupted: [], closed: [], liveLegacy: [] };
  const audits: AuditCollector | undefined = options.auditTypes ? { wanted: new Set(options.auditTypes), found: new Map() } : undefined;
  let auditsRead = false;
  let alternateSealStatus: SessionSealDowngradeStatus | undefined;
  let marker: ReturnType<typeof readSessionStoreMarker> = null;
  // An explicit monitor pin wins over the environment. Normalize both to lowercase hex.
  const expectedFingerprint =
    (options.expectedMonitorFingerprint ?? process.env["AMC_EXPECTED_MONITOR_FINGERPRINT"])?.trim().toLowerCase() || null;
  let monitorFingerprint: string | null = null;
  let monitorPem: string | null = null;
  try {
    monitorPem = boundProviderKey(workspacePath, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspacePath, "monitor");
    monitorFingerprint = sha256Hex(Buffer.from(monitorPem, "utf8"));
  } catch {
    // No monitor key at all. verifyEvents reports the consequences per event;
    // recording null here keeps the trust-root verdict honest rather than
    // claiming a match against a key that is absent.
    monitorFingerprint = null;
  }
  if (expectedFingerprint) {
    if (!monitorFingerprint) {
      chainErrors.push("trust root: no monitor public key present to compare against the expected fingerprint");
    } else if (monitorFingerprint !== expectedFingerprint) {
      chainErrors.push(
        `trust root: monitor key fingerprint ${monitorFingerprint.slice(0, 16)}… does not match the expected ` +
          `${expectedFingerprint.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`
      );
    }
  }
  // Head marks, keyed by the identity the store authenticates under, are read before any store and drive the comparison.
  const marks = options.headAnchor === true ? captureHeadMarks(workspacePath, monitorFingerprint) : undefined;
  const anchorSeen: { sqlite?: SqliteHeadView; jsonl?: StoreHeadView } = {};
  // Verify alternate stores separately; the SQLite operations table cannot vouch for their session rows.
  try {
    marker = readSessionStoreMarker(workspacePath);
    const jsonlBackend = marker === "jsonl" || marker === "postgres"; // session rows live outside evidence_events
    if (pathExists(join(workspacePath, ".amc", "evidence.sqlite"))) {
      ledger = openLedger(workspacePath, { readonly: true });
    } else if (!jsonlBackend) {
      chainErrors.push("Evidence ledger is missing; verification does not initialize a workspace");
    }
    if (continuation && (!ledger || jsonlBackend)) {
      chainErrors.push("Native continuation requires the SQLite native session store");
    }
    let alternate: ReturnType<typeof resolveSessionOrphanDispositions> = { findings: [], warnings: [], rollbackChecked: false };
    chainErrors.push(...verifyAlternateBackendEvidence(workspacePath, expectedFingerprint, options.trust, liveness,
      options.sessionQuarantine ? result => { alternate = result; } : undefined, status => { alternateSealStatus = status; },
      marks ? history => { anchorSeen.jsonl = inspectStoreHead(marks, "jsonl", history); } : undefined));
    if (ledger) {
      const scope = jsonlBackend ? undefined : continuation && options.isolateSessionOrphans ? "continuation" : options.sessionQuarantine ? "workspace" : undefined;
      const selected = ledger;
      const verifySnapshot = () => {
        chainErrors.push(...operationalLedgerProblems(workspacePath, selected, options.trust));
        chainErrors.push(...receiptLedgerProblems(selected, options.trust));
        verifyEvents(selected, workspacePath, chainErrors, options.externallyAuthenticatedPayloads, payloadsNotEvaluated, audits, options.blobKeyOptional);
        auditsRead = audits !== undefined;
        verifySessionChains(selected, chainErrors, { trust: options.trust });
        sessionLifecycle = verifySessions(selected, workspacePath, chainErrors, staleAfterMs, liveness, continuation, scope);
        verifyRuns(selected, workspacePath, chainErrors);
        verifyOutcomeEvents(selected, workspacePath, chainErrors);
        if (marks) anchorSeen.sqlite = inspectSqliteHeadAnchor(workspacePath, monitorFingerprint, marks, selected.db);
        options.onVerifiedLedger?.(selected);
      };
      if (selected.db.inTransaction) verifySnapshot(); else selected.db.transaction(verifySnapshot)();
    }
    if (alternate.findings.length) sessionLifecycle.orphans = alternate.findings;
    if (jsonlBackend) sessionLifecycle.rollbackChecked = alternate.rollbackChecked;
    if (alternate.warnings.length) sessionLifecycle.orphanWarnings = alternate.warnings;
    if (ledger || jsonlBackend) {
      try {
        verifyTargets(workspacePath, governanceErrors);
        verifyFleetAndAgents(workspacePath, governanceErrors);
        const gatewaySig = verifyGatewayConfigSignature(workspacePath);
        if (gatewaySig.signatureExists && !gatewaySig.valid) {
          governanceErrors.push(`Gateway config signature invalid: ${gatewaySig.reason ?? "unknown reason"}`);
        }
      } catch (error) {
        governanceErrors.push(`Governance verification could not complete: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } catch {
    chainErrors.push("Evidence verification could not complete: unreadable or unauthenticated evidence");
  } finally {
    ledger?.close();
  }

  const headAnchor = marks ? workspaceHeadAnchor(marker, marks, anchorSeen) : undefined;
  chainErrors.push(...headAnchor?.problems ?? []);
  const { rollbackChecked, sealStatus: sqliteSealStatus, ...sessions } = sessionLifecycle;
  const sealStatus = combinedSealDowngradeStatus(sqliteSealStatus, alternateSealStatus)
    ?? { sealDowngradeChecked: false, legacySeals: 0 };
  recordSessionSealStatus(workspacePath, options.targetSessionId ?? continuation?.targetSessionId, sealStatus);
  const quarantined = sessions.orphans?.filter(finding => finding.disposition === "quarantined") ?? [];
  const subject = quarantined.find(finding => finding.sessionId === options.targetSessionId);
  if (subject) chainErrors.push(`Session ${oneLineText(subject.sessionId)} is quarantined because ${subject.reason}.`);
  const errors = [...chainErrors, ...governanceErrors];
  const monitorAdmission = options.trust
    ? admitKey({ publicKeyPem: monitorPem, purpose: "ledger-row", signature: "ledger monitor key", context: options.trust })
    : undefined;
  return {
    ok: errors.length === 0 && quarantined.length === 0,
    ...sealStatus,
    ...(quarantined.length ? { quarantinedSessions: quarantined.map(finding => finding.sessionId), rollbackChecked: rollbackChecked === true } : {}),
    ...(errors.length === 0 && payloadsNotEvaluated.length === 0 && quarantined.length ? { status: VERIFIED_WITH_QUARANTINE } : {}),
    errors,
    chain: { ok: chainErrors.length === 0, errors: chainErrors },
    governance: { ok: governanceErrors.length === 0, errors: governanceErrors },
    trustRoot: {
      anchored: monitorAdmission
        ? monitorAdmission.status === "admitted" && monitorAdmission.source !== "workspace-self"
        : Boolean(expectedFingerprint) && monitorFingerprint === expectedFingerprint,
      monitorFingerprint,
      expectedFingerprint,
      ...(monitorAdmission ? { monitorAdmission } : {})
    },
    sessions,
    ...(payloadsNotEvaluated.length ? { payloadsNotEvaluated } : {}),
    ...(headAnchor ? { headAnchor: headAnchor.report } : {}),
    ...(auditsRead && audits ? { audits: audits.found, ...(audits.first ? { firstAudit: audits.first } : {}) } : {})
  };
}
