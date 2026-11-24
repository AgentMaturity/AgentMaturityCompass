import type { EvidenceEvent, SessionRecord } from "../types.js";
import Database from "better-sqlite3";
import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { jsonlEventsPath, jsonlSessionsPath, readEventRows, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { visitContainedJsonl } from "../persistence/jsonl/containedJsonl.js";
import { verifyStoredSessionEventMetadata, verifyStoredSessionEvents, type StoredSessionTrustRoot } from "../persistence/sessionStoreVerification.js";
import { admitSessionEnvelope, extractEnvelope } from "./sessionTypes.js";
import { exactHistoryId, historyRefuse, openHistoryReader, SessionHistoryRefused, type SessionHistoryRefusal } from "./sessionHistoryReader.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { boundProviderKey, keysetPaths } from "../keys/keyset.js";
import { verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import type { TrustContext } from "../trust/trustContext.js";

export { SessionHistoryRefused, type SessionHistoryRefusal } from "./sessionHistoryReader.js";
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
  const admission = admitSessionEnvelope(row.meta_json, row.event_type);
  if (!admission.ok) historyRefuse(admission.code, admission.message);
  return admission.envelope;
}

interface OpeningFact {
  readonly runtime: string;
  readonly openingAgent: string | null;
  readonly runtimeMatches: boolean;
  readonly opened: boolean;
  closed: boolean;
}

function openingFact(row: EvidenceEvent): OpeningFact {
  const opened = row.event_type === "session/open";
  const open = opened ? JSON.parse(row.meta_json) as Record<string, unknown> : {};
  return { opened, runtime: row.runtime, runtimeMatches: open.runtime === undefined || open.runtime === row.runtime,
    openingAgent: typeof open.agentId === "string" ? open.agentId : null, closed: row.event_type === "session/close" };
}

function openingOf(id: string, events: readonly EvidenceEvent[]): OpeningFact | undefined {
  const native = events.filter(row => row.session_id === id && extractEnvelope(row.meta_json) !== null);
  if (native.length === 0) return undefined;
  return { ...openingFact(native[0]!), closed: native.some(row => row.event_type === "session/close") };
}

function assertRecord(record: SessionRecord | null, id: string, events: readonly EvidenceEvent[]): asserts record is SessionRecord {
  assertHistoryRecord(record, id, openingOf(id, events));
}

function assertHistoryRecord(record: SessionRecord | null, id: string, opening?: OpeningFact): asserts record is SessionRecord {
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
    if (!opening.opened) historyRefuse("TAMPERED", "Native history has no initial signed session/open.");
    if (opening.runtime !== record.runtime || !opening.runtimeMatches || opening.openingAgent !== record.binary_path) {
      historyRefuse("IDENTITY_MISMATCH", "Persisted lifecycle identity differs from signed session/open.");
    }
    if (opening.closed && record.ended_ts === null) {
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
  return loadHistory(options, false).history;
}

interface SqliteReadLimit { readonly rows: number; readonly fileBytes: number }
interface HistoryReadLimits {
  readonly sqlite: SqliteReadLimit;
  readonly jsonl: { readonly fileBytes: number; readonly rows: number; readonly sessions: number };
}

export class SessionHistoryLimit extends SessionHistoryRefused {
  constructor() { super("UNREADABLE", "The history exceeds the search limit."); }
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

/** Limit the rows read from SQLite and the bytes read from JSONL before verifying search evidence. */
export function loadBoundedSessionEventHistory(options: SessionEventHistoryOptions, readLimits: HistoryReadLimits): SessionEventHistory {
  return loadHistory(options, false, { readLimits }).history;
}

function readLimitedSqliteRows(workspace: string, limits: SqliteReadLimit): readonly EvidenceEvent[] {
  const path = join(workspace, ".amc", "evidence.sqlite");
  const files = ["", "-wal", "-journal"].map(suffix => path + suffix);
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      db.prepare("SELECT 1 FROM evidence_events LIMIT 1").get(); // Start the read snapshot before checking its files.
      for (const file of files) {
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (stat && (!stat.isFile() || stat.nlink !== 1)) historyRefuse("UNSAFE_PATH", "The history path is unsafe.");
        if (stat && stat.size > limits.fileBytes) throw new SessionHistoryLimit();
      }
      const rows = db.prepare("SELECT * FROM evidence_events ORDER BY rowid LIMIT ?").all(limits.rows + 1) as EvidenceEvent[];
      if (rows.length > limits.rows) throw new SessionHistoryLimit();
      return rows;
    })();
  } finally { db.close(); }
}

