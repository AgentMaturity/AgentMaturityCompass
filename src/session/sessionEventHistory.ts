import type { EvidenceEvent, SessionRecord } from "../types.js";
import { evidenceWithOpenedMetadata, MalformedStoredMetadata } from "../ledger/encryption/ledgerCipher.js";
import Database from "better-sqlite3";
import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { jsonlEventsPath, jsonlSessionsPath, readEventRows, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { verifyStoredSessionEventMetadata, verifyStoredSessionEvents, type StoredSessionTrustRoot } from "../persistence/sessionStoreVerification.js";
import { admitRowEnvelope, rowEnvelope } from "./sessionTypes.js";
import { exactHistoryId, historyRefuse, openHistoryReader, SessionHistoryLimit, SessionHistoryRefused, WorkspaceHistoryOrphanRefused,
  type SessionHistoryRefusal } from "./sessionHistoryReader.js";
import { normalizeSha256, sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { boundProviderKey, keysetPaths } from "../keys/keyset.js";
import { describeSessionOrphan, verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import { workspaceSelfTrust, type TrustContext } from "../trust/trustContext.js";
import { hasCompleteJsonlRecords } from "./jsonlAppendBoundary.js";
import { SqliteSessionEventStore } from "../persistence/sqliteSessionEventStore.js";
import { visitContainedJsonl, withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { resolveSessionOrphanDispositions, type SessionOrphanFinding } from "./sessionOrphanDisposition.js";
import { sessionSealVerification } from "./sessionSealVerification.js";
import { hasSessionWriter } from "./sessionOwnership.js";

export { SessionHistoryLimit, SessionHistoryRefused, type SessionHistoryRefusal, WorkspaceHistoryOrphanRefused,
  WORKSPACE_ORPHAN_REMEDIATION } from "./sessionHistoryReader.js";
export interface SessionEventHistoryOptions {
  readonly workspace: string;
  /** Omit for ALL selected-store events, as required by workspace spill lifecycle operations. */
  readonly sessionId?: string;
  /** Optional match against the native session/open identity; requires sessionId. */
  readonly agentId?: string;
  readonly expectedMonitorFingerprint?: string;
  /** Independently saved head of the requested scope; detects a valid-prefix rollback. */
  readonly expectedHeadEventHash?: string;
  readonly requireSealed?: boolean;
  /** Explicit opt-in: opens event payloads, may require keys, refuses unsupported retention. */
  readonly verifyPayloads?: boolean;
}
export interface SessionEventHistory {
  readonly format: "amc-session-event-history-v1";
  readonly workspace: string;
  readonly backend: SessionStoreBackendId;
  readonly scope: "workspace" | "session";
  readonly sessionId: string | null;
  /** Actual persisted rows in append order, never a conversation projection. */
  readonly events: readonly Readonly<EvidenceEvent>[];
  readonly sessions: readonly Readonly<SessionRecord>[];
  readonly headEventHash: string;
  readonly storeHeadEventHash: string;
  readonly historySha256: string;
  readonly sealed: boolean;
  readonly verification: {
    readonly metadata: "hashes-signatures-global-and-session-chains";
    readonly checkedStoreEventCount: number;
    readonly payloads: "not-read" | "verified";
    readonly retainedOutput: "not-read";
    readonly trustRoot: StoredSessionTrustRoot;
    readonly completeness: "all-available-events-in-requested-scope";
    readonly rollbackProtection: "expected-head-matched" | "no-external-head";
    /** Workspace results omit the content of these sessions after checking the shared event chain. */
    readonly quarantinedSessions?: readonly string[];
  };
}

function assertRows(events: readonly EvidenceEvent[]): void {
  if (!events.length) historyRefuse("MISSING", "Selected persisted history has no events; an empty store is not verified evidence.");
  for (const row of events) assertHistoryRow(row);
}

function assertHistoryRow(row: EvidenceEvent) {
  for (const key of ["id", "session_id", "runtime", "event_type", "meta_json", "writer_sig", "prev_event_hash"] as const) {
    if (typeof row[key] !== "string" || !row[key]) historyRefuse("TAMPERED", "A persisted event has missing required fields.");
  }
  if (!Number.isSafeInteger(row.ts) || row.ts < 0
    || !/^[a-f0-9]{64}$/.test(row.event_hash) || !/^[a-f0-9]{64}$/.test(row.payload_sha256)) {
    historyRefuse("TAMPERED", "A persisted event has invalid timestamp or digest fields.");
  }
  const admission = admitRowEnvelope(row);
  if (!admission.ok) historyRefuse(admission.code, admission.message);
  return admission.envelope;
}

interface OpeningFact {
  readonly runtime: string;
  readonly openingAgent: string | null;
  readonly compositionDigest: string | undefined;
  readonly runtimeMatches: boolean;
  readonly opened: boolean;
  closed: boolean;
}

function openingFact(row: EvidenceEvent): OpeningFact {
  const opened = row.event_type === "session/open";
  const open = opened ? JSON.parse(row.meta_json) as Record<string, unknown> : {};
  return { opened, runtime: row.runtime, runtimeMatches: open.runtime === undefined || open.runtime === row.runtime,
    compositionDigest: typeof open.compositionDigest === "string" ? normalizeSha256(open.compositionDigest) : undefined,
    openingAgent: typeof open.agentId === "string" ? open.agentId : null, closed: row.event_type === "session/close" };
}

function openingOf(id: string, events: readonly EvidenceEvent[]): OpeningFact | undefined {
  const native = events.filter(row => row.session_id === id && rowEnvelope(row) !== null);
  if (native.length === 0) return undefined;
  return { ...openingFact(native[0]!), closed: native.some(row => row.event_type === "session/close") };
}

function assertRecord(record: SessionRecord | null, id: string, events: readonly EvidenceEvent[],
  omission?: SessionOrphanFinding["reasonCode"]): asserts record is SessionRecord {
  assertHistoryRecord(record, id, openingOf(id, events), omission);
}

function assertHistoryRecord(record: SessionRecord | null, id: string, opening?: OpeningFact,
  omission?: SessionOrphanFinding["reasonCode"]): asserts record is SessionRecord {
  if (!record || record.session_id !== id) historyRefuse("MISSING", "An event's exact session lifecycle record is missing.");
  if (!Number.isSafeInteger(record.started_ts) || record.started_ts < 0
    || typeof record.runtime !== "string" || typeof record.binary_path !== "string" || typeof record.binary_sha256 !== "string") {
    historyRefuse("TAMPERED", "A session lifecycle record is malformed.");
  }
  const sealedFields = [record.ended_ts, record.session_final_event_hash, record.session_seal_sig];
  if (sealedFields.some(value => value !== null) && (sealedFields.some(value => value === null)
    || !Number.isSafeInteger(record.ended_ts) || record.ended_ts! < record.started_ts
    || typeof record.session_final_event_hash !== "string" || !/^[a-f0-9]{64}$/.test(record.session_final_event_hash)
    || typeof record.session_seal_sig !== "string")) historyRefuse("TAMPERED", "A session lifecycle seal is incomplete or malformed.");
  if (opening) {
    if (!opening.opened) {
      if (omission === "missing-open") return;
      historyRefuse("TAMPERED", "Native history has no initial signed session/open.");
    }
    if (opening.runtime !== record.runtime || !opening.runtimeMatches || opening.openingAgent !== record.binary_path
      || (opening.compositionDigest !== undefined && opening.compositionDigest !== record.binary_sha256)) {
      historyRefuse("IDENTITY_MISMATCH", "Persisted lifecycle identity differs from signed session/open.");
    }
    if (omission !== "missing-seal" && opening.closed && record.ended_ts === null) {
      historyRefuse("UNSEALED", "A signed session/close exists without its final lifecycle seal; restore or explicitly repair the original evidence.");
    }
  }
}

/**
 * Load complete available persisted evidence after restart, using the recorded
 * backend. Always authenticates the FULL store before any session selection.
 * No writers, model calls, key creation, repair or retained-output decryption.
 */
export function loadSessionEventHistory(options: SessionEventHistoryOptions): SessionEventHistory {
  return loadHistory(options).history;
}

/** Decisions that rely on absence or uniqueness need the complete workspace history. */
export function loadCompleteSessionEventHistory(options: Omit<SessionEventHistoryOptions, "sessionId">): SessionEventHistory {
  const { history, findings } = loadHistory(options);
  // A record-only start has no rows to omit; schedules and rewind have never refused it.
  const omitted = findings.find(finding => finding.disposition === "quarantined" && finding.reasonCode !== "empty-start");
  if (omitted) historyRefuse(ORPHAN_CODES[omitted.reasonCode], `${describeSessionOrphan(omitted)} This operation requires complete workspace history.`);
  return history;
}

interface SnapshotLimits {
  readonly maxRowBytes: number;
  readonly maxSessions: number;
  readonly maxFileBytes: number;
  readonly check?: () => void;
}

export interface SessionHistorySnapshot {
  readonly workspace: string;
  readonly backend: "sqlite" | "jsonl";
  visitEvents(visit: (row: EvidenceEvent, bytes: number) => void): { peakEventRows: number };
  visitSessionRecords(visit: (record: SessionRecord) => void): void;
}

type SnapshotRows = Pick<SessionHistorySnapshot, "visitEvents" | "visitSessionRecords">;

const EVENT_COLUMNS = ["id", "ts", "session_id", "runtime", "event_type", "payload_path", "payload_inline", "payload_sha256",
  "meta_json", "prev_event_hash", "event_hash", "writer_sig", "canonical_payload_path", "canonical_payload_inline", "blob_ref",
  "archived", "archive_segment_id", "archive_manifest_sha256", "payload_pruned", "payload_pruned_ts"] as const;
const LIFECYCLE_COLUMNS = ["session_id", "started_ts", "ended_ts", "runtime", "binary_path", "binary_sha256",
  "session_final_event_hash", "session_seal_sig"] as const;
const SESSION_IDENTITY_BYTES = 1024;
const LIFECYCLE_ROW_BYTES = 16 * 1024;
const JSONL_LIFECYCLE_BYTES = 8 * 1024 * 1024;

function rowBytesSql(columns: readonly string[]): string {
  return columns.map(name => `coalesce(length(CAST(${name} AS BLOB)), 0)`).join(" + ");
}

function sqliteSnapshotRows(db: Database.Database, limits: SnapshotLimits): SnapshotRows {
  const hasColumn = db.prepare("SELECT 1 FROM pragma_table_info('evidence_events') WHERE name = ?");
  const eventColumns = EVENT_COLUMNS.filter(name => hasColumn.get(name));
  const eventSizes = db.prepare(`SELECT rowid AS address, ${rowBytesSql(eventColumns)} AS bytes FROM evidence_events ORDER BY rowid`).safeIntegers();
  const event = db.prepare(`SELECT ${eventColumns.join(", ")} FROM evidence_events WHERE rowid = ?`);
  const recordSizes = db.prepare(`SELECT rowid AS address, ${rowBytesSql(LIFECYCLE_COLUMNS)} AS bytes FROM sessions ORDER BY rowid`).safeIntegers();
  const record = db.prepare(`SELECT ${LIFECYCLE_COLUMNS.join(", ")} FROM sessions WHERE rowid = ?`);
  return {
    visitEvents: visit => {
      let live = 0, peakEventRows = 0;
      for (const { address, bytes } of eventSizes.iterate() as Iterable<{ address: bigint; bytes: bigint }>) {
        limits.check?.();
        if (bytes > limits.maxRowBytes) throw new SessionHistoryLimit();
        peakEventRows = Math.max(peakEventRows, ++live);
        try { visit(event.get(address) as EvidenceEvent, Number(bytes)); }
        finally { live--; }
      }
      return { peakEventRows };
    },
    visitSessionRecords: visit => {
      for (const { address, bytes } of recordSizes.iterate() as Iterable<{ address: bigint; bytes: bigint }>) {
        limits.check?.();
        if (bytes > Math.min(LIFECYCLE_ROW_BYTES, limits.maxRowBytes)) throw new SessionHistoryLimit();
        visit(record.get(address) as SessionRecord);
      }
    }
  };
}

function admitFileSizes(files: readonly string[], maxBytes: number): void {
  for (const file of files) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) historyRefuse("UNSAFE_PATH", "The history path is unsafe.");
    if (stat && stat.size > maxBytes) throw new SessionHistoryLimit();
  }
}

function withSqliteSnapshotRows<T>(workspace: string, limits: SnapshotLimits, read: (snapshot: SnapshotRows) => T): T {
  const path = join(workspace, ".amc", "evidence.sqlite");
  const files = ["", "-wal", "-journal", "-shm"].map(suffix => path + suffix);
  admitFileSizes(files, limits.maxFileBytes);
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      // The first SELECT establishes the read snapshot before either stream is visited.
      if (db.prepare("SELECT 1 FROM sessions LIMIT 1 OFFSET ?").get(limits.maxSessions)) throw new SessionHistoryLimit();
      admitFileSizes(files, limits.maxFileBytes);
      return read(sqliteSnapshotRows(db, limits));
    })();
  } finally { db.close(); }
}

