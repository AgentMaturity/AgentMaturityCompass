/**
 * Backend-independent verification of stored session events.
 *
 * `verifyLedgerIntegrity` is and remains the authority for a SQLite workspace:
 * nothing here replaces it, weakens it, or is called by it. It cannot be reused
 * as the seam's oracle because every one of its checks is typed on the concrete
 * `Ledger` and reaches `ledger.db`/`ledger.getAllEvents()` — which is exactly
 * why a JSONL workspace gets no coverage from it today. This module is the
 * missing half: the same rules, expressed over an ordered traversal, so a store of ANY
 * backend can be held to them.
 *
 * The checks are deliberately written against the same shared helpers the
 * writer uses (`canonicalMetadataForHash`, `verifyHexDigestAny`,
 * `loadBlobPlaintext`) and emit the same error strings as
 * `ledgerVerification.ts` where they overlap, so a divergence between the two
 * shows up as a differing message rather than as a quietly missing rule. The
 * conformance suite runs both over the SQLite backend and requires them to
 * agree.
 *
 * Two rules here have no counterpart in ledgerVerification, because SQLite gave
 * them away for free and a file does not:
 *
 *  - duplicate event ids (`id TEXT PRIMARY KEY`);
 *  - a sealed session whose recorded final hash is not its last event's hash
 *    (the SQLite seal is written by the same statement that reads the tail).
 */
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { MalformedStoredMetadata, evidenceForSessionVerification, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "../ledger/encryption/protectedProfile.js";
import { verifyEvidencePayload } from "../ledger/retentionVerification.js";
import { KEYS_CLOSED_FINDING } from "../ledger/sessionVerification.js";
import { KeyProviderError } from "../keys/provider.js";
import { buildRetentionProofIndex, type RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { readEventPayload } from "../session/eventPayload.js";
import { getPublicKeyPem, getSigningPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { admitRowEnvelope, SESSION_GENESIS } from "../session/sessionTypes.js";
import { loadBlobPlaintext, storedPayloadExists } from "../storage/blobs/blobStore.js";
import { VaultLockedError } from "../storage/blobs/blobKeys.js";
import { sha256Hex } from "../utils/hash.js";
import { validateSurfaceCompactions } from "../session/surfaceCompaction.js";
import { overflowRetryProblems } from "../session/overflowRetryRule.js";
import { routeFailoverProblems } from "../session/routeFailoverRule.js";
import { historyRuleProblems } from "../session/historyRule.js";
import { legacyLedgerRowKeys, operationalSessionProblems } from "../keys/operationalLedgerReader.js";
import { boundProviderKey, keysetAnchoring } from "../keys/keyset.js";
import { isLegacyEmptySeal, verifySessionRecords } from "./sessionRecordVerification.js";
import { SessionSealVerification, type SessionSealDowngradeStatus } from "../session/sessionSealVerification.js";
import { admitKey } from "../trust/admission.js";
import type { TrustContext } from "../trust/trustContext.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";

const GLOBAL_GENESIS = "GENESIS";

export interface StoredSessionVerifyOptions {
  readonly trust?: TrustContext;
  /**
   * SHA-256 of the monitor public key PEM this workspace is expected to use.
   *
   * Without it the verdict says only "these bytes are internally consistent":
   * an attacker with workspace write access can replace the public key the
   * signatures are checked against and re-sign everything. Same rule, same
   * environment variable, and the same fail-closed behaviour as
   * `verifyLedgerIntegrity` — a second verifier that quietly dropped the anchor
   * would be a way around ADR-0007.
   */
  readonly expectedMonitorFingerprint?: string | null;
  /** Session lifecycle rows, when the caller can supply them. */
  readonly sessionRecords?: readonly SessionRecord[];
  /** The physical store for a full, globally ordered snapshot. */
  readonly sealBackend?: "sqlite" | "jsonl";
  /** Bounded local evidence snapshots cannot admit foreign history or reread delegated streams. */
  readonly localAuthorityOnly?: true;
  readonly localReadOnly?: boolean;
  /** With this list no payload file is opened: each one is named here, as under `blobKeyOptional: "closed"` (verifyEvidencePayload). */
  readonly closedPayloads?: string[];
}

export interface StoredSessionTrustRoot {
  readonly anchored: boolean;
  readonly monitorFingerprint: string | null;
  readonly expectedFingerprint: string | null;
}

export interface StoredSessionVerifyResult extends Partial<SessionSealDowngradeStatus> {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly trustRoot: StoredSessionTrustRoot;
  readonly localRowKeys?: readonly string[];
}

/**
 * The ADR-0007 anchor, exported so a second reader of this evidence cannot
 * accidentally omit it.
 *
 * Any path that hands back bytes on the strength of a signature has to answer
 * "whose signature?", and the answer is only meaningful against a pinned
 * monitor fingerprint — an attacker with workspace write can otherwise replace
 * the public key and re-sign. Spill retrieval (src/session/spill) is exactly
 * such a path, so it calls this rather than growing a second, subtly different
 * version of the same check.
 */
export function verifyMonitorTrustRoot(
  workspace: string,
  expected: string | null,
  errors: string[], trust?: TrustContext
): StoredSessionTrustRoot {
  const expectedFingerprint = expected === null ? null : expected.toLowerCase();
  let monitorFingerprint: string | null = null;
  let rootPem: string | null = null;
  // Unknown binding state stays strict; only a positively unbound local key may retain integrity without a pin.
  let providerBound = true;
  try {
    const binding = boundProviderKey(workspace, "ledger-row");
    providerBound = binding !== null;
    rootPem = binding?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor");
    monitorFingerprint = sha256Hex(Buffer.from(rootPem, "utf8"));
  } catch {
    // No monitor key at all. The per-event signature checks below report the
    // consequences; recording null keeps this verdict honest rather than
    // claiming a match against a key that is absent.
    monitorFingerprint = null;
  }
  const pinMatches = expectedFingerprint !== null && monitorFingerprint !== null && monitorFingerprint === expectedFingerprint;
  if (expectedFingerprint) {
    if (!monitorFingerprint) {
      errors.push("trust root: no monitor public key present to compare against the expected fingerprint");
    } else if (!pinMatches) {
      errors.push(
        `trust root: monitor key fingerprint ${monitorFingerprint.slice(0, 16)}… does not match the expected ` +
          `${expectedFingerprint.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`
      );
    }
  }
  const admission = trust ? admitKey({ publicKeyPem: rootPem,
    purpose: "ledger-row", signature: "session ledger root", context: trust }) : null;
  const admissionRejected = admission !== null && admission.status !== "admitted"
    && (providerBound || admission.status !== "not-pinned");
  if (admissionRejected) errors.push(`trust root: ledger issuer ${admission.status}`);
  const independentlyAdmitted = admission?.status === "admitted" && admission.source !== "workspace-self";
  return { anchored: !admissionRejected && (pinMatches || independentlyAdmitted), monitorFingerprint, expectedFingerprint };
}

/** Still a finding, once for all rows: nothing starts on records that nobody checked. */
function keysClosed(errors: string[]): void {
  if (!errors.includes(KEYS_CLOSED_FINDING)) errors.push(KEYS_CLOSED_FINDING);
}

function verifyPayload(event: EvidenceEvent, workspace: string, errors: string[], retention: () => RetentionProofIndex, closed?: string[]): void {
  // Retention states are not produced by any session-store write path, and no hash covers them. Only the signed archive
  // can say that a row was archived or that its words were deleted. Without that proof, say plainly that this verifier
  // does not adjudicate the row.
  if ((event.archived ?? 0) !== 0 || (event.payload_pruned ?? 0) !== 0) {
    const problems: string[] = [], proof = retention();
    if (proof.ok) verifyEvidencePayload(event, workspace, problems, undefined, proof, closed ?? problems, closed && "closed");
    if (!proof.ok || problems.length > 0) errors.push(`Event ${event.id} carries retention state this verifier does not adjudicate`);
    return;
  }
  if (closed) return verifyEvidencePayload(event, workspace, errors, undefined, undefined, closed, "closed");
  if (protectedLedgerEnabled(workspace)) {
    const read = readEventPayload(workspace, event);
    if (read.status === "missing" && read.detail === "payload-key-unavailable") keysClosed(errors);
    else if (read.status !== "ok") errors.push(`Event ${event.id} payload authentication failed`);
    return;
  }
  if (event.payload_inline !== null) {
    if (sha256Hex(Buffer.from(event.payload_inline, "utf8")) !== event.payload_sha256) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
    return;
  }
  const payloadPath = event.payload_path ?? event.canonical_payload_path ?? null;
  if (!payloadPath) {
    if (event.payload_sha256 !== sha256Hex(Buffer.alloc(0))) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
    return;
  }
  if (!storedPayloadExists(workspace, payloadPath)) {
    errors.push(`Missing blob file for event ${event.id}`);
    return;
  }
  try {
    const loaded = loadBlobPlaintext(workspace, payloadPath);
    if (sha256Hex(loaded.bytes) !== event.payload_sha256 || loaded.payloadSha256 !== event.payload_sha256) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
  } catch (error) {
    if (error instanceof VaultLockedError || (error instanceof KeyProviderError && error.code === "KEY_PROVIDER_UNAVAILABLE")) keysClosed(errors);
    else errors.push(`Event ${event.id} payload authentication failed`);
  }
}

/**
 * One row's own integrity: its hash pre-image and its writer signature. Shared by this verifier, the session anchor's
 * per-session checks (`src/transparency/sessionRootDescriptor.ts`) and the assurance/red-team provenance gate
 * (`src/assurance/reportProvenance.ts`), so the three cannot drift apart.
 */
export function verifyRowIntegrity(monitorKeys: readonly string[], event: EvidenceEvent, errors: string[], workspace: string | null = null, localReadOnly = false): void {
  if (recomputeEventHash(workspace, event, errors, localReadOnly) !== event.event_hash) {
    errors.push(`Event ${event.id} event_hash mismatch`);
  }
  if (!verifyHexDigestAny(event.event_hash, event.writer_sig, [...monitorKeys])) {
    errors.push(`Event ${event.id} writer signature invalid`);
  }
}

function currentLocalAuthority(workspace: string, expected: string | null, errors: string[], trust?: TrustContext) {
  let keys: string[] = [], monitorFingerprint: string | null = null;
  const expectedFingerprint = expected?.toLowerCase() ?? null;
  try {
    if (boundProviderKey(workspace, "ledger-row") !== null) throw new Error("Provider-backed session rows cannot be opened by the bounded local verifier");
    if (!expectedFingerprint && keysetAnchoring(workspace).state !== "committed") throw new Error("Pin the current workspace ledger key before reading its evidence");
    const key = getSigningPublicKeyPem(workspace, "ledger-row");
    monitorFingerprint = sha256Hex(key);
    if (expectedFingerprint !== null && monitorFingerprint !== expectedFingerprint) throw new Error("The ledger key does not match the independent pin");
    if (trust && admitKey({ publicKeyPem: key, purpose: "ledger-row", signature: "bounded snapshot", context: trust }).status !== "admitted") {
      throw new Error("The workspace ledger key was not admitted");
    }
    keys = [key];
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Local session authority could not be checked");
  }
  return { keys, root: { anchored: keys.length > 0, monitorFingerprint, expectedFingerprint } };
}

type StreamOptions = Omit<StoredSessionVerifyOptions, "sessionRecords"> & { readonly requireSessionRecords?: boolean };
type EventAddress = Pick<EvidenceEvent, "id" | "session_id">;
type EventTail = EventAddress & Pick<EvidenceEvent, "event_hash">;
type RevisitEvents = (visit: (row: EventAddress) => void) => void;
type SeenEventId = (id: string) => boolean;
type SessionTail = { row: EventTail; count: number; expectedSeq: number; envelopeHash: string; hasRecord: boolean };

/** Within each session, only admitted envelopes advance the expected sequence and hash. */
function verifySessionEnvelope(event: EvidenceEvent, tail: SessionTail, errors: string[]): void {
  const admission = admitRowEnvelope(event);
  if (!admission.ok) { errors.push(`Event ${event.id} ${admission.message}`); return; }
  const { envelope } = admission;
  if (envelope === null) return;
  if (envelope.sessionId !== event.session_id) errors.push(`Event ${event.id} session envelope sessionId mismatch`);
  if (envelope.seq !== tail.expectedSeq) {
    errors.push(`Event ${event.id} session sequence mismatch (expected ${tail.expectedSeq}, found ${envelope.seq})`);
  }
  if (envelope.prevSessionEventHash !== tail.envelopeHash) errors.push(`Event ${event.id} session chain mismatch`);
  // An out-of-order sequence does not cascade into every later row.
  tail.expectedSeq++;
  tail.envelopeHash = event.event_hash;
}

function verifyRecordTails(tails: readonly EventTail[], records: readonly SessionRecord[], keys: string[], errors: string[],
  policy?: Parameters<typeof verifySessionRecords>[5]): void {
  // The shared lifecycle verifier reads only id, session_id and event_hash from these rows.
  verifySessionRecords(tails as readonly EvidenceEvent[], records, keys, errors, undefined, policy);
}

function missingLifecycleFindings(tails: ReadonlyMap<string, SessionTail>, revisit?: RevisitEvents): string[] {
  let missing = 0;
  for (const tail of tails.values()) if (!tail.hasRecord) missing += tail.count;
  if (missing === 0) return [];
  const errors: string[] = [];
  revisit?.(row => {
    const tail = tails.get(row.session_id);
    if (tail && !tail.hasRecord) verifyRecordTails([{ ...row, event_hash: tail.row.event_hash }], [], [], errors);
  });
  if (errors.length !== missing) errors.push("Session lifecycle references could not be fully checked against the verified snapshot");
  return errors;
}

class StoredSessionVerifier {
  private globalHead = GLOBAL_GENESIS;
  private phase: "events" | "records" | "finished" = "events";
  private readonly tails = new Map<string, SessionTail>();
  private readonly envelopeErrors: string[] = [];
  private readonly sealErrors: string[] = [];
  private readonly cutover: SessionSealVerification | undefined;
  private readonly sqliteEmptyRecords: SessionRecord[] = [];
  private retained: RetentionProofIndex | undefined;

  constructor(private readonly workspace: string, private readonly options: StreamOptions, private readonly seenEventId: SeenEventId,
    private readonly authority: ReturnType<typeof verificationAuthority>, private readonly errors: string[], private readonly full: boolean) {
    const backend = options.sealBackend;
    if (backend !== undefined && options.requireSessionRecords && authority.active) {
      this.cutover = new SessionSealVerification(workspace, backend);
    }
  }

  get active(): boolean { return this.authority.active; }

  private clean(): boolean { return this.errors.length + this.envelopeErrors.length + this.sealErrors.length === 0; }

  visitEvent(event: EvidenceEvent): boolean {
    if (!this.active) return false;
    if (this.phase !== "events") throw new Error("Session events must precede lifecycle verification");
    if (this.seenEventId(event.id)) this.errors.push(`Event ${event.id} duplicate event id`);
    if (this.full) verifyPayload(event, this.workspace, this.errors, () => this.retained ??= buildRetentionProofIndex(this.workspace), this.options.closedPayloads);
    if (event.prev_event_hash !== this.globalHead) this.errors.push(`Event ${event.id} previous hash mismatch`);
    verifyRowIntegrity(this.authority.keys, event, this.errors, this.workspace, this.options.localReadOnly);
    this.globalHead = event.event_hash;
    this.cutover?.observe(event);
    const row = { id: event.id, session_id: event.session_id, event_hash: event.event_hash };
    const tail = this.tails.get(event.session_id) ?? { row, count: 0, expectedSeq: 0, envelopeHash: SESSION_GENESIS, hasRecord: false };
    tail.row = row;
    tail.count++;
    this.tails.set(event.session_id, tail);
    try { verifySessionEnvelope(evidenceForSessionVerification(this.workspace, event, this.options.localReadOnly), tail, this.envelopeErrors); }
    catch (error) {
      if (error instanceof KeyProviderError && error.code === "KEY_PROVIDER_UNAVAILABLE") keysClosed(this.envelopeErrors);
      else this.envelopeErrors.push(`Event ${event.id} metadata authentication failed`);
    }
    return this.clean();
  }

  sessionIds(): Set<string> { return new Set(this.tails.keys()); }

  visitSessionRecord(record: SessionRecord): boolean {
    if (!this.active) return false;
    if (this.phase === "finished") throw new Error("Session snapshot verification has already finished");
    this.phase = "records";
    const tail = this.tails.get(record.session_id);
    if (tail) tail.hasRecord = true;
    if (this.cutover && this.options.sealBackend === "sqlite" && isLegacyEmptySeal(record)) this.sqliteEmptyRecords.push(record);
    verifyRecordTails(tail ? [tail.row] : [], [record], this.authority.keys, this.sealErrors,
      { rejectLegacyEmpty: this.options.sealBackend === "jsonl", cutover: this.cutover });
    return this.clean();
  }

  finish(revisit?: RevisitEvents, fullErrors: readonly string[] = []): StoredSessionVerifyResult {
    if (this.phase === "finished") throw new Error("Session snapshot verification has already finished");
    this.phase = "finished";
    const lifecycleErrors = this.options.requireSessionRecords ? missingLifecycleFindings(this.tails, revisit) : [];
    // Preserve the array verifier's finding order even though each event is visited only once on a clean snapshot.
    const errors = [...this.errors, ...this.envelopeErrors, ...fullErrors, ...lifecycleErrors, ...this.sealErrors];
    const sealStatus = this.cutover?.finish(errors, this.sqliteEmptyRecords);
    return { ok: this.active && errors.length === 0, errors, trustRoot: this.authority.trustRoot,
      ...sealStatus,
      ...(this.options.localAuthorityOnly && this.active ? { localRowKeys: this.authority.keys } : {}) };
  }
}

function verificationAuthority(workspace: string, options: StreamOptions, errors: string[], arrayRows?: readonly EvidenceEvent[]) {
  const expected = options.expectedMonitorFingerprint === undefined ? monitorPinFromEnv() ?? null : options.expectedMonitorFingerprint;
  if (options.localAuthorityOnly) {
    const local = currentLocalAuthority(workspace, expected, errors, options.trust);
    return { keys: local.keys, trustRoot: local.root, active: local.keys.length > 0 };
  }
  const trustRoot = verifyMonitorTrustRoot(workspace, expected, errors, options.trust);
  if (arrayRows !== undefined) {
    errors.push(...operationalSessionProblems(workspace, arrayRows, options.trust));
  } else {
    try {
      if (boundProviderKey(workspace, "ledger-row") !== null) throw new Error("Provider-backed session rows cannot be opened by the bounded local verifier");
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Local session authority could not be checked");
      return { keys: [], trustRoot, active: false };
    }
  }
  return { keys: legacyLedgerRowKeys(workspace), trustRoot, active: true };
}

/** Feed events from genesis in one fenced snapshot, then its lifecycle records and finish before releasing evidence. */
export function beginStoredSessionMetadataVerification(workspace: string, options: StreamOptions, seenEventId: SeenEventId) {
  const errors: string[] = [];
  const verifier = new StoredSessionVerifier(workspace, { ...options, localReadOnly: true }, seenEventId, verificationAuthority(workspace, options, errors), errors, false);
  return {
    visitEvent: (row: EvidenceEvent) => verifier.visitEvent(row),
    sessionIds: () => verifier.sessionIds(),
    visitSessionRecord: (record: SessionRecord) => verifier.visitSessionRecord(record),
    finish: (revisit?: RevisitEvents) => verifier.finish(revisit)
  };
}

/**
 * Verify a stored session log.
 *
 * `rows` must be the store's full global order (`readAllEvents()`), not one
 * session's slice: the `prev_event_hash` chain spans sessions, so a slice
 * cannot be checked against it.
 */
export function verifyStoredSessionEvents(
  workspace: string,
  rows: readonly EvidenceEvent[],
  options: StoredSessionVerifyOptions = {}
): StoredSessionVerifyResult {
  return verifyStoredSession(workspace, rows, options, true);
}

/**
 * Authenticate stored metadata without opening payloads or retained output.
 * This verdict is deliberately NOT a payload, compaction, receipt or archive
 * verdict. The public history loader validates shapes and presence first.
 */
export function verifyStoredSessionEventMetadata(
  workspace: string,
  rows: readonly EvidenceEvent[],
  options: StoredSessionVerifyOptions = {}
): StoredSessionVerifyResult {
  return verifyStoredSession(workspace, rows, options, false);
}

/** Both verdicts: trust root, operational rows, chain and signatures, envelopes, records; `full` adds payloads and compactions. */
function verifyStoredSession(workspace: string, rows: readonly EvidenceEvent[], options: StoredSessionVerifyOptions, full: boolean): StoredSessionVerifyResult {
  const { sessionRecords, ...settings } = options;
  const errors: string[] = [];
  const seen = new Set<string>();
  const verifier = new StoredSessionVerifier(workspace, { ...settings, requireSessionRecords: sessionRecords !== undefined }, id => {
    const duplicate = seen.has(id);
    seen.add(id);
    return duplicate;
  }, verificationAuthority(workspace, options, errors, rows), errors, full);
  if (!verifier.active) return verifier.finish();
  for (const row of rows) verifier.visitEvent(row);
  const fullErrors = full ? verifyFullHistory(workspace, rows, options) : [];
  for (const record of sessionRecords ?? []) verifier.visitSessionRecord(record);
  return verifier.finish(visit => rows.forEach(visit), fullErrors);
}

function verifyFullHistory(workspace: string, rows: readonly EvidenceEvent[], { trust, localReadOnly = false, closedPayloads }: StoredSessionVerifyOptions): string[] {
  const errors: string[] = [];
  try { validateSurfaceCompactions(workspace, rows, { trust, localReadOnly, ...(closedPayloads && { blobKeyOptional: "closed" as const }) }); }
  catch (error) {
    // The envelope check reports malformed metadata with the event ID.
    if (!(error instanceof MalformedStoredMetadata)) errors.push(`Session compaction invalid: ${error instanceof Error ? error.message : "unsupported history"}`);
  }
  let opened: EvidenceEvent[];
  try { opened = rows.map(row => evidenceForSessionVerification(workspace, row, localReadOnly)); }
  catch {
    // The per-event check names the row whose sealed metadata did not authenticate.
    errors.push("Session history rules not checked: stored metadata did not authenticate");
    return errors;
  }
  for (const problem of overflowRetryProblems(opened)) errors.push(`Session overflow retry invalid: ${problem}`);
  for (const problem of routeFailoverProblems(opened)) errors.push(`Session route switch invalid: ${problem}`);
  for (const problem of historyRuleProblems(opened)) errors.push(`Session history rule invalid: ${problem}`); // HP-53/HP-54
  return errors;
}