function readHistoryRows(reader: ReturnType<typeof openHistoryReader>, limits?: HistoryReadLimits): {
  rows: readonly EvidenceEvent[]; records?: ReadonlyMap<string, SessionRecord>;
} {
  if (limits === undefined) return { rows: reader.store.readAllEvents() };
  // The current delegation verifier reopens the complete JSONL stream without a byte limit.
  if (boundProviderKey(reader.workspace, "ledger-row") !== null) {
    historyRefuse("UNSUPPORTED_FORMAT", "Bounded search cannot verify a provider-backed history.");
  }
  if (reader.backend === "sqlite") return { rows: readLimitedSqliteRows(reader.workspace, limits.sqlite) };
  const rows = readEventRows(reader.workspace, limits.jsonl.fileBytes);
  const records = readSessionRecords(reader.workspace, limits.jsonl.fileBytes);
  if (rows.length > limits.jsonl.rows || records.size > limits.jsonl.sessions) throw new SessionHistoryLimit();
  return { rows, records };
}

/** Internal reader for replay after the command has resolved the source's authority. */
export function loadSessionEventHistoryWithTrust(options: SessionEventHistoryOptions, trust: TrustContext):
  { history: SessionEventHistory; verifiedStore: Pick<SessionEventHistory, "events" | "sessions"> } {
  const { history, verifiedStore } = loadHistory(options, false, { trust });
  return { history, verifiedStore };
}

/** A session a listing names but cannot read: its lifecycle record is missing, malformed or disagrees with its rows. */
export interface UnreadableSession {
  readonly sessionId: string;
  readonly code: SessionHistoryRefusal;
  /** The same words everywhere the session is named (list, detail, export): never "verified". */
  readonly reason: string;
}

const UNREADABLE_WHY: Partial<Record<SessionHistoryRefusal, string>> = {
  MISSING: "its start record is missing",
  IDENTITY_MISMATCH: "its start record names a different agent or runtime than its signed opening",
  UNSEALED: "it was closed, but its closing seal is missing"
};

/** Plain words for an unreadable session; `amc verify` on the workspace shows the full detail. */
function unreadableSessionReason(code: SessionHistoryRefusal): string {
  const why = UNREADABLE_WHY[code] ?? "its start record or closing seal is malformed or does not match its events";
  return `This session's record is incomplete and cannot be read: ${why}. It is not verified. Run amc verify in this workspace for the detail.`;
}

/**
 * For listings only (the auditor's session list, \`amc sessions list\`): the whole store is authenticated as
 * loadSessionEventHistory does (chain, signatures, envelopes over every row; a failure there still refuses), but a
 * session whose own lifecycle record is missing, malformed, disagrees with its signed opening or whose seal does not
 * verify is returned in \`unreadable\` with its rows left out of \`history\`, instead of refusing every other session.
 * A caller must show each unreadable session, never drop it and never present it as verified.
 */