function admitJsonlLifecycle(workspace: string, path: string, limits: SnapshotLimits): void {
  let starts = 0;
  visitContainedJsonl(workspace, path, (line, lineNumber) => {
    limits.check?.();
    if (lineNumber > 2 * limits.maxSessions || Buffer.byteLength(line) > Math.min(LIFECYCLE_ROW_BYTES, limits.maxRowBytes)) {
      throw new SessionHistoryLimit();
    }
    const record: unknown = JSON.parse(line);
    if (record && typeof record === "object" && "op" in record && record.op === "start" && ++starts > limits.maxSessions) {
      throw new SessionHistoryLimit();
    }
  });
}

function jsonlSnapshotRows(reader: ReturnType<typeof openHistoryReader>, limits: SnapshotLimits): SnapshotRows {
  const { workspace } = reader;
  const sessionsPath = jsonlSessionsPath(workspace);
  const lifecycleBytes = Math.min(JSONL_LIFECYCLE_BYTES, limits.maxFileBytes);
  admitFileSizes([jsonlEventsPath(workspace)], limits.maxFileBytes);
  admitFileSizes([sessionsPath], lifecycleBytes);
  admitJsonlLifecycle(workspace, sessionsPath, limits);
  return {
    visitEvents: visit => {
      let live = 0, peakEventRows = 0;
      visitEventRows(workspace, (row, bytes) => {
        limits.check?.();
        if (bytes > limits.maxRowBytes) throw new SessionHistoryLimit();
        peakEventRows = Math.max(peakEventRows, ++live);
        try { visit(row, bytes); }
        finally { live--; }
      });
      return { peakEventRows };
    },
    visitSessionRecords: visit => {
      reader.assertUnchanged();
      const records = readSessionRecords(workspace, lifecycleBytes);
      if (records.size > limits.maxSessions) throw new SessionHistoryLimit();
      for (const record of records.values()) {
        limits.check?.();
        visit(record);
      }
    }
  };
}

