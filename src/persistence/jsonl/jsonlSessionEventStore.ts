/**
 * The JSONL backend: signed, hash-chained session events in an append-only file.
 *
 * This is NOT an unsigned fast path. dsh's JSONL session logs carry no
 * signatures at all, which is the single largest capability gap between its
 * persistence layer and AMC's; a JSONL backend here that dropped signing to win
 * a benchmark would have thrown away the differentiator the plan says to keep.
 * So every row this backend writes is built from the SAME pre-image helpers the
 * SQLite ledger uses (`canonicalMetadataForHash`, `sanitizeMetaForHash`),
 * chained on `prev_event_hash`, and signed over its own `event_hash` with the
 * workspace monitor key. A row written here and a row written by the ledger
 * differ only in where the bytes landed.
 *
 * Where the two backends genuinely differ, the difference is DECLARED on
 * `capabilities` rather than glossed:
 *
 *  - `concurrentWriters: false`. SQLite serialises writers with BEGIN
 *    IMMEDIATE; a file append has no equivalent, and two writers reading the
 *    same chain head would fork the chain. A writer lock refuses the second
 *    writer at open, turning a silent corruption into a loud failure.
 *  - `powerLossDurable: false`. Every append fsyncs, matching the ledger's
 *    `synchronous = FULL` default, but Node exposes no `F_FULLFSYNC`, so on
 *    macOS/APFS the drive write cache is not flushed. SQLite CAN reach real
 *    power-loss durability here (`PRAGMA fullfsync`, ~96x cost, opt-in per
 *    ADR-0009); this backend cannot, and says so instead of implying parity.
 *
 * What it does NOT differ on, deliberately: the untrusted-writer refusal, the
 * per-event payload size limit, blob-backed payloads, the not-idempotent seal.
 * Each of those is a rule a second backend could quietly become a way around,
 * so each is mirrored here and asserted by the shared conformance suite.
 *
 * One capability is genuinely absent rather than merely different: automatic
 * incident linking, which lives in the same SQLite database as the ledger. For
 * session events this is a no-op on both backends — the 18 spine event types
 * are deliberately excluded from AUTO_INCIDENT_FALLBACK_EVENT_TYPES — so no
 * session-path behaviour changes, but a non-session use of this backend would
 * not get incident auto-linking.
 */
import { randomUUID, type KeyObject } from "node:crypto";
import { join } from "node:path";
import type { EvidenceEvent, SessionRecord } from "../../types.js";
import { assertSessionWriteAllowed } from "../../session/sessionOwnership.js";
import { nativeContinuationTarget } from "../../session/jsonlContinuation.js";
import { verifyJsonlWriterHistory } from "../../session/sessionEventHistory.js";
import { nativeStartTarget, reportJsonlNativeStart } from "../../session/sessionNativeStart.js";
import { publishSessionSealBoundary, SessionSealOrigins } from "../../session/sessionSealBoundary.js"; import { recordLedgerHead } from "../../session/ledgerHeadAnchor.js";
import { SESSION_SEAL_V2_PREFIX, sessionSealDigest } from "../../trust/sessionSealFormat.js";
import { withContainedJsonlReads } from "./containedJsonl.js";
import { assertNoRestore } from "../../lifecycle/restoreLock.js";
import { ensureSigningKeys, signHexDigestWith } from "../../crypto/keys.js";
import { cachedSigningKey } from "../../keys/cachedSigningKey.js";
import { withOperationalLedgerRow } from "../../keys/operationalLedgerWriter.js";
import { loadOpsPolicy } from "../../ops/policy.js";
import { queueEvidenceEventSpan } from "../../observability/otelExporter.js";
import { ensureDir } from "../../utils/fs.js";
import { readSessionRecords, type SessionLifecycleLine } from "./sessionRecords.js";
import { assertAdmittedSessionRow, buildSessionEventRow, EMPTY_SESSION_SEAL_DIGEST, GLOBAL_GENESIS, storeSessionPayload } from "../sessionEventRows.js";
import {
  SESSION_STORE_READ_ONLY,
  SESSION_STORE_SEALED,
  type SessionEventStore,
  type SessionStoreOpenOptions,
  type SessionStoreAppendInput,
  type SessionStoreAppendResult,
  type SessionStoreCapabilities,
  type SessionStoreSeal,
  type SessionStoreStartParams
} from "../sessionEventStore.js";
import { historyAuthenticationRefusal, recordStartRefusal } from "../../session/startRefusal.js";
import { SessionHistoryRefused } from "../../session/sessionHistoryReader.js";
import {
  AppendOnlyFile,
  JsonlWriterLock,
  jsonlEventsPath,
  jsonlLockPath,
  jsonlRoot,
  jsonlSessionsPath,
  lastEventHash,
  readEventRows,
  serializeEventRow
} from "./jsonlEventLog.js";