export function loadListableSessionHistory(workspace: string): { readonly history: SessionEventHistory; readonly unreadable: readonly UnreadableSession[] } {
  const { history, unreadable } = loadHistory({ workspace }, true);
  return { history, unreadable };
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

function loadHistory(options: SessionEventHistoryOptions, listing: boolean, { trust, readLimits }: {
  trust?: TrustContext; readLimits?: HistoryReadLimits;
} = {}): {
  readonly history: SessionEventHistory; readonly unreadable: readonly UnreadableSession[];
  readonly verifiedStore: Pick<SessionEventHistory, "events" | "sessions">;
} {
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
  const reader = openHistoryReader(options.workspace, trust === undefined && readLimits === undefined ? undefined : options.workspace);
  try {
    const { rows: all, records: boundedRecords } = readHistoryRows(reader, readLimits);
    assertRows(all);
    const ids = [...new Set(all.map(row => row.session_id))];
    if (options.sessionId !== undefined && !ids.includes(options.sessionId)) historyRefuse("MISSING", "Requested session has no persisted events in the selected backend.");
    const unreadable: UnreadableSession[] = [];
    const records: SessionRecord[] = [];
    for (const id of ids) {
      const record = boundedRecords === undefined ? reader.store.readSessionRecord(id) : boundedRecords.get(id) ?? null;
      try { assertRecord(record, id, all); records.push(record); }
      catch (error) {
        if (!listing || !(error instanceof SessionHistoryRefused)) throw error;
        unreadable.push({ sessionId: id, code: error.code, reason: unreadableSessionReason(error.code) });
      }
    }
    const pin = trust === undefined
      ? expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint }
      : { expectedMonitorFingerprint: expectedMonitorFingerprint ?? null, trust };
    // A listing checks each session's record against its own rows below, so one bad record names one session.
    const verifyOptions = listing ? pin : { sessionRecords: records, ...pin };
    const result = (options.verifyPayloads ? verifyStoredSessionEvents : verifyStoredSessionEventMetadata)(reader.workspace, all, verifyOptions);
    if (!result.ok || result.trustRoot.monitorFingerprint === null) historyRefuse("TAMPERED", "Persisted evidence failed native signature, chain, seal or requested payload verification; no rows were returned.");
    if (listing) unreadable.push(...unverifiedSeals(reader.workspace, all, records));
    const hidden = new Set(unreadable.map(entry => entry.sessionId));
    const readable = hidden.size === 0 ? all : all.filter(row => !hidden.has(row.session_id));
    const events = options.sessionId === undefined ? readable : readable.filter(row => row.session_id === options.sessionId);
    const kept = hidden.size === 0 ? records : records.filter(record => !hidden.has(record.session_id));
    const sessions = options.sessionId === undefined ? kept : kept.filter(record => record.session_id === options.sessionId);
    if (options.agentId !== undefined) {
      const opened = events.find(row => row.event_type === "session/open");
      if (!opened || (JSON.parse(opened.meta_json) as Record<string, unknown>).agentId !== options.agentId) {
        historyRefuse("IDENTITY_MISMATCH", "Requested agent differs from the signed session/open identity.");
      }
    }
    const sealed = sessions.every(record => record.ended_ts !== null);
    if (options.requireSealed && !sealed) historyRefuse("UNSEALED", "Requested history includes an unsealed session; release and seal its writer before requiring a closed history.");
    const headEventHash = (events.at(-1) ?? all.at(-1)!).event_hash;
    if (options.expectedHeadEventHash !== undefined && options.expectedHeadEventHash !== headEventHash) {
      historyRefuse("TAMPERED", "Persisted history head differs from the independently saved head; rollback or a different snapshot is possible.");
    }
    reader.assertUnchanged();
    const history: SessionEventHistory = Object.freeze({ format: "amc-session-event-history-v1", workspace: reader.workspace, backend: reader.backend,
      scope: options.sessionId === undefined ? "workspace" : "session", sessionId: options.sessionId ?? null,
      events: Object.freeze(events.map(row => Object.freeze({ ...row }))),
      sessions: Object.freeze(sessions.map(record => Object.freeze({ ...record }))), headEventHash,
      storeHeadEventHash: all[all.length - 1]!.event_hash, historySha256: sha256Hex(canonicalize({ events, records: sessions })), sealed,
      verification: Object.freeze({ metadata: "hashes-signatures-global-and-session-chains", checkedStoreEventCount: all.length,
        payloads: options.verifyPayloads ? "verified" : "not-read", retainedOutput: "not-read", trustRoot: Object.freeze(result.trustRoot),
        completeness: "all-available-events-in-requested-scope", rollbackProtection: options.expectedHeadEventHash === undefined ? "no-external-head" : "expected-head-matched" }) });
    return { history, unreadable: Object.freeze(unreadable), verifiedStore: { events: readable, sessions: kept } };
  } catch (error) {
    if (error instanceof SessionHistoryRefused) throw error;
    return historyRefuse("UNREADABLE", "Persisted history could not be decoded or verified; no partial rows or fallback history were returned.");
  } finally { reader.store.close(); }
}

/** Per session, the checks verifySessionRecords makes for the whole store: a seal must sign that session's last event. */
function unverifiedSeals(workspace: string, all: readonly EvidenceEvent[], records: readonly SessionRecord[]): UnreadableSession[] {
  const rowsBy = new Map<string, EvidenceEvent[]>();
  for (const row of all) {
    const rows = rowsBy.get(row.session_id);
    if (rows === undefined) rowsBy.set(row.session_id, [row]); else rows.push(row);
  }
  const keys = legacyLedgerRowKeys(workspace);
  return records.flatMap(record => {
    const errors: string[] = [];
    verifySessionRecords(rowsBy.get(record.session_id) ?? [], [record], keys, errors);
    return errors.length === 0 ? [] : [{ sessionId: record.session_id, code: "TAMPERED" as const, reason: unreadableSessionReason("TAMPERED") }];
  });
}