function visitSnapshot<T>(workspace: string, backend: SessionHistorySnapshot["backend"], rows: SnapshotRows, limits: SnapshotLimits,
  read: (snapshot: SessionHistorySnapshot) => T): T {
  const facts = new Map<string, OpeningFact | undefined>();
  let active = true;
  const requireActive = () => {
    if (!active) historyRefuse("CHANGED", "The history snapshot is closed.");
  };
  const visitRow: SessionHistorySnapshot["visitEvents"] = visit => {
    requireActive();
    return rows.visitEvents((row, bytes) => {
      const envelope = assertHistoryRow(row);
      if (Buffer.byteLength(row.session_id) > SESSION_IDENTITY_BYTES) throw new SessionHistoryLimit();
      if (!facts.has(row.session_id)) {
        if (facts.size === limits.maxSessions) throw new SessionHistoryLimit();
        facts.set(row.session_id, undefined);
      }
      if (envelope !== null) {
        const fact = facts.get(row.session_id);
        if (fact === undefined) {
          const opening = openingFact(row);
          if (Buffer.byteLength(opening.openingAgent ?? "") > SESSION_IDENTITY_BYTES
            || Buffer.byteLength(opening.runtime) > SESSION_IDENTITY_BYTES) throw new SessionHistoryLimit();
          facts.set(row.session_id, opening);
        } else if (row.event_type === "session/close") fact.closed = true;
      }
      visit(row, bytes);
    });
  };
  const snapshot: SessionHistorySnapshot = {
    workspace, backend,
    visitEvents: visitRow,
    visitSessionRecords: visit => {
      requireActive();
      rows.visitSessionRecords(record => {
        if (typeof record.session_id !== "string" || !record.session_id) historyRefuse("TAMPERED", "A session lifecycle record is malformed.");
        if (Buffer.byteLength(record.session_id) > SESSION_IDENTITY_BYTES) throw new SessionHistoryLimit();
        assertHistoryRecord(record, record.session_id, facts.get(record.session_id));
        visit(record);
      });
    }
  };
  try { return read(snapshot); }
  finally { active = false; }
}

