import type Database from "better-sqlite3";
import { boundProviderKey } from "../keys/keyset.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { readEvidenceBlob } from "./updateEvidenceFiles.js";
import { inlinePlaintextOrNull } from "../ledger/encryption/ledgerCipher.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { verifyEventRetentionState } from "../ledger/retentionVerification.js";
import { buildRetentionProofIndex, type RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import type { SessionStoreBackendId } from "../persistence/sessionEventStore.js";
import { verifyMonitorTrustRoot, verifyRowIntegrity, type StoredSessionTrustRoot } from "../persistence/sessionStoreVerification.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { verifySeal, verifySessionRows } from "../transparency/sessionRootDescriptor.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, listContainedDir, readContainedOrNull, readContainedStream } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";

const LEDGER = ".amc/evidence.sqlite";
const MAX_SESSION_ROWS = 10_000;
const MAX_PERIOD_SESSIONS = 50_000;
const MAX_PERIOD_ROWS = 250_000;
const MAX_PERIOD_BYTES = 256 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_JSONL_BYTES = 128 * 1024 * 1024;
const ARCHIVE = ".amc/archive/ledger";
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const EMPTY_PAYLOAD_DIGEST = sha256Hex(Buffer.alloc(0));

export class MonitoringPeriodLimitError extends Error {}

export function readUpdateSessionStoreMarker(workspace: string): SessionStoreBackendId | null {
  const bytes = readContainedOrNull(workspace, ".amc/session-store.json", 4096);
  if (bytes === null) return null;
  const backend = (JSON.parse(bytes.toString("utf8")) as { backend?: unknown } | null)?.backend;
  if (backend === "sqlite" || backend === "jsonl" || backend === "postgres") return backend;
  throw new Error("Invalid session-store marker");
}

export type VerifiedUpdateSession = { record: SessionRecord; rows: EvidenceEvent[] };

interface UpdateEvidenceReader {
  readonly db: Database.Database | null;
  readonly backend: SessionStoreBackendId;
  readonly trustRoot: StoredSessionTrustRoot;
  verifySession(sessionId: string, channel?: "native" | "ops"): VerifiedUpdateSession | null;
  nativeSessionIdsInPeriod(since: number, until: number): string[];
  readPayload(row: EvidenceEvent): Buffer | null;
  close(): void;
}

export function openUpdateSqliteLedger(workspace: string): Ledger | null {
  if (!containedExists(workspace, LEDGER)) return null;
  containedExists(workspace, `${LEDGER}-wal`);
  containedExists(workspace, `${LEDGER}-shm`);
  return openLedger(workspace, { readonly: true });
}

function checkDigest(row: EvidenceEvent, bytes: Buffer): Buffer {
  if (sha256Hex(bytes) !== row.payload_sha256) throw new Error(`Event ${row.id} payload hash mismatch`);
  return bytes;
}

/** The size of the signed archive on disk. Its proofs are read whole, so the readers with limits ask for this first. */
export function retentionArchiveBytes(workspace: string): number {
  return listContainedDir(workspace, ARCHIVE)
    .reduce((sum, name) => sum + (readContainedStream(workspace, `${ARCHIVE}/${name}`, (_fd, stat) => stat.size) ?? 0), 0);
}
type RetentionProofs = () => RetentionProofIndex | null;
/** Read once, and only when a row needs it. Null: the archive does not verify, or it is too large to read here. */
function retentionProofs(workspace: string): RetentionProofs {
  let index: RetentionProofIndex | null | undefined;
  return () => {
    if (index === undefined) {
      const read = retentionArchiveBytes(workspace) <= MAX_ARCHIVE_BYTES ? buildRetentionProofIndex(workspace) : null;
      index = read?.ok ? read : null;
    }
    return index;
  };
}

/** An archived row still has its payload. A row whose payload was deleted is no evidence for these readers. */
function readPayload(workspace: string, row: EvidenceEvent, proofs: RetentionProofs): Buffer | null {
  if (row.archived || row.payload_pruned || row.archive_segment_id != null || row.archive_manifest_sha256 != null) {
    const index = row.payload_pruned ? null : proofs(), problems: string[] = [];
    if (index !== null) verifyEventRetentionState(row, workspace, problems, index);
    if (index === null || problems.length > 0) throw new Error(`Event ${row.id} needs a retention proof`);
  }
  if (row.payload_inline !== null) {
    if (Math.max(Buffer.byteLength(row.payload_inline), Buffer.byteLength(row.canonical_payload_inline ?? "")) > MAX_PAYLOAD_BYTES) {
      throw new Error(`Event ${row.id} inline payload exceeds the scoped read limit`);
    }
    const plain = inlinePlaintextOrNull(workspace, row.id, row.payload_inline);
    const canonical = row.canonical_payload_inline ?? row.payload_inline;
    if (plain === null || (canonical !== row.payload_inline && inlinePlaintextOrNull(workspace, row.id, canonical) !== plain)) {
      throw new Error(`Event ${row.id} inline payload could not be authenticated`);
    }
    return checkDigest(row, Buffer.from(plain, "utf8"));
  }
  const path = row.payload_path ?? row.canonical_payload_path;
  if (!path) {
    if (row.payload_sha256 !== EMPTY_PAYLOAD_DIGEST) throw new Error(`Event ${row.id} payload missing`);
    return null;
  }
  const { bytes, payloadSha256 } = readEvidenceBlob(workspace, path, MAX_PAYLOAD_BYTES);
  if (payloadSha256 !== row.payload_sha256) throw new Error(`Event ${row.id} blob header mismatch`);
  return checkDigest(row, bytes);
}