function authenticateWriterHistory(workspace: string, prior: readonly EvidenceEvent[], records: readonly SessionRecord[],
  target: string | undefined, genericWriter: boolean) {
  try { return verifyJsonlWriterHistory(workspace, prior, records, target, genericWriter); }
  catch (error) {
    throw historyAuthenticationRefusal("JSONL writer refused: existing history failed authentication.",
      [error instanceof SessionHistoryRefused ? error.message.slice(error.code.length + 2)
        : error instanceof Error ? error.message : "the history could not be read"], error);
  }
}

export class JsonlSessionEventStore implements SessionEventStore {
  readonly workspace: string;
  readonly backendId = "jsonl" as const;
  readonly capabilities: SessionStoreCapabilities = {
    powerLossDurable: false,
    concurrentWriters: false
  };
  readonly readOnly: boolean;

  // Null in read-only mode: a reader holds no lock and no descriptors, so
  // verifying a live session does not have to stop it.
  private readonly lock: JsonlWriterLock | null;
  private readonly events: AppendOnlyFile | null;
  private readonly sessions: AppendOnlyFile | null;
  private readonly unsignedSignatures: boolean;
  private readonly sealOrigins: SessionSealOrigins;
  private readonly continuationSessionId: string | undefined;
  private readonly newSessionId: string | undefined;
  private readonly isolatedSessionIds: ReadonlySet<string>;
  private readonly startRefusal: Error | undefined;

  /**
   * Every event id already in the log, seeded once at open.
   *
   * SQLite gets uniqueness free from `id TEXT PRIMARY KEY`. Re-scanning the log
   * per append to match it would be O(n²) over a session, so the set is built
   * once (O(n) at open) and maintained on write. Without it a caller-supplied
   * duplicate id would produce two rows the verifier's payload/receipt lookups
   * disagree about.
   */
  private readonly knownEventIds: Set<string>;

  private headHash: string;
  private readonly monitorSigningKey: () => KeyObject;
  private opsPolicyCache: ReturnType<typeof loadOpsPolicy> | null = null;
  private closed = false;