function fenceLedgerRowAuthority(workspace: string): () => void {
  const { keyset, pending } = keysetPaths(workspace);
  const paths = [keyset, pending, ...["ledger-row.pub", "ledger-row_history.json"].map(name => join(workspace, ".amc", "keys", name))];
  const stamps = () => paths.map(path => {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) historyRefuse("UNSAFE_PATH", "A signing authority path is unsafe.");
    return file ? [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs] : null;
  });
  const before = JSON.stringify(stamps());
  return () => {
    if (JSON.stringify(stamps()) !== before) historyRefuse("CHANGED", "Signing authority changed during snapshot loading.");
  };
}

/** Read while the selected persisted history is pinned, and return only after checking the file fence. */
export function withSessionHistorySnapshot<T>(workspacePath: string, limits: SnapshotLimits, read: (snapshot: SessionHistorySnapshot) => T): T {
  if ([limits.maxRowBytes, limits.maxSessions, limits.maxFileBytes].some(value => !Number.isSafeInteger(value) || value < 1)) {
    historyRefuse("INVALID_INPUT", "History snapshot limits must be positive whole numbers.");
  }
  const requested = resolve(workspacePath);
  const canonical = realpathSync(requested);
  const selected = process.env.AMC_SESSION_STORE;
  const reader = openHistoryReader(requested, canonical);
  try {
    const assertAuthorityUnchanged = fenceLedgerRowAuthority(reader.workspace);
    if (boundProviderKey(reader.workspace, "ledger-row") !== null) {
      historyRefuse("UNSUPPORTED_FORMAT", "Bounded search cannot verify a provider-backed history.");
    }
    const run = (backend: SessionHistorySnapshot["backend"], rows: SnapshotRows): T => {
      const result = visitSnapshot(reader.workspace, backend, rows, limits, read);
      if (realpathSync(requested) !== canonical || process.env.AMC_SESSION_STORE !== selected) {
        historyRefuse("CHANGED", "The selected workspace or history backend changed during snapshot loading.");
      }
      reader.assertUnchanged();
      assertAuthorityUnchanged();
      return result;
    };
    return reader.backend === "sqlite" ? withSqliteSnapshotRows(reader.workspace, limits, rows => run("sqlite", rows))
      : run("jsonl", jsonlSnapshotRows(reader, limits));
  } finally { reader.store.close(); }
}

interface SqliteReadLimit { readonly rows: number; readonly sessions: number; readonly fileBytes: number }
interface HistoryReadLimits {
  readonly sqlite: SqliteReadLimit;
  readonly jsonl: { readonly fileBytes: number; readonly rows: number; readonly sessions: number };
}

/** Limit the rows read from SQLite and the bytes read from JSONL before verifying search evidence. */
/** Subject search: the whole workspace within read limits; an unacknowledged orphan refuses, a quarantined one is isolated. */
export function loadBoundedSubjectSearchHistory(options: SessionEventHistoryOptions, readLimits: HistoryReadLimits) {
  const { history, checkedStoreSessionCount, findings } = loadHistory(options, { readLimits });
  // Search cannot tell a record-only start from a session whose rows were deleted until its owner acknowledges it.
  const open = findings.find(finding => finding.disposition !== "quarantined");
  if (open) throw new WorkspaceHistoryOrphanRefused(ORPHAN_CODES[open.reasonCode], describeSessionOrphan(open), open.reason);
  return { history, checkedStoreSessionCount };
}

/** Erasure verification: one exact session within read limits, isolating exactly the quarantine it already verified. */
export function loadBoundedSessionEventHistory(options: SessionEventHistoryOptions, readLimits: HistoryReadLimits,
  quarantinedSessions?: readonly string[]): SessionEventHistory {
  if (!quarantinedSessions?.length) return loadHistory(options, { readLimits }).history;
  if (options.sessionId === undefined) historyRefuse("INVALID_INPUT", "A bounded quarantine read needs the exact target session.");
  const { history, findings } = loadHistory(options, { readLimits, scope: "export", target: options.sessionId });
  const isolated = findings.filter(finding => finding.disposition === "quarantined");
  if (isolated.length !== quarantinedSessions.length || isolated.some(finding => !quarantinedSessions.includes(finding.sessionId))) {
    historyRefuse("TAMPERED", "The isolated sessions differ from the signed quarantine already verified.");
  }
  return history;
}

function readLimitedSqliteHistory(workspace: string, limits: SqliteReadLimit) {
  const path = join(workspace, ".amc", "evidence.sqlite");
  const files = ["", "-wal", "-journal"].map(suffix => path + suffix);
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      db.prepare("SELECT 1 FROM evidence_events LIMIT 1").get(); // Start the read snapshot before checking its files.
      admitFileSizes(files, limits.fileBytes);
      const rows = db.prepare("SELECT * FROM evidence_events ORDER BY rowid LIMIT ?").all(limits.rows + 1) as EvidenceEvent[];
      if (rows.length > limits.rows) throw new SessionHistoryLimit();
      const records = db.prepare("SELECT * FROM sessions LIMIT ?").all(limits.sessions + 1) as SessionRecord[];
      if (records.length > limits.sessions) throw new SessionHistoryLimit();
      return { rows, records };
    })();
  } finally { db.close(); }
}

