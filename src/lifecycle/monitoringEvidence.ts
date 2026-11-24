import Database from "better-sqlite3";
import { join } from "node:path";
import { turnVerificationErrors } from "../agent/turnVerification.js";
import { UNSIGNED_EVIDENCE_STORE } from "../ledger/ledgerConnection.js";
import { verifyLedgerIntegrity } from "../ledger/ledgerVerification.js";
import { piAiRecordedDerivationEncoders } from "../llm/providers/piAi/piAiAdapter.js";
import { deriveRecordedRequest } from "../llm/request/deriveRequest.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { snapshotRewindVerifier } from "../session/sessionRewindEvidence.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedSize } from "../utils/containedFs.js";

export interface MonitoringScope { workspace: string; agentId: string; since: number; until: number }
export interface MonitoringGap { evidenceKind: "approval" | "audit" | "drift" | "incident" | "ledger" | "session"; id: string | null; reason: string }
type Store = { rows: readonly EvidenceEvent[]; sessions: ReadonlyMap<string, SessionRecord> };
const empty: Store = { rows: [], sessions: new Map() };
const MAX_SESSIONS = 50_000;
const MAX_ROWS = 200_000;
const MAX_STORE_BYTES = 256 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export function inMonitoringPeriod(scope: MonitoringScope, ts: number): boolean {
  return Number.isSafeInteger(ts) && ts >= scope.since && ts < scope.until;
}

export function monitoringMeta(row: EvidenceEvent): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(row.meta_json);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; } // Malformed evidence stays unclassified.
}

function checkStorage(workspace: string) {
  const marker = readSessionStoreMarker(workspace, true);
  const names = [".amc/evidence.sqlite", ".amc/evidence.sqlite-wal", ".amc/evidence.sqlite-shm",
    ".amc/jsonl/events.jsonl", ".amc/jsonl/sessions.jsonl"];
  for (const name of names) {
    if ((containedSize(workspace, name) ?? 0) > MAX_STORE_BYTES) throw new Error("Evidence file size limit exceeded");
  }
  return marker ?? "sqlite";
}

function bySession(rows: readonly EvidenceEvent[]): Map<string, EvidenceEvent[]> {
  const result = new Map<string, EvidenceEvent[]>();
  for (const row of rows) {
    const existing = result.get(row.session_id);
    if (existing) existing.push(row);
    else result.set(row.session_id, [row]);
  }
  return result;
}

function unverifiedUnsigned(scope: MonitoringScope): MonitoringGap[] {
  try {
    const names = [UNSIGNED_EVIDENCE_STORE, `${UNSIGNED_EVIDENCE_STORE}-wal`, `${UNSIGNED_EVIDENCE_STORE}-shm`];
    const sizes = names.map(name => containedSize(scope.workspace, name));
    if (sizes[0] === null) return [];
    if (sizes.some(size => (size ?? 0) > MAX_STORE_BYTES)) throw new Error("Unsigned evidence file size limit exceeded");
    const database = new Database(join(scope.workspace, UNSIGNED_EVIDENCE_STORE), { readonly: true, fileMustExist: true });
    try {
      const rows = database.prepare(`SELECT DISTINCT a.session_id AS id FROM evidence_events a JOIN evidence_events b ON a.session_id = b.session_id
        WHERE a.event_type = 'session/open' AND json_valid(a.meta_json) AND json_extract(a.meta_json, '$.agentId') = ?
        AND b.ts >= ? AND b.ts < ? ORDER BY a.session_id LIMIT ?`).all(scope.agentId, scope.since, scope.until, MAX_SESSIONS + 1) as { id: string }[];
      if (rows.length > MAX_SESSIONS) throw new Error("Unsigned session limit exceeded");
      return rows.map(({ id }) => ({ evidenceKind: "session", id, reason: "unsigned session" }));
    } finally { database.close(); }
  } catch {
    return [{ evidenceKind: "ledger", id: null, reason: "unsigned evidence could not be read within report limits" }];
  }
}

function sessionCandidates(scope: MonitoringScope, store: Store) {
  const scoped = [...bySession(store.rows)].filter(([, rows]) => rows[0]?.event_type === "session/open"
    && monitoringMeta(rows[0]).agentId === scope.agentId && rows.some(row => inMonitoringPeriod(scope, row.ts)));
  return scoped.map(([id, rows]) => ({ id, open: rows[0]!, rows, record: store.sessions.get(id) }));
}