const SESSION_BYTES = ["id", "session_id", "runtime", "event_type", "meta_json", "payload_path", "canonical_payload_path", "payload_inline",
  "canonical_payload_inline", "payload_sha256", "prev_event_hash", "event_hash", "writer_sig", "blob_ref", "archive_segment_id", "archive_manifest_sha256"]
  .map(field => `coalesce(length(CAST(${field} AS BLOB)), 0)`).join(" + ");
const SESSION_SIZE = `SELECT count(*) AS rows, sum(bytes) AS bytes
  FROM (SELECT ${SESSION_BYTES} AS bytes FROM evidence_events INDEXED BY idx_events_session_ts WHERE session_id = ? LIMIT ?)`;
type SessionSize = { rows: number; bytes: number | null };

function sqliteSession(db: Database.Database | null, id: string): VerifiedUpdateSession | null {
  if (!db) return null;
  const record = db.prepare(`SELECT * FROM sessions WHERE session_id = ?
    AND length(binary_path) <= 4096 AND length(binary_sha256) <= 256
    AND coalesce(length(session_final_event_hash), 0) <= 256 AND coalesce(length(session_seal_sig), 0) <= 4096`)
    .get(id) as SessionRecord | undefined;
  if (!record) return null;
  const size = db.prepare(SESSION_SIZE).get(id, MAX_SESSION_ROWS + 1) as SessionSize;
  if (size.rows > MAX_SESSION_ROWS || (size.bytes ?? 0) > MAX_SESSION_BYTES) throw new Error("Session evidence exceeds the scoped read limit");
  const rows = db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid").all(id) as EvidenceEvent[];
  return { record, rows };
}

function jsonlSnapshot(workspace: string) {
  const records = readSessionRecords(workspace, MAX_JSONL_BYTES);
  const rowsById = new Map<string, EvidenceEvent[]>();
  if (!containedExists(workspace, ".amc/jsonl/events.jsonl")) return { records, rowsById };
  for (const row of readEventRows(workspace, MAX_JSONL_BYTES)) {
    const rows = rowsById.get(row.session_id);
    if (rows) rows.push(row);
    else rowsById.set(row.session_id, [row]);
  }
  return { records, rowsById };
}