function readHistoryRows(reader: ReturnType<typeof openHistoryReader>, limits?: HistoryReadLimits): {
  rows: readonly EvidenceEvent[]; records: SessionRecord[];
} {
  if (limits === undefined) {
    if (reader.store instanceof SqliteSessionEventStore) return reader.store.readHistorySnapshot();
    if (reader.backend !== "jsonl") historyRefuse("UNSUPPORTED_FORMAT", "The selected history reader cannot supply a consistent snapshot.");
    return withContainedJsonlReads(() => ({
      rows: reader.store.readAllEvents(), records: [...readSessionRecords(reader.workspace).values()]
    }));
  }

  // The current delegation verifier reopens the complete JSONL stream without a byte limit.
  if (boundProviderKey(reader.workspace, "ledger-row") !== null) {
    historyRefuse("UNSUPPORTED_FORMAT", "Bounded search cannot verify a provider-backed history.");
  }
  if (reader.backend === "sqlite") return readLimitedSqliteHistory(reader.workspace, limits.sqlite);
  const rows = readEventRows(reader.workspace, limits.jsonl.fileBytes);
  const records = readSessionRecords(reader.workspace, limits.jsonl.fileBytes);
  if (rows.length > limits.jsonl.rows || records.size > limits.jsonl.sessions) throw new SessionHistoryLimit();
  return { rows, records: [...records.values()] };
}

/** Internal reader for replay after the command has resolved the source's authority. */
export function loadSessionEventHistoryWithTrust(options: SessionEventHistoryOptions, trust: TrustContext):
  { history: SessionEventHistory; verifiedStore: Pick<SessionEventHistory, "events" | "sessions"> } {
  const { history, verifiedStore } = loadHistory(options, { trust });
  return { history, verifiedStore };
}

/** A session a listing names but cannot read: its lifecycle record is missing, malformed or disagrees with its rows. */
interface UnreadableSession {
  readonly sessionId: string;
  readonly code: SessionHistoryRefusal;
  /** The same words everywhere the session is named (list, detail, export): never "verified". */
  readonly reason: string;
  readonly disposition?: SessionOrphanFinding["disposition"];
}

const UNREADABLE_WHY: Partial<Record<SessionHistoryRefusal, string>> = {
  MISSING: "its start record is missing",
  IDENTITY_MISMATCH: "its start record names a different agent or runtime than its signed opening",
  UNSEALED: "it was closed, but its closing seal is missing"
};

/** Plain words for an unreadable session; `amc verify` on the workspace shows the full detail. */
function unreadableSessionReason(code: SessionHistoryRefusal, findingReason?: string): string {
  const why = findingReason ?? UNREADABLE_WHY[code] ?? "its start record or closing seal is malformed or does not match its events";
  return `This session's record is incomplete and cannot be read: ${why}. It is not verified. Run amc verify in this workspace for the detail.`;
}

/**
 * For listings only (the auditor's session list, \`amc sessions list\`): the whole store is authenticated as
 * loadSessionEventHistory does (chain, signatures, envelopes over every row; a failure there still refuses), but a
 * session whose own lifecycle record is missing, malformed, disagrees with its signed opening or whose seal does not
 * verify is returned in \`unreadable\` with its rows left out of \`history\`, instead of refusing every other session.
 * A caller must show each unreadable session, never drop it and never present it as verified.
 */
export function loadListableSessionHistory(workspace: string, failed?: HistoryFailed):
  { history: SessionEventHistory; unreadable: readonly UnreadableSession[] } {
  const { history, unreadable } = loadHistory({ workspace }, { scope: "list", failed });
  return { history, unreadable };
}

/** Verify all signed evidence and isolate only an eligible unrelated lifecycle omission. */
export function loadScopedSessionEventHistory(options: SessionEventHistoryOptions, scope: "export" | "continuation",
  targetSessionId = options.sessionId) {
  if (scope === "export" && (options.sessionId === undefined || options.sessionId !== targetSessionId)) {
    historyRefuse("INVALID_INPUT", "Scoped export requires an exact target session.");
  }
  return loadHistory(options, { scope, target: targetSessionId });
}

export function inspectSessionOrphans(options: SessionEventHistoryOptions, trust?: TrustContext) {
  const { history, findings, unreadable, warnings, rollbackChecked } = loadHistory(options, { scope: "list", trust });
  const eligible = new Set(unreadable.filter(entry => entry.disposition !== undefined).map(entry => entry.sessionId));
  return { backend: history.backend, findings: findings.filter(entry => eligible.has(entry.sessionId)), warnings, rollbackChecked };
}

type HistoryScope = "strict" | "workspace" | "list" | "export" | "continuation";
/** Hears why the store did not check out, with what stands in it. The refusal follows, so nothing of this is ever a verdict. */
type HistoryFailed = (findings: readonly string[], stored: Pick<SessionEventHistory, "events" | "sessions">) => void;
type HistoryLoadOptions = { readonly trust?: TrustContext; readonly failed?: HistoryFailed } & (
  | { readonly scope?: "strict"; readonly readLimits?: HistoryReadLimits; readonly target?: never }
  | { readonly scope: Exclude<HistoryScope, "strict" | "workspace">; readonly target?: string; readonly readLimits?: HistoryReadLimits }
);
const ORPHAN_CODES = { "empty-start": "MISSING", "missing-lifecycle": "MISSING", "missing-open": "TAMPERED",
  "missing-seal": "UNSEALED", "legacy-empty-seal": "TAMPERED" } as const;

function isolatesFinding(finding: SessionOrphanFinding | undefined, scope: HistoryScope, backend: string, target: string | undefined): boolean {
  if (finding === undefined || finding.sessionId === target) return false;
  if (scope === "workspace") return finding.disposition === "quarantined";
  if (scope === "strict") return target !== undefined && (finding.disposition === "quarantined" || (backend === "jsonl" && finding.reasonCode === "legacy-empty-seal"));
  return finding.disposition === "isolated" || finding.disposition === "quarantined";
}