  constructor(workspace: string, options: SessionStoreOpenOptions = {}) {
    this.workspace = workspace;
    this.sealOrigins = new SessionSealOrigins(workspace, "jsonl");
    this.monitorSigningKey = cachedSigningKey(workspace, "ledger-row");
    this.readOnly = options.readOnly ?? false;
    this.unsignedSignatures = process.env.AMC_NO_SIGN === "1";

    let lock: JsonlWriterLock | null = null;
    let events: AppendOnlyFile | null = null;
    let sessions: AppendOnlyFile | null = null;
    let head: string = GLOBAL_GENESIS;
    let ids = new Set<string>();
    let target: string | undefined;
    let newSessionId: string | undefined;
    let admission: ReturnType<typeof verifyJsonlWriterHistory> = { findings: [] };

    // A read-only open creates nothing and locks nothing: a verifier that had
    // to mkdir, ensure keys, or take a lock before inspecting a workspace would
    // be changing the thing it is inspecting.
    if (!this.readOnly) {
      ensureDir(jsonlRoot(workspace));
      ensureDir(join(workspace, ".amc", "blobs"));
      // The lock comes before the descriptors: a refused writer must not have
      // created or touched the log files on its way to the error.
      assertNoRestore(workspace);
      lock = new JsonlWriterLock(jsonlLockPath(workspace));
      try {
        assertNoRestore(workspace);
        // Authenticate the STORE contract under its mutex. Generic producers
        // have a lower-level schema than native SessionService, so the native
        // continuation callback separately checks original native identity,
        // selected workspace, ownership, configuration and reconstruction.
        // Neither verification reads an empty operations database as history.
        const prior = withContainedJsonlReads(() => readEventRows(workspace));
        const records = [...withContainedJsonlReads(() => readSessionRecords(workspace)).values()];
        target = nativeContinuationTarget(workspace, options.beforeWriterOpen);
        newSessionId = nativeStartTarget(workspace, "jsonl", options.beforeWriterOpen);
        admission = authenticateWriterHistory(workspace, prior, records, target, target === undefined && newSessionId === undefined);
        if (newSessionId !== undefined && (prior.some(row => row.session_id === newSessionId) || records.some(record => record.session_id === newSessionId))) {
          throw new Error("The new native session identity already belongs to persisted history.");
        }
        reportJsonlNativeStart(workspace, options.beforeWriterOpen, admission.findings);
        options.beforeWriterOpen?.();
        lock.assertHeld();
        if (!this.unsignedSignatures) ensureSigningKeys(workspace);
        head = prior.at(-1)?.event_hash ?? GLOBAL_GENESIS;
        ids = new Set(prior.map((row) => row.id));
        events = new AppendOnlyFile(jsonlEventsPath(workspace));
        sessions = new AppendOnlyFile(jsonlSessionsPath(workspace));
      } catch (error) {
        // Release everything this constructor managed to take, or a failed open
        // leaves a descriptor and a lock behind that nothing will ever close.
        events?.close();
        sessions?.close();
        lock.release();
        // Recorded once the JSONL lock is released; the ops audit row goes to the workspace ledger.
        throw recordStartRefusal(workspace, newSessionId ?? null, error);
      }
    }

    this.lock = lock;
    this.events = events;
    this.sessions = sessions;
    this.headHash = head;
    this.knownEventIds = ids;
    this.continuationSessionId = target;
    this.newSessionId = newSessionId;
    this.isolatedSessionIds = new Set(admission.findings.map(finding => finding.sessionId));
    this.startRefusal = admission.startRefusal;
  }

  startSession(params: SessionStoreStartParams): void {
    this.assertWritable(params.sessionId);
    if (this.startRefusal) throw this.startRefusal;
    if (readSessionRecords(this.workspace).has(params.sessionId)) {
      throw new Error(`session already started: ${params.sessionId}`);
    }
    const line: SessionLifecycleLine = {
      op: "start",
      session_id: params.sessionId,
      started_ts: Date.now(),
      runtime: params.runtime,
      binary_path: params.binaryPath,
      binary_sha256: params.binarySha256
    };
    this.writeSessionLine(line);
    if (!this.unsignedSignatures) this.sealOrigins.started(params.sessionId, line.started_ts);
  }

  appendSessionEvent(input: SessionStoreAppendInput): SessionStoreAppendResult {
    this.assertWritable(input.sessionId);
    assertAdmittedSessionRow(input);
    const sessionRows = this.readSessionEvents(input.sessionId);
    const record = this.readSessionRecord(input.sessionId);
    if (record === null && this.startRefusal) throw this.startRefusal;
    assertSessionWriteAllowed(input, sessionRows[sessionRows.length - 1] ?? null, record);
    const id = input.id ?? randomUUID();
    if (this.knownEventIds.has(id)) {
      throw new Error(`duplicate event id: ${id}`);
    }
    const ts = input.ts ?? Date.now();
    return withOperationalLedgerRow(this.workspace, "jsonl-evidence", input.meta, ts, metadata => {
      if ((lastEventHash(this.workspace) ?? GLOBAL_GENESIS) !== this.headHash) throw new Error("the JSONL head changed outside this writer; reopen and verify it");
      const stored = storeSessionPayload(this.workspace, this.getOpsPolicy(), input.payload);
      const row = buildSessionEventRow({
        id, ts, input, metaJson: JSON.stringify(metadata), stored, prevHash: this.headHash,
        sign: (digest) => this.signMonitorDigest(digest)
      });
      const { event_hash: eventHash, writer_sig: writerSig } = row;

      this.appendOnlyEvents().appendLine(serializeEventRow(row));

      // Advance ONLY after the write returned, exactly as the ledger advances only
      // after its transaction commits: a throw above must leave the head pointing
      // at the last durable row so a retry re-chains from the truth.
      this.headHash = eventHash;
      this.knownEventIds.add(id);
      if (!this.unsignedSignatures && sessionRows.length === 0) this.sealOrigins.appended(row, record?.started_ts);
      queueEvidenceEventSpan(row, this.workspace);

      return { id, ts, payloadSha256: stored.sha, eventHash, writerSig };
    });
  }

