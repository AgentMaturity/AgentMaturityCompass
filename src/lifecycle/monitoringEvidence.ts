import Database from "better-sqlite3";
import { join } from "node:path";
import { turnVerificationErrors } from "../agent/turnVerification.js";
import { UNSIGNED_EVIDENCE_STORE } from "../ledger/ledgerConnection.js";
import { piAiRecordedDerivationEncoders } from "../llm/providers/piAi/piAiAdapter.js";
import { deriveRecordedRequest } from "../llm/request/deriveRequest.js";
import { REWIND_FINISHED_AUDIT, REWIND_INTENDED_AUDIT } from "../session/sessionRewind.js";
import { FORK_AFTER_REWIND_AUDIT, snapshotRewindVerifier } from "../session/sessionRewindEvidence.js";
import type { EvidenceEvent } from "../types.js";
import { containedExists } from "../utils/containedFs.js";
import { openUpdateEvidence, type VerifiedUpdateSession } from "./updateEvidenceReader.js";

export interface MonitoringScope { workspace: string; agentId: string; since: number; until: number }
export interface MonitoringGap { evidenceKind: "approval" | "audit" | "drift" | "incident" | "ledger" | "session"; id: string | null; reason: string }
type Reader = ReturnType<typeof openUpdateEvidence>;
type AuditHint = Pick<EvidenceEvent, "id" | "session_id" | "meta_json">;
const MAX_SESSIONS = 50_000;
const MAX_ROWS = 200_000;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export function inMonitoringPeriod(scope: MonitoringScope, ts: number): boolean {
  return Number.isSafeInteger(ts) && ts >= scope.since && ts < scope.until;
}

export function monitoringMeta(row: Pick<EvidenceEvent, "meta_json">): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(row.meta_json);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; } // Malformed evidence stays unclassified.
}

function unverifiedUnsigned(scope: MonitoringScope): MonitoringGap[] {
  try {
    if (!containedExists(scope.workspace, UNSIGNED_EVIDENCE_STORE)) return [];
    containedExists(scope.workspace, `${UNSIGNED_EVIDENCE_STORE}-wal`);
    containedExists(scope.workspace, `${UNSIGNED_EVIDENCE_STORE}-shm`);
    const database = new Database(join(scope.workspace, UNSIGNED_EVIDENCE_STORE), { readonly: true, fileMustExist: true });
    try {
      const rows = database.prepare(`SELECT DISTINCT b.session_id AS id FROM evidence_events b INDEXED BY idx_events_ts
        WHERE b.ts >= ? AND b.ts < ? AND EXISTS (SELECT 1 FROM evidence_events a WHERE a.session_id = b.session_id
          AND a.event_type = 'session/open' AND CASE WHEN length(a.meta_json) <= 16384 AND json_valid(a.meta_json)
            THEN json_extract(a.meta_json, '$.agentId') END = ?) LIMIT ?`).all(scope.since, scope.until, scope.agentId, MAX_SESSIONS + 1) as { id: string }[];
      if (rows.length > MAX_SESSIONS) throw new Error("Unsigned session limit exceeded");
      return rows.map(({ id }) => ({ evidenceKind: "session", id: reportId(id), reason: "unsigned session" }));
    } finally { database.close(); }
  } catch {
    return [{ evidenceKind: "ledger", id: null, reason: "unsigned evidence could not be read within report limits" }];
  }
}

function reportId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 ? value : null;
}

function isRewind(meta: Record<string, unknown>): boolean {
  return meta.source === "ops" && (meta.auditType === REWIND_INTENDED_AUDIT || meta.auditType === REWIND_FINISHED_AUDIT);
}

function isKill(meta: Record<string, unknown>): boolean {
  return meta.auditType === "KILL_SWITCH_ACTIVATED" || meta.auditType === "KILL_SWITCH_RELEASED";
}