function lifecycleView({ workspace, backend }: Pick<ReturnType<typeof openHistoryReader>, "workspace" | "backend">, all: readonly EvidenceEvent[], records: readonly SessionRecord[],
  scope: HistoryScope, target: string | undefined, findings: readonly SessionOrphanFinding[], genericWriter = false) {
  const grouped = new Map<string, EvidenceEvent[]>();
  const byId = new Map(records.map(record => [record.session_id, record]));
  const byFinding = new Map(findings.map(finding => [finding.sessionId, finding]));
  for (const row of all) {
    const rows = grouped.get(row.session_id);
    if (rows) rows.push(row); else grouped.set(row.session_id, [row]);
  }
  const unreadable: UnreadableSession[] = [], checked: SessionRecord[] = [];
  let startRefusal: SessionHistoryRefused | undefined;
  for (const id of new Set([...grouped.keys(), ...byFinding.keys()])) {
    const finding = byFinding.get(id);
    const record = byId.get(id) ?? null;
    const rows = grouped.get(id) ?? [];
    const canIsolate = isolatesFinding(finding, scope, backend, target);
    try {
      if (finding && !canIsolate && scope !== "list") {
        if (scope === "workspace") {
          throw new WorkspaceHistoryOrphanRefused(ORPHAN_CODES[finding.reasonCode], describeSessionOrphan(finding), finding.reason);
        }
        historyRefuse(ORPHAN_CODES[finding.reasonCode], finding.reason + ".");
      }
      if (record || !finding) assertRecord(record, id, rows, scope === "list" || canIsolate ? finding?.reasonCode : undefined);
      if (record) checked.push(record);
      if (finding) unreadable.push({ sessionId: id, code: ORPHAN_CODES[finding.reasonCode], reason: unreadableSessionReason(ORPHAN_CODES[finding.reasonCode], finding.reason), disposition: finding.disposition });
    } catch (error) {
      if (!(error instanceof SessionHistoryRefused)) throw error;
      // The generic store permits a distinct logical identity and executable name for existing unowned records.
      if (genericWriter && error.code === "IDENTITY_MISMATCH" && !rows.some(hasSessionWriter)) {
        startRefusal ??= error;
        continue;
      }
      if (scope !== "list") throw error;
      unreadable.push({ sessionId: id, code: error.code, reason: unreadableSessionReason(error.code) });
    }
  }
  const keys = legacyLedgerRowKeys(workspace);
  const missing = new Set(unreadable.filter(entry => entry.code === "MISSING" && !byId.has(entry.sessionId)).map(entry => entry.sessionId));
  const isolatedLegacyEmpty = new Set(findings.filter(finding => finding.reasonCode === "legacy-empty-seal"
    && (scope === "list" || isolatesFinding(finding, scope, backend, target))).map(finding => finding.sessionId));
  const cutover = sessionSealVerification(workspace, backend, all);
  const sealPolicy = { rejectLegacyEmpty: backend === "jsonl", isolatedLegacyEmpty, cutover };
  const errors: string[] = [];
  if (scope === "list") {
    for (const issue of unverifiedSeals(all, records, keys, sealPolicy)) {
      const previous = unreadable.findIndex(entry => entry.sessionId === issue.sessionId);
      if (previous >= 0) unreadable[previous] = issue; else unreadable.push(issue);
    }
  } else verifySessionRecords(all, records, keys, errors, missing, sealPolicy);
  const cutoverErrors: string[] = [];
  cutover.finish(cutoverErrors, records);
  if (cutoverErrors.length) historyRefuse("TAMPERED", cutoverErrors[0]!);
  if (errors.length) historyRefuse("TAMPERED", "Persisted lifecycle seals failed verification; no rows were returned.");
  return { unreadable, checked, startRefusal };
}

/** Every JSONL writer authenticates the same snapshot under its mutex before opening append descriptors. */
export function verifyJsonlWriterHistory(workspace: string, all: readonly EvidenceEvent[], records: readonly SessionRecord[],
  target: string | undefined, genericWriter: boolean): { findings: readonly SessionOrphanFinding[]; startRefusal?: Error } {
  if (all.length === 0 && records.length === 0) {
    const errors: string[] = [];
    sessionSealVerification(workspace, "jsonl").finish(errors);
    if (errors.length) historyRefuse("TAMPERED", "The empty history does not match this machine's seal checkpoint.");
    return { findings: [] };
  }
  if (!hasCompleteJsonlRecords(workspace)) historyRefuse("UNREADABLE", "The JSONL history has an incomplete record. Restore the original evidence.");
  if (all.length) assertRows(all);
  const result = verifyStoredSessionEventMetadata(workspace, all, { trust: workspaceSelfTrust(workspace) });
  // The writer's refusal names the first finding, as the SQLite start does (startRefusal.ts).
  if (!result.ok) historyRefuse("TAMPERED", result.errors[0] ?? "Persisted evidence failed native signature or chain verification.");
  const view = { workspace, backend: "jsonl" as const };
  const { findings } = resolveSessionOrphanDispositions({ ...view, events: all, sessionRecords: records, scope: "continuation",
    ...(target === undefined ? {} : { targetSessionId: target }) });
  const { startRefusal } = lifecycleView(view, all, records, "continuation", target, findings, genericWriter);
  if (!genericWriter) return { findings };
  const owned = new Set(all.filter(hasSessionWriter).map(row => row.session_id));
  // An unowned, otherwise authenticated record can be reopened to complete its low-level lifecycle.
  const isolated = findings.filter(finding => finding.reasonCode !== "missing-seal" || owned.has(finding.sessionId));
  return { findings: isolated, ...(startRefusal ? { startRefusal } : {}) };
}

function assertHistoryDigest(digest: string | undefined): void {
  if (digest !== undefined && (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))) {
    historyRefuse("INVALID_INPUT", "Expected fingerprints and heads must be complete lowercase SHA-256 values obtained independently.");
  }
}