function verifyScopedSession(workspace: string, keys: readonly string[], id: string, session: VerifiedUpdateSession,
  options: { native: boolean; backend: "sqlite" | "jsonl"; proofs: RetentionProofs | null }): void {
  const { record, rows } = session;
  const { native, backend } = options;
  const errors: string[] = [];
  if (!rows.length || rows.length > MAX_SESSION_ROWS || rows.some(row => row.session_id !== id)
    || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("Missing, duplicate or excessive session evidence");
  if (native || rows.every(row => extractEnvelope(row.meta_json) !== null)) {
    if (native && (rows[0]?.event_type !== "session/open" || rows.at(-1)?.event_type !== "session/close")) {
      throw new Error("Missing signed native session open or close");
    }
    verifySessionRows(keys, rows, errors);
  } else {
    for (const [index, row] of rows.entries()) {
      verifyRowIntegrity(keys, row, errors);
      if (index > 0 && row.prev_event_hash !== rows[index - 1]?.event_hash) errors.push("Noncontiguous operations evidence");
    }
  }
  verifySeal(keys, record, rows, id, errors, { workspace, backend });
  if (errors.length) throw new Error(errors[0]);
  if (options.proofs === null) return;
  let payloadBytes = 0;
  for (const row of rows) {
    payloadBytes += readPayload(workspace, row, options.proofs)?.byteLength ?? 0;
    if (payloadBytes > MAX_SESSION_BYTES) throw new Error("Session payloads exceed the scoped read limit");
  }
}

function periodSessionIds(db: Database.Database | null, since: number, until: number): string[] {
  const rows = db?.prepare(`SELECT id FROM (
      SELECT DISTINCT session_id AS id FROM evidence_events INDEXED BY idx_events_ts WHERE ts >= ? AND ts < ?
    ) AS period WHERE EXISTS (
      SELECT 1 FROM evidence_events AS opening INDEXED BY idx_events_session_ts
        WHERE opening.session_id = period.id AND opening.event_type = 'session/open'
    ) LIMIT ?`).all(since, until, MAX_PERIOD_SESSIONS + 1) as { id: string }[] | undefined;
  const ids = rows?.map(({ id }) => id) ?? [];
  if (db !== null) {
    const size = db.prepare(SESSION_SIZE);
    checkPeriodSize(ids, (id, limit) => size.get(id, limit) as SessionSize);
  }
  return ids;
}

function checkPeriodSize(ids: readonly string[], measure: (id: string, limit: number) => SessionSize): void {
  if (ids.length > MAX_PERIOD_SESSIONS) {
    throw new MonitoringPeriodLimitError("A monitoring period can include at most 50,000 native sessions. Choose a narrower time window.");
  }
  let rows = 0, bytes = 0;
  for (const id of ids) {
    const measured = measure(id, MAX_PERIOD_ROWS - rows + 1);
    rows += measured.rows;
    bytes += measured.bytes ?? 0;
    if (rows > MAX_PERIOD_ROWS || bytes > MAX_PERIOD_BYTES) {
      throw new MonitoringPeriodLimitError("A monitoring period can include at most 250,000 native evidence rows and 256 MiB of native row data. Choose a narrower time window.");
    }
  }
}

function updateTrust(workspace: string, trust?: TrustContext) {
  const errors: string[] = [];
  const trustRoot = verifyMonitorTrustRoot(workspace, monitorPinFromEnv() ?? null, errors, trust);
  if (errors.length) throw new Error(errors[0]);
  if (boundProviderKey(workspace, "ledger-row") !== null) throw new Error("Provider ledger delegation requires a scoped quota proof");
  return { trustRoot, keys: legacyLedgerRowKeys(workspace) };
}

/** One read snapshot. Verify the chosen session's own spine or contiguous ops segment and its seal. */
export function openUpdateEvidence(workspace: string, trust?: TrustContext): UpdateEvidenceReader {
  const { trustRoot, keys } = updateTrust(workspace, trust);
  const backend = readUpdateSessionStoreMarker(workspace) ?? "sqlite";
  const ledger = openUpdateSqliteLedger(workspace);
  const db = ledger?.db ?? null;
  const proofs = retentionProofs(workspace);
  let jsonl: ReturnType<typeof jsonlSnapshot> | undefined;
  try { db?.exec("BEGIN"); } catch (error) { ledger?.close(); throw error; }
  return {
    db, backend, trustRoot,
    verifySession(id, channel = "native") {
      if (channel === "native" && backend === "postgres") throw new Error("Scoped PostgreSQL session evidence is unavailable");
      const source = channel === "native" && backend === "jsonl" ? "jsonl" : "sqlite";
      const session = source === "jsonl"
        ? { record: (jsonl ??= jsonlSnapshot(workspace)).records.get(id), rows: jsonl.rowsById.get(id) ?? [] }
        : sqliteSession(db, id);
      if (!session?.record) return null;
      const verified = { record: session.record, rows: session.rows };
      verifyScopedSession(workspace, keys, id, verified, { native: channel === "native", backend: source, proofs });
      return verified;
    },
    nativeSessionIdsInPeriod(since, until) {
      if (backend === "postgres") throw new Error("Scoped PostgreSQL period evidence is unavailable");
      if (backend === "sqlite") return periodSessionIds(db, since, until);
      jsonl ??= jsonlSnapshot(workspace);
      const ids = Array.from(jsonl.rowsById).filter(([, rows]) => rows[0]?.event_type === "session/open"
        && rows.some(row => row.ts >= since && row.ts < until)).map(([id]) => id);
      checkPeriodSize(ids, id => ({ rows: jsonl!.rowsById.get(id)?.length ?? 0, bytes: null }));
      return ids;
    },
    readPayload: row => readPayload(workspace, row, proofs),
    close() { ledger?.close(); }
  };
}

export function readVerifiedUpdateSession(workspace: string, sessionId: string, trust?: TrustContext): VerifiedUpdateSession | null {
  const reader = openUpdateEvidence(workspace, trust);
  try { return reader.verifySession(sessionId); } finally { reader.close(); }
}

export function readUpdateAuditInSession(workspace: string, sessionId: string, auditType: string, agentId: string) {
  const { keys } = updateTrust(workspace);
  const ledger = openUpdateSqliteLedger(workspace);
  if (ledger === null) throw new Error("Missing signed update journal");
  try {
    return ledger.db.transaction(() => {
      const session = sqliteSession(ledger.db, sessionId);
      const row = session?.rows[0];
      if (session?.rows.length !== 1 || row?.event_type !== "audit" || row.payload_sha256 !== EMPTY_PAYLOAD_DIGEST) {
        throw new Error("Missing signed metadata-only update audit");
      }
      // The authorization lives entirely in signed metadata. Payload retention cannot expire a durable grant.
      verifyScopedSession(workspace, keys, sessionId, session, { native: false, backend: "sqlite", proofs: null });
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (meta.auditType !== auditType || meta.agentId !== agentId) throw new Error("Unexpected signed update audit identity");
      return { row, meta };
    })();
  } finally { ledger.close(); }
}