function operationHints(scope: MonitoringScope, db: Reader["db"]): AuditHint[] {
  const rows = db?.prepare(`SELECT id, session_id, CASE WHEN length(meta_json) <= 16384 THEN meta_json ELSE '{}' END AS meta_json
    FROM evidence_events AS evt INDEXED BY idx_events_type_ts
    WHERE event_type = 'audit' AND ts >= ? AND ts < ? AND NOT EXISTS (SELECT 1 FROM evidence_events AS opening
      WHERE opening.session_id = evt.session_id AND opening.event_type = 'session/open') LIMIT ?`)
    .all(scope.since, scope.until, MAX_ROWS + 1) as AuditHint[] | undefined;
  if ((rows?.length ?? 0) > MAX_ROWS) throw new Error("Operation period bound exceeded");
  return rows ?? [];
}

function periodOperations(scope: MonitoringScope, reader: Reader, gaps: MonitoringGap[]) {
  const operations: EvidenceEvent[] = [], uncheckedRewinds = new Set<string>();
  const checked = new Map<string, VerifiedUpdateSession | null>();
  const checkOperation = (id: string): VerifiedUpdateSession | null => {
    if (!checked.has(id)) {
      try { checked.set(id, reader.verifySession(id, "ops")); }
      catch { checked.set(id, null); }
    }
    return checked.get(id) ?? null;
  };
  try {
    const hints = operationHints(scope, reader.db);
    const killIds = new Set(hints.map(monitoringMeta).filter(meta => meta.auditType === "KILL_SWITCH_ACTIVATED"
      && (meta.agentId === scope.agentId || (meta.scope as { kind?: unknown } | undefined)?.kind === "workspace")).map(meta => meta.killId));
    const included = new Set<string>();
    for (const hint of hints) {
      const meta = monitoringMeta(hint);
      const rewindSubject = isRewind(meta) ? reportId(meta.subjectId) : null;
      const relevant = meta.agentId === scope.agentId || (isKill(meta) && killIds.has(meta.killId));
      if (!relevant && rewindSubject === null) continue;
      const session = checkOperation(hint.session_id);
      if (session === null) {
        if (rewindSubject !== null) uncheckedRewinds.add(rewindSubject);
        else gaps.push({ evidenceKind: "audit", id: reportId(hint.id), reason: "operation was not recorded in a sealed session that verified" });
        continue;
      }
      if (included.has(hint.session_id)) continue;
      if (operations.length + session.rows.length > MAX_ROWS) throw new Error("Operation evidence row limit exceeded");
      included.add(hint.session_id);
      operations.push(...session.rows);
    }
  } catch { gaps.push({ evidenceKind: "ledger", id: null, reason: "operation period could not be read within report limits" }); }
  const findOperation = (id: string): EvidenceEvent | undefined => {
    const result = reader.db?.prepare("SELECT session_id FROM evidence_events WHERE id = ?").get(id) as { session_id: string } | undefined;
    return result === undefined ? undefined : checkOperation(result.session_id)?.rows.find(row => row.id === id && row.event_type === "audit");
  };
  return { operations, uncheckedRewinds, findOperation };
}