export function sessionHistoryMonitorPin(explicit: string | undefined, trust?: TrustContext): string | undefined {
  // An empty environment pin is unset. An empty explicit pin is invalid.
  const pin = explicit ?? (trust === undefined ? monitorPinFromEnv() : undefined);
  assertHistoryDigest(pin);
  return pin;
}

function verificationPin(options: SessionEventHistoryOptions, trust?: TrustContext) {
  if (!options || typeof options !== "object") historyRefuse("INVALID_INPUT", "Provide workspace and an optional exact session identity.");
  if (options.sessionId !== undefined) exactHistoryId(options.sessionId, "sessionId");
  if (options.agentId !== undefined) {
    exactHistoryId(options.agentId, "agentId");
    if (options.sessionId === undefined) historyRefuse("INVALID_INPUT", "agentId identity matching requires an exact sessionId.");
  }
  for (const flag of [options.requireSealed, options.verifyPayloads]) {
    if (flag !== undefined && typeof flag !== "boolean") historyRefuse("INVALID_INPUT", "Verification switches must be booleans.");
  }
  const expectedMonitorFingerprint = sessionHistoryMonitorPin(options.expectedMonitorFingerprint, trust);
  assertHistoryDigest(options.expectedHeadEventHash);
  return trust === undefined
    ? expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint }
    : { expectedMonitorFingerprint: expectedMonitorFingerprint ?? null, trust };
}

function loadHistory(options: SessionEventHistoryOptions, { scope = "strict", trust, target, readLimits, failed }: HistoryLoadOptions = {}) {
  const pin = { ...verificationPin(options, trust), localReadOnly: trust !== undefined || readLimits !== undefined };
  const reader = openHistoryReader(options.workspace, trust === undefined && readLimits === undefined ? undefined : options.workspace);
  try {
    if (reader.backend === "jsonl" && scope !== "strict" && !hasCompleteJsonlRecords(reader.workspace)) {
      historyRefuse("UNREADABLE", "The JSONL history has an incomplete record. Restore the original evidence.");
    }
    const { rows: all, records } = readHistoryRows(reader, readLimits);
    const settle = () => { if (readLimits === undefined) reader.assertOnlyAdded(all); else reader.assertUnchanged(); };
    settle();
    const opened = all.map(row => evidenceWithOpenedMetadata(reader.workspace, row, pin.localReadOnly));
    if (all.length || (scope !== "list" && options.sessionId === undefined)) assertRows(opened);
    if (scope === "strict" && (options.sessionId === undefined || readLimits !== undefined || trust !== undefined)) {
      return strictRowHistory(options, reader, all, opened, records, pin, settle);
    }
    const result = (options.verifyPayloads ? verifyStoredSessionEvents : verifyStoredSessionEventMetadata)(reader.workspace, all, pin);
    if (!result.ok || result.trustRoot.monitorFingerprint === null) {
      failed?.(result.errors, { events: opened, sessions: records });
      historyRefuse("TAMPERED", "Persisted evidence failed native signature, chain or requested payload verification; no rows were returned.");
    }
    // Bounded scoped rereads are for a signed quarantine. Ordinary scoped exports may isolate an orphan without one.
    const dispositionScope = readLimits !== undefined && scope === "export" ? "workspace" : scope;
    const resolved = resolveSessionOrphanDispositions({ workspace: reader.workspace, backend: reader.backend, events: opened,
      sessionRecords: records, scope: dispositionScope, ...(target === undefined ? {} : { targetSessionId: target }) });
    // An exact history read projects sessions backed by rows.
    const findings = scope === "strict" ? resolved.findings.filter(finding => finding.reasonCode !== "empty-start") : resolved.findings;
    const { checked, unreadable } = lifecycleView(reader, opened, records, scope, target ?? options.sessionId, findings);
    requireRequestedEvents(options.sessionId, all);
    const hidden = new Set(unreadable.map(entry => entry.sessionId));
    // Continuation controls still inspect signed parent and child rows, even for unreadable sessions.
    const readable = scope === "list" ? all.filter(row => !hidden.has(row.session_id)) : all;
    const events = options.sessionId === undefined ? readable : readable.filter(row => row.session_id === options.sessionId);
    const kept = checked.filter(record => !hidden.has(record.session_id));
    const sessions = options.sessionId === undefined ? kept : kept.filter(record => record.session_id === options.sessionId);
    const history = historyResult(options, reader, all, events, sessions, result.trustRoot);
    settle();
    return { history, unreadable: Object.freeze(unreadable), findings, warnings: resolved.warnings,
      checkedStoreSessionCount: records.length, rollbackChecked: resolved.rollbackChecked, verifiedStore: { events: readable, sessions: kept } };
  } catch (error) {
    // Marks outside the store are read after its rows. A check that failed while others wrote may have compared two
    // versions, so only a store that stood still is called damaged.
    if (!(error instanceof SessionHistoryRefused) || error.code === "TAMPERED") reader.assertUnchanged();
    if (error instanceof MalformedStoredMetadata) return historyRefuse("TAMPERED", error.message);
    if (error instanceof SessionHistoryRefused) throw error;
    return historyRefuse("UNREADABLE", "Persisted history could not be decoded or verified; no partial rows or fallback history were returned.");
  } finally { reader.store.close(); }
}

