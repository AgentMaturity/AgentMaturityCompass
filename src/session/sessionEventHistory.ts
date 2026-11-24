import type { EvidenceEvent, SessionRecord } from "../types.js";
import Database from "better-sqlite3";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { verifyStoredSessionEventMetadata, verifyStoredSessionEvents, type StoredSessionTrustRoot } from "../persistence/sessionStoreVerification.js";
import { admitSessionEnvelope, extractEnvelope } from "./sessionTypes.js";
import { exactHistoryId, historyRefuse, openHistoryReader, SessionHistoryLimit, SessionHistoryRefused, type SessionHistoryRefusal } from "./sessionHistoryReader.js";
import { normalizeSha256, sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { boundProviderKey } from "../keys/keyset.js";
import { verifySessionRecords } from "../persistence/sessionRecordVerification.js";
import type { TrustContext } from "../trust/trustContext.js";
import { hasCompleteJsonlRecords } from "./jsonlAppendBoundary.js";
import { openUpdateSqliteLedger } from "../lifecycle/updateEvidenceReader.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { resolveSessionOrphanDispositions, type SessionOrphanFinding } from "./sessionOrphanDisposition.js";

export { SessionHistoryLimit, SessionHistoryRefused, type SessionHistoryRefusal } from "./sessionHistoryReader.js";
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
  for (const row of events) {
    for (const key of ["id", "session_id", "runtime", "event_type", "meta_json", "writer_sig", "prev_event_hash"] as const) {
      if (typeof row[key] !== "string" || !row[key]) historyRefuse("TAMPERED", "A persisted event has missing required fields.");
    }
    if (!Number.isSafeInteger(row.ts) || row.ts < 0
      || !/^[a-f0-9]{64}$/.test(row.event_hash) || !/^[a-f0-9]{64}$/.test(row.payload_sha256)) {
      historyRefuse("TAMPERED", "A persisted event has invalid timestamp or digest fields.");
    }
    const admission = admitSessionEnvelope(row.meta_json, row.event_type);
    if (!admission.ok) historyRefuse(admission.code, admission.message);
  }
}
function assertRecord(record: SessionRecord | null, id: string, events: readonly EvidenceEvent[],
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
  const native = events.filter(row => row.session_id === id && extractEnvelope(row.meta_json) !== null);
  if (native.length) {
    if (native[0]!.event_type !== "session/open") {
      if (omission === "missing-open") return;
      historyRefuse("TAMPERED", "Native history has no initial signed session/open.");
    }
    const open = JSON.parse(native[0]!.meta_json) as Record<string, unknown>;
    if (native[0]!.runtime !== record.runtime || (open.runtime !== undefined && open.runtime !== record.runtime)
      || open.agentId !== record.binary_path
      || (typeof open.compositionDigest === "string" && normalizeSha256(open.compositionDigest) !== record.binary_sha256)) {
      historyRefuse("IDENTITY_MISMATCH", "Persisted lifecycle identity differs from signed session/open.");
    }
    if (omission !== "missing-seal" && native.some(row => row.event_type === "session/close") && record.ended_ts === null) {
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

interface SqliteReadLimit { readonly rows: number; readonly fileBytes: number }
interface HistoryReadLimits {
  readonly sqlite: SqliteReadLimit;
  readonly jsonl: { readonly fileBytes: number; readonly rows: number; readonly sessions: number };
}

/** Limit the rows read from SQLite and the bytes read from JSONL before verifying search evidence. */
export function loadBoundedSessionEventHistory(options: SessionEventHistoryOptions, readLimits: HistoryReadLimits): SessionEventHistory {
  return loadHistory(options, { readLimits }).history;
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
  if (limits === undefined) return { rows: reader.backend === "jsonl"
    ? withContainedJsonlReads(() => reader.store.readAllEvents()) : reader.store.readAllEvents() };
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
export function loadListableSessionHistory(workspace: string) {
  const { history, unreadable } = loadHistory({ workspace }, { scope: "list" });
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

type HistoryScope = "strict" | "list" | "export" | "continuation";
type HistoryLoadOptions = { readonly trust?: TrustContext } & (
  | { readonly scope?: "strict"; readonly readLimits?: HistoryReadLimits; readonly target?: never }
  | { readonly scope: Exclude<HistoryScope, "strict">; readonly target?: string; readonly readLimits?: never }
);
const ORPHAN_CODES = { "empty-start": "MISSING", "missing-lifecycle": "MISSING", "missing-open": "TAMPERED", "missing-seal": "UNSEALED" } as const;

function readRecords(reader: ReturnType<typeof openHistoryReader>): SessionRecord[] {
  if (reader.backend === "jsonl") return [...withContainedJsonlReads(() => readSessionRecords(reader.workspace)).values()];
  const ledger = openUpdateSqliteLedger(reader.workspace);
  if (!ledger) historyRefuse("MISSING", "The session lifecycle store is missing.");
  try { return ledger.getAllSessions(); } finally { ledger.close(); }
}

function lifecycleView(workspace: string, all: readonly EvidenceEvent[], records: readonly SessionRecord[],
  scope: HistoryScope, target: string | undefined, findings: readonly SessionOrphanFinding[]) {
  const grouped = new Map<string, EvidenceEvent[]>();
  const byId = new Map(records.map(record => [record.session_id, record]));
  const byFinding = new Map(findings.map(finding => [finding.sessionId, finding]));
  for (const row of all) {
    const rows = grouped.get(row.session_id);
    if (rows) rows.push(row); else grouped.set(row.session_id, [row]);
  }
  const unreadable: UnreadableSession[] = [], checked: SessionRecord[] = [];
  for (const id of new Set([...grouped.keys(), ...byFinding.keys()])) {
    const finding = byFinding.get(id);
    const record = byId.get(id) ?? null;
    const canIsolate = scope !== "strict" && id !== target && (finding?.disposition === "isolated" || finding?.disposition === "quarantined");
    try {
      if (finding && !canIsolate && scope !== "list") historyRefuse(ORPHAN_CODES[finding.reasonCode], finding.reason + ".");
      if (record || !finding) assertRecord(record, id, grouped.get(id) ?? [], scope === "list" || canIsolate ? finding?.reasonCode : undefined);
      if (record) checked.push(record);
      if (finding) unreadable.push({ sessionId: id, code: ORPHAN_CODES[finding.reasonCode], reason: unreadableSessionReason(ORPHAN_CODES[finding.reasonCode], finding.reason), disposition: finding.disposition });
    } catch (error) {
      if (scope !== "list" || !(error instanceof SessionHistoryRefused)) throw error;
      unreadable.push({ sessionId: id, code: error.code, reason: unreadableSessionReason(error.code) });
    }
  }
  const keys = legacyLedgerRowKeys(workspace);
  const missing = new Set(unreadable.filter(entry => entry.code === "MISSING" && !byId.has(entry.sessionId)).map(entry => entry.sessionId));
  if (scope === "list") {
    for (const issue of unverifiedSeals(workspace, all, checked)) {
      const previous = unreadable.findIndex(entry => entry.sessionId === issue.sessionId);
      if (previous >= 0) unreadable[previous] = issue; else unreadable.push(issue);
    }
  } else {
    const errors: string[] = [];
    verifySessionRecords(all, records, keys, errors, missing);
    if (errors.length) historyRefuse("TAMPERED", "Persisted lifecycle seals failed verification; no rows were returned.");
  }
  return { unreadable, checked };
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
  // An empty AMC_EXPECTED_MONITOR_FINGERPRINT (a chart or .env with no pin yet) is no pin; an empty explicit option is refused.
  const expectedMonitorFingerprint = options.expectedMonitorFingerprint ?? (trust === undefined ? monitorPinFromEnv() : undefined);
  for (const digest of [expectedMonitorFingerprint, options.expectedHeadEventHash]) {
    if (digest !== undefined && (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))) {
      historyRefuse("INVALID_INPUT", "Expected fingerprints and heads must be complete lowercase SHA-256 values obtained independently.");
    }
  }
  return trust === undefined
    ? expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint }
    : { expectedMonitorFingerprint: expectedMonitorFingerprint ?? null, trust };
}

function loadHistory(options: SessionEventHistoryOptions, { scope = "strict", trust, target, readLimits }: HistoryLoadOptions = {}) {
  const pin = verificationPin(options, trust);
  const reader = openHistoryReader(options.workspace, trust === undefined && readLimits === undefined ? undefined : options.workspace);
  try {
    if (reader.backend === "jsonl" && scope !== "strict" && !hasCompleteJsonlRecords(reader.workspace)) {
      historyRefuse("UNREADABLE", "The JSONL history has an incomplete record. Restore the original evidence.");
    }
    const { rows: all, records: boundedRecords } = readHistoryRows(reader, readLimits);
    if (all.length || scope !== "list") assertRows(all);
    if (options.sessionId !== undefined && !all.some(row => row.session_id === options.sessionId)) {
      historyRefuse("MISSING", "Requested session has no persisted events in the selected backend.");
    }
    if (scope === "strict" && (readLimits !== undefined || trust !== undefined)) {
      return strictRowHistory(options, reader, all, boundedRecords, pin);
    }
    const records = readRecords(reader);
    const result = (options.verifyPayloads ? verifyStoredSessionEvents : verifyStoredSessionEventMetadata)(reader.workspace, all, pin);
    if (!result.ok || result.trustRoot.monitorFingerprint === null) {
      historyRefuse("TAMPERED", "Persisted evidence failed native signature, chain or requested payload verification; no rows were returned.");
    }
    const resolved = resolveSessionOrphanDispositions({ workspace: reader.workspace, backend: reader.backend, events: all,
      sessionRecords: records, scope, ...(target === undefined ? {} : { targetSessionId: target }) });
    // Strict history has always projected sessions backed by rows. A workspace verdict checks expired record-only starts separately.
    const findings = scope === "strict" ? resolved.findings.filter(finding => finding.reasonCode !== "empty-start") : resolved.findings;
    const { checked, unreadable } = lifecycleView(reader.workspace, all, records, scope, target, findings);
    const hidden = new Set(unreadable.map(entry => entry.sessionId));
    // Continuation controls still inspect signed parent and child rows, even for unreadable sessions.
    const readable = scope === "list" ? all.filter(row => !hidden.has(row.session_id)) : all;
    const events = options.sessionId === undefined ? readable : readable.filter(row => row.session_id === options.sessionId);
    const kept = checked.filter(record => !hidden.has(record.session_id));
    const sessions = options.sessionId === undefined ? kept : kept.filter(record => record.session_id === options.sessionId);
    const history = historyResult(options, reader, all, events, sessions, result.trustRoot);
    reader.assertUnchanged();
    return { history, unreadable: Object.freeze(unreadable), findings, warnings: resolved.warnings,
      rollbackChecked: resolved.rollbackChecked, verifiedStore: { events: readable, sessions: kept } };
  } catch (error) {
    if (error instanceof SessionHistoryRefused) throw error;
    return historyRefuse("UNREADABLE", "Persisted history could not be decoded or verified; no partial rows or fallback history were returned.");
  } finally { reader.store.close(); }
}

/** Search keeps its row bounds and replay gets its lifecycle records through the same reader as its snapshot rows. */
function strictRowHistory(options: SessionEventHistoryOptions, reader: ReturnType<typeof openHistoryReader>,
  all: readonly EvidenceEvent[], boundedRecords: ReadonlyMap<string, SessionRecord> | undefined, pin: ReturnType<typeof verificationPin>) {
  const records = [...new Set(all.map(row => row.session_id))].map(id => {
    const record = boundedRecords === undefined ? reader.store.readSessionRecord(id) : boundedRecords.get(id) ?? null;
    assertRecord(record, id, all);
    return record;
  });
  const result = (options.verifyPayloads ? verifyStoredSessionEvents : verifyStoredSessionEventMetadata)(reader.workspace, all,
    { sessionRecords: records, ...pin });
  if (!result.ok || result.trustRoot.monitorFingerprint === null) {
    historyRefuse("TAMPERED", "Persisted evidence failed native signature, chain, seal or requested payload verification; no rows were returned.");
  }
  const events = options.sessionId === undefined ? all : all.filter(row => row.session_id === options.sessionId);
  const sessions = options.sessionId === undefined ? records : records.filter(record => record.session_id === options.sessionId);
  const history = historyResult(options, reader, all, events, sessions, result.trustRoot);
  reader.assertUnchanged();
  return { history, unreadable: [], findings: [], warnings: [], rollbackChecked: false, verifiedStore: { events: all, sessions: records } };
}

function historyResult(options: SessionEventHistoryOptions, reader: ReturnType<typeof openHistoryReader>, all: readonly EvidenceEvent[],
  events: readonly EvidenceEvent[], sessions: readonly SessionRecord[], trustRoot: StoredSessionTrustRoot): SessionEventHistory {
  if (options.agentId !== undefined) {
    const opened = events.find(row => row.event_type === "session/open");
    if (!opened || (JSON.parse(opened.meta_json) as Record<string, unknown>).agentId !== options.agentId) {
      historyRefuse("IDENTITY_MISMATCH", "Requested agent differs from the signed session/open identity.");
    }
  }
  const sealed = sessions.every(record => record.ended_ts !== null);
  if (options.requireSealed && !sealed) historyRefuse("UNSEALED", "Requested history includes an unsealed session; release and seal its writer before requiring a closed history.");
  const headEventHash = (events.at(-1) ?? all.at(-1))?.event_hash ?? "GENESIS";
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
      completeness: "all-available-events-in-requested-scope", rollbackProtection: options.expectedHeadEventHash === undefined ? "no-external-head" : "expected-head-matched" }) });
  return history;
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