function checkScopedRewinds(scope: MonitoringScope, reader: Reader, ops: ReturnType<typeof periodOperations>) {
  const rewinds = new Map<string, EvidenceEvent[]>();
  for (const row of ops.operations) {
    if (row.event_type !== "audit" || !inMonitoringPeriod(scope, row.ts)) continue;
    const meta = monitoringMeta(row), subject = reportId(meta.subjectId);
    if (!isRewind(meta) || subject === null) continue;
    const existing = rewinds.get(subject);
    if (existing === undefined) rewinds.set(subject, [row]);
    else existing.push(row);
  }
  const { uncheckedRewinds, findOperation } = ops;
  return (id: string, rows: readonly EvidenceEvent[]): boolean => {
    if (uncheckedRewinds.has(id)) return false;
    const related = new Map((rewinds.get(id) ?? []).map(row => [row.id, row]));
    for (const row of rows) {
      if (row.event_type !== "audit") continue;
      const meta = monitoringMeta(row);
      const citation = reportId(meta.rewindEventId);
      if (meta.auditType !== FORK_AFTER_REWIND_AUDIT || citation === null || related.has(citation)) continue;
      const found = findOperation(citation);
      if (found !== undefined) related.set(citation, found);
    }
    for (const row of related.values()) {
      if (monitoringMeta(row).auditType !== REWIND_FINISHED_AUDIT) continue;
      const body = JSON.parse(reader.readPayload(row)?.toString("utf8") ?? "{}") as Record<string, unknown>;
      const citation = reportId(body.intendedEventId);
      if (citation === null || related.has(citation)) continue;
      const intended = findOperation(citation);
      if (intended !== undefined) related.set(citation, intended);
    }
    return snapshotRewindVerifier(scope.workspace, [...related.values()], MAX_PAYLOAD_BYTES)(id, rows).length === 0;
  };
}

function readDriftPayloads(reader: Reader, operations: readonly EvidenceEvent[]) {
  const payloads = new Map<string, Buffer>();
  for (const row of operations) {
    if (row.event_type !== "audit" || monitoringMeta(row).auditType !== "DRIFT_CHECK_RECORDED") continue;
    try {
      const payload = reader.readPayload(row);
      if (payload !== null && payload.length <= 16_384) payloads.set(row.id, payload);
    } catch { /* The projection records the unavailable outcome as a gap. */ }
  }
  return payloads;
}

export async function readMonitoringEvidence(scope: MonitoringScope, gaps: MonitoringGap[]) {
  const verified: { id: string; open: EvidenceEvent; rows: readonly EvidenceEvent[] }[] = [];
  gaps.push(...unverifiedUnsigned(scope));
  let reader: Reader;
  try { reader = openUpdateEvidence(scope.workspace); }
  catch {
    gaps.push({ evidenceKind: "ledger", id: null, reason: "evidence store or trust root could not be verified" });
    return { verified, operations: [], trustRoot: null, driftPayloads: new Map<string, Buffer>() };
  }
  try {
    const ops = periodOperations(scope, reader, gaps);
    const { operations } = ops;
    const checkRewinds = checkScopedRewinds(scope, reader, ops);
    const driftPayloads = readDriftPayloads(reader, operations);
    let candidates: string[] = [];
    try { candidates = reader.nativeSessionIdsInPeriod(scope.since, scope.until); }
    catch { gaps.push({ evidenceKind: "ledger", id: null, reason: "native evidence period could not be read within report limits" }); }
    let count = 0;
    for (const id of candidates) {
      try {
        const session = reader.verifySession(id);
        if (reportId(id) === null || session === null) throw new Error("Missing session");
        const { rows } = session, open = rows[0]!;
        if (monitoringMeta(open).agentId !== scope.agentId) continue;
        if (count + rows.length > MAX_ROWS) {
          gaps.push({ evidenceKind: "ledger", id: null, reason: "native evidence period exceeds the report row limit" }); break;
        }
        count += rows.length;
        if (turnVerificationErrors(rows).length || !checkRewinds(id, rows)) throw new Error("Native verification failed");
        const encoders = await piAiRecordedDerivationEncoders(rows);
        const requestsVerify = rows.every(row => row.event_type !== "request/header" || deriveRecordedRequest({ workspace: scope.workspace,
          events: rows, headerEventId: row.id, maxPayloadBytes: MAX_PAYLOAD_BYTES, ...(encoders === null ? {} : { encoders }) }).status === "reconstructed");
        if (!requestsVerify) throw new Error("Native request reconstruction failed");
        verified.push({ id, open, rows });
      } catch { gaps.push({ evidenceKind: "session", id: reportId(id), reason: "session integrity, seal or native evidence did not verify" }); }
    }
    return { verified, operations, trustRoot: reader.trustRoot, driftPayloads };
  } finally { reader.close(); }
}