/** Replay stays in its read-only source snapshot. Bounded DSAR reads supply their capped lifecycle records. */
function strictRowHistory(options: SessionEventHistoryOptions, reader: ReturnType<typeof openHistoryReader>,
  all: readonly EvidenceEvent[], opened: readonly EvidenceEvent[], records: readonly SessionRecord[],
  pin: ReturnType<typeof verificationPin> & { localReadOnly: boolean }, settle: () => void) {
  const eventSessionIds = new Set(all.map(row => row.session_id));
  for (const record of records) {
    if (!eventSessionIds.has(record.session_id)) assertHistoryRecord(record, record.session_id);
  }
  const result = (options.verifyPayloads ? verifyStoredSessionEvents : verifyStoredSessionEventMetadata)(reader.workspace, all, pin);
  if (!result.ok || result.trustRoot.monitorFingerprint === null) {
    historyRefuse("TAMPERED", "Persisted evidence failed native signature, chain, seal or requested payload verification; no rows were returned.");
  }
  const scope = options.sessionId === undefined ? "workspace" : "strict";
  const resolved = scope === "workspace" || reader.backend === "jsonl"
    ? resolveSessionOrphanDispositions({ workspace: reader.workspace, backend: reader.backend, events: opened, sessionRecords: records, scope })
    : undefined;
  const candidates = resolved?.findings ?? [];
  const findings = scope === "workspace" ? candidates : candidates.filter(finding => finding.reasonCode === "legacy-empty-seal");
  // An unacknowledged record-only start never blocked these reads; it stays in `findings` for callers that must refuse it.
  const { checked, unreadable } = lifecycleView(reader, opened, records, scope, options.sessionId,
    findings.filter(finding => finding.reasonCode !== "empty-start" || finding.disposition === "quarantined"));
  requireRequestedEvents(options.sessionId, all);
  const quarantinedSessions = scope === "workspace" ? unreadable.map(entry => entry.sessionId).sort() : [];
  const hidden = new Set(quarantinedSessions);
  const readable = hidden.size === 0 ? all : all.filter(row => !hidden.has(row.session_id));
  const rowRecords = checked.filter(record => eventSessionIds.has(record.session_id) && !hidden.has(record.session_id));
  const events = options.sessionId === undefined ? readable : readable.filter(row => row.session_id === options.sessionId);
  const sessions = options.sessionId === undefined ? rowRecords : rowRecords.filter(record => record.session_id === options.sessionId);
  const history = historyResult(options, reader, all, events, sessions, result.trustRoot, quarantinedSessions);
  settle();
  return { history, unreadable, findings, warnings: resolved?.warnings ?? [], rollbackChecked: resolved?.rollbackChecked ?? false,
    checkedStoreSessionCount: records.length, verifiedStore: { events: readable, sessions: rowRecords } };
}

function requireRequestedEvents(sessionId: string | undefined, events: readonly EvidenceEvent[]): void {
  if (sessionId !== undefined && !events.some(row => row.session_id === sessionId)) {
    historyRefuse("MISSING", "Requested session has no persisted events in the selected backend.");
  }
}

function historyResult(options: SessionEventHistoryOptions, reader: ReturnType<typeof openHistoryReader>, all: readonly EvidenceEvent[],
  events: readonly EvidenceEvent[], sessions: readonly SessionRecord[], trustRoot: StoredSessionTrustRoot, quarantinedSessions: string[] = []): SessionEventHistory {
  if (options.agentId !== undefined) {
    const opened = events.find(row => row.event_type === "session/open");
    if (!opened || (JSON.parse(opened.meta_json) as Record<string, unknown>).agentId !== options.agentId) {
      historyRefuse("IDENTITY_MISMATCH", "Requested agent differs from the signed session/open identity.");
    }
  }
  const sealed = sessions.every(record => record.ended_ts !== null);
  if (options.requireSealed && !sealed) historyRefuse("UNSEALED", "Requested history includes an unsealed session; release and seal its writer before requiring a closed history.");
  const headEventHash = ((quarantinedSessions.length ? all : events).at(-1) ?? all.at(-1))?.event_hash ?? "GENESIS";
  if (options.expectedHeadEventHash !== undefined && options.expectedHeadEventHash !== headEventHash) {
    historyRefuse("TAMPERED", "Persisted history head differs from the independently saved head; rollback or a different snapshot is possible.");
  }
  const history: SessionEventHistory = Object.freeze({ format: "amc-session-event-history-v1", workspace: reader.workspace, backend: reader.backend,
    scope: options.sessionId === undefined ? "workspace" : "session", sessionId: options.sessionId ?? null,
    events: Object.freeze(events.map(row => Object.freeze({ ...row }))),
    sessions: Object.freeze(sessions.map(record => Object.freeze({ ...record }))), headEventHash,
    storeHeadEventHash: all.at(-1)?.event_hash ?? "GENESIS", historySha256: sha256Hex(canonicalize({ events, records: sessions })), sealed,
    verification: Object.freeze({ metadata: "hashes-signatures-global-and-session-chains", checkedStoreEventCount: all.length,
      payloads: options.verifyPayloads ? "verified" : "not-read", retainedOutput: "not-read", trustRoot: Object.freeze(trustRoot),
      completeness: "all-available-events-in-requested-scope", rollbackProtection: options.expectedHeadEventHash === undefined ? "no-external-head" : "expected-head-matched",
      ...(quarantinedSessions.length ? { quarantinedSessions: Object.freeze(quarantinedSessions) } : {}) }) });
  return history;
}

/** Per session, the checks verifySessionRecords makes for the whole store: a seal must sign that session's last event. */
function unverifiedSeals(all: readonly EvidenceEvent[], records: readonly SessionRecord[], keys: string[],
  policy: Parameters<typeof verifySessionRecords>[5]): UnreadableSession[] {
  const rowsBy = new Map<string, EvidenceEvent[]>();
  for (const row of all) {
    const rows = rowsBy.get(row.session_id);
    if (rows === undefined) rowsBy.set(row.session_id, [row]); else rows.push(row);
  }
  return records.flatMap(record => {
    const errors: string[] = [];
    verifySessionRecords(rowsBy.get(record.session_id) ?? [], [record], keys, errors, undefined, policy);
    return errors.length === 0 ? [] : [{ sessionId: record.session_id, code: "TAMPERED" as const, reason: unreadableSessionReason("TAMPERED") }];
  });
}