function snapshot(scope: MonitoringScope, gaps: MonitoringGap[]) {
  const stores = new Map<string, Store>();
  try {
    const native = checkStorage(scope.workspace);
    const verdict = verifyLedgerIntegrity(scope.workspace, { evidenceSnapshotLimits: { maxEvents: MAX_ROWS, maxSessions: MAX_SESSIONS,
      maxBytes: MAX_STORE_BYTES, maxPayloadBytes: MAX_PAYLOAD_BYTES },
      onEvidenceSnapshot: (backend, rows, sessions) => {
        if (rows.length > MAX_ROWS || sessions.length > MAX_SESSIONS) throw new Error("Evidence record limit exceeded");
        stores.set(backend, { rows, sessions: new Map(sessions.map(record => [record.session_id, record])) });
      }
    });
    const valid = verdict.chain.ok && !verdict.payloadsNotEvaluated?.length && stores.has(native);
    if (!valid) gaps.push({ evidenceKind: "ledger", id: null, reason: "full evidence verification did not pass within report limits" });
    return { valid, native: stores.get(native) ?? empty, ops: stores.get("sqlite") ?? empty, trustRoot: verdict.trustRoot };
  } catch {
    gaps.push({ evidenceKind: "ledger", id: null, reason: "evidence store could not be read within report limits" });
    return { valid: false, native: empty, ops: empty, trustRoot: null };
  }
}

function isSealed(record: SessionRecord | undefined, tail: EvidenceEvent | undefined): boolean {
  return record !== undefined && record.session_seal_sig !== null && tail !== undefined
    && record.session_final_event_hash === tail.event_hash;
}

export async function readMonitoringEvidence(scope: MonitoringScope, gaps: MonitoringGap[]) {
  const { valid, native, ops, trustRoot } = snapshot(scope, gaps);
  const candidates = sessionCandidates(scope, native);
  const verified: { id: string; open: EvidenceEvent; rows: readonly EvidenceEvent[] }[] = [];
  gaps.push(...unverifiedUnsigned(scope));
  if (!valid) {
    for (const { id } of candidates) gaps.push({ evidenceKind: "session", id, reason: "workspace evidence did not verify" });
    return { verified, operations: [], trustRoot };
  }
  const checkRewinds = snapshotRewindVerifier(scope.workspace, ops.rows, MAX_PAYLOAD_BYTES);
  const encoders = await piAiRecordedDerivationEncoders(native.rows);
  for (const { id, open, rows, record } of candidates) {
    const tail = rows.at(-1);
    if (tail?.event_type !== "session/close" || !isSealed(record, tail)) {
      gaps.push({ evidenceKind: "session", id, reason: "session is not closed and sealed" }); continue;
    }
    try {
      const requestsVerify = rows.every(row => row.event_type !== "request/header" || deriveRecordedRequest({ workspace: scope.workspace,
        events: rows, headerEventId: row.id, maxPayloadBytes: MAX_PAYLOAD_BYTES, ...(encoders === null ? {} : { encoders }) }).status === "reconstructed");
      if (turnVerificationErrors(rows).length || checkRewinds(id, rows).length || !requestsVerify) throw new Error("Native verification failed");
      verified.push({ id, open, rows });
    } catch { gaps.push({ evidenceKind: "session", id, reason: "native turn, rewind or request verification failed" }); }
  }
  const operations = [...bySession(ops.rows)].flatMap(([id, rows]) => {
    if (rows.some(row => row.event_type === "session/open")) return [];
    if (isSealed(ops.sessions.get(id), rows.at(-1))) return rows;
    for (const row of rows) {
      if (row.event_type !== "audit" || !inMonitoringPeriod(scope, row.ts)) continue;
      const meta = monitoringMeta(row);
      if (meta.agentId === scope.agentId || (meta.agentId === "workspace" && meta.auditType === "KILL_SWITCH_ACTIVATED")) {
        gaps.push({ evidenceKind: "audit", id: row.id, reason: "operation’s evidence session is not sealed" });
      }
    }
    return [];
  });
  return { verified, operations, trustRoot };
}