  readSessionEvents(sessionId: string): readonly EvidenceEvent[] {
    this.assertOpen();
    return readEventRows(this.workspace).filter((row) => row.session_id === sessionId);
  }

  readAllEvents(): readonly EvidenceEvent[] {
    this.assertOpen();
    return readEventRows(this.workspace);
  }

  readSessionRecord(sessionId: string): SessionRecord | null {
    this.assertOpen();
    return readSessionRecords(this.workspace).get(sessionId) ?? null;
  }

  sealSession(sessionId: string): SessionStoreSeal {
    this.assertWritable(sessionId);
    const records = withContainedJsonlReads(() => readSessionRecords(this.workspace));
    const record = records.get(sessionId);
    if (record === undefined) {
      throw new Error(`cannot seal unknown session: ${sessionId}`);
    }
    if (record.session_final_event_hash !== null || record.session_seal_sig !== null) {
      throw new Error(SESSION_STORE_SEALED);
    }
    const events = withContainedJsonlReads(() => readEventRows(this.workspace));
    let tail: string | null = null;
    for (const event of events) if (event.session_id === sessionId) tail = event.event_hash;
    const finalEventHash = tail ?? EMPTY_SESSION_SEAL_DIGEST;
    const sealSig = this.unsignedSignatures ? "unsigned"
      : SESSION_SEAL_V2_PREFIX + this.signMonitorDigest(sessionSealDigest(sessionId, tail));
    const endedTs = Date.now();
    const line: SessionLifecycleLine = {
      op: "seal",
      session_id: sessionId,
      ended_ts: endedTs,
      session_final_event_hash: finalEventHash,
      session_seal_sig: sealSig
    };
    this.writeSessionLine(line);
    if (!this.unsignedSignatures) {
      records.set(sessionId, { ...record, ended_ts: endedTs, session_final_event_hash: finalEventHash, session_seal_sig: sealSig });
      publishSessionSealBoundary(this.workspace, "jsonl", events, records.values(), line);
    }
    recordLedgerHead(this.workspace, "jsonl"); // head anchor: never fails the seal
    return { sessionId, endedTs, finalEventHash, sealSig };
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.events?.close();
    this.sessions?.close();
    this.lock?.release();
  }

  // Writable-mode descriptors. assertWritable has already run, so a null here
  // would be a coding error rather than a caller error.
  private appendOnlyEvents(): AppendOnlyFile {
    if (this.events === null) {
      throw new Error(SESSION_STORE_READ_ONLY);
    }
    return this.events;
  }

  private writeSessionLine(line: SessionLifecycleLine): void {
    if (this.sessions === null) {
      throw new Error(SESSION_STORE_READ_ONLY);
    }
    this.sessions.appendLine(JSON.stringify(line));
  }

  private getOpsPolicy(): ReturnType<typeof loadOpsPolicy> {
    if (this.opsPolicyCache === null) {
      this.opsPolicyCache = loadOpsPolicy(this.workspace);
    }
    return this.opsPolicyCache;
  }

  private signMonitorDigest(digestHex: string): string {
    return this.unsignedSignatures ? "unsigned" : signHexDigestWith(this.monitorSigningKey(), digestHex);
  }

  /**
   * Mirrors `Ledger.assertTrustedWriter`. Without it the JSONL backend would be
   * a way for an evaluated agent process — the untrusted party AMC exists to
   * observe — to write evidence the SQLite backend would have refused.
   */
  private assertWritable(sessionId: string): void {
    this.assertOpen();
    if (this.readOnly) {
      throw new Error(SESSION_STORE_READ_ONLY);
    }
    if (this.continuationSessionId !== undefined && sessionId !== this.continuationSessionId) {
      throw new Error("This JSONL continuation writer may only write its authenticated session.");
    }
    if (this.newSessionId !== undefined && sessionId !== this.newSessionId) throw new Error("The native writer is bound to a different session.");
    if (this.isolatedSessionIds.has(sessionId)) throw new Error("The JSONL writer cannot write a session whose evidence failed verification.");
    this.lock?.assertHeld();
    if (process.env.AMC_EVALUATED_AGENT === "1") {
      throw new Error("untrusted evaluated agent process cannot write to AMC ledger");
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("JsonlSessionEventStore used after close()");
    }
  }
}
