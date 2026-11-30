import Database from "better-sqlite3";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { runErasureRefusal, verifyAgentRuns } from "../agent/runReport.js";
import { turnVerificationErrors } from "../agent/turnVerification.js";
import { UNSIGNED_EVIDENCE_STORE } from "../ledger/ledgerConnection.js";
import { deriveRequestsFromEvents } from "../llm/request/deriveRequest.js";
import { overflowRetryProblems } from "../session/overflowRetryRule.js";
import { routeFailoverProblems } from "../session/routeFailoverRule.js";
import { historyRuleProblems } from "../session/historyRule.js";
import { REWIND_FINISHED_AUDIT, REWIND_INTENDED_AUDIT } from "../session/sessionRewind.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { FORK_AFTER_REWIND_AUDIT } from "../session/sessionRewindEvidence.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { withContainedBlobReads } from "../storage/blobs/blobStore.js";
import type { EvidenceEvent } from "../types.js";
import { containedExists, readContainedStream } from "../utils/containedFs.js";
import { checkLocalBlobKeyPath } from "./updateEvidenceFiles.js";
import { issuanceContext, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import type { TrustContext } from "../trust/trustContext.js";
import { MonitoringPeriodLimitError, openUpdateEvidence } from "./updateEvidenceReader.js";

export interface MonitoringScope { workspace: string; agentId: string; since: number; until: number }
export interface MonitoringGap { evidenceKind: "approval" | "audit" | "drift" | "incident" | "ledger" | "session"; id: string | null; reason: string }
type Reader = ReturnType<typeof openUpdateEvidence>;
type NativeEvidence = { id: string; open: EvidenceEvent; rows: readonly EvidenceEvent[] };
type AuditHint = Pick<EvidenceEvent, "id" | "session_id" | "meta_json">;
const MAX_SESSIONS = 50_000;
const MAX_ROWS = 200_000;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_SQLITE_BYTES = 256 * 1024 * 1024;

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
        WHERE b.ts >= ? AND b.ts < ? AND EXISTS (SELECT 1 FROM evidence_events a INDEXED BY idx_events_session_ts WHERE a.session_id = b.session_id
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

function isKill(meta: Record<string, unknown>): boolean {
  return meta.auditType === "KILL_SWITCH_ACTIVATED" || meta.auditType === "KILL_SWITCH_RELEASED";
}

function operationHints(scope: MonitoringScope, db: Reader["db"]): AuditHint[] {
  const rows = db?.prepare(`SELECT id, session_id, CASE WHEN length(meta_json) <= 16384 THEN meta_json ELSE '{}' END AS meta_json
    FROM evidence_events AS evt INDEXED BY idx_events_type_ts
    WHERE event_type = 'audit' AND ts >= ? AND ts < ? AND NOT EXISTS (SELECT 1 FROM evidence_events AS opening INDEXED BY idx_events_session_ts
      WHERE opening.session_id = evt.session_id AND opening.event_type = 'session/open') LIMIT ?`)
    .all(scope.since, scope.until, MAX_ROWS + 1) as AuditHint[] | undefined;
  if ((rows?.length ?? 0) > MAX_ROWS) throw new Error("Operation period bound exceeded");
  return rows ?? [];
}

function periodOperations(scope: MonitoringScope, reader: Reader, gaps: MonitoringGap[]): EvidenceEvent[] {
  const operations: EvidenceEvent[] = [];
  try {
    const hints = operationHints(scope, reader.db);
    const killIds = new Set(hints.map(monitoringMeta).filter(meta => meta.auditType === "KILL_SWITCH_ACTIVATED"
      && (meta.agentId === scope.agentId || (meta.scope as { kind?: unknown } | undefined)?.kind === "workspace")).map(meta => meta.killId));
    const included = new Set<string>(), unverified = new Set<string>();
    for (const hint of hints) {
      const meta = monitoringMeta(hint);
      if (meta.agentId !== scope.agentId && !(isKill(meta) && killIds.has(meta.killId))) continue;
      if (included.has(hint.session_id)) continue;
      const session = unverified.has(hint.session_id) ? null : tryOperation(reader, hint.session_id);
      if (session === null) {
        unverified.add(hint.session_id);
        gaps.push({ evidenceKind: "audit", id: reportId(hint.id), reason: "operation was not recorded in a sealed session that verified" });
        continue;
      }
      if (operations.length + session.rows.length > MAX_ROWS) throw new Error("Operation evidence row limit exceeded");
      included.add(hint.session_id);
      operations.push(...session.rows);
    }
  } catch { gaps.push({ evidenceKind: "ledger", id: null, reason: "operation period could not be read within report limits" }); }
  return operations;
}

function tryOperation(reader: Reader, id: string) {
  try { return reader.verifySession(id, "ops"); }
  catch { return null; } // The inventory records the session as unverified.
}

function nativeInventory(scope: MonitoringScope, reader: Reader, gaps: MonitoringGap[]): string[] {
  try { return reader.nativeSessionIdsInPeriod(scope.since, scope.until); }
  catch (error) {
    if (error instanceof MonitoringPeriodLimitError) throw error;
    gaps.push({ evidenceKind: "ledger", id: null, reason: "native evidence period could not be read within report limits" });
    return [];
  }
}

function nativeCandidates(scope: MonitoringScope, reader: Reader, ids: readonly string[], gaps: MonitoringGap[]): Map<string, NativeEvidence> {
  const candidates = new Map<string, NativeEvidence>();
  for (const id of ids) {
    try {
      const session = reader.verifySession(id);
      if (reportId(id) === null || session === null) throw new Error("Missing session");
      const { rows } = session, open = rows[0]!;
      if (monitoringMeta(open).agentId !== scope.agentId) continue;
      candidates.set(id, { id, open, rows });
    } catch { gaps.push({ evidenceKind: "session", id: reportId(id), reason: "session integrity or seal did not verify" }); }
  }
  return candidates;
}

function withBoundedVerificationReads<T>(workspace: string, run: () => T): T {
  checkLocalBlobKeyPath(workspace);
  return withContainedBlobReads(MAX_PAYLOAD_BYTES, () => withContainedJsonlReads(run));
}

function checkBatchScope(workspace: string, reader: Reader): void {
  const files = [".amc/evidence.sqlite", ".amc/evidence.sqlite-wal"];
  const bytes = files.reduce((sum, file) => sum + (readContainedStream(workspace, file, (_fd, stat) => stat.size) ?? 0), 0);
  if (bytes > MAX_BATCH_SQLITE_BYTES || reader.db?.prepare(`SELECT 1 FROM evidence_events
    WHERE archived = 1 OR payload_pruned = 1 LIMIT 1`).get()) {
    // The shared batch verifier materializes SQLite evidence and opens the archive inventory when it sees retention.
    throw new Error("The complete-ledger verifier needs an oversized or retained workspace snapshot");
  }
}

function rewindSubjects(reader: Reader): ReadonlySet<string> {
  const rows = reader.db?.prepare(`SELECT DISTINCT json_extract(meta_json, '$.subjectId') AS id
    FROM evidence_events INDEXED BY idx_evidence_lifecycle_audit
    WHERE event_type = 'audit' AND json_valid(meta_json)
      AND json_extract(meta_json, '$.auditType') IN (?, ?) LIMIT ?`)
    .all(REWIND_INTENDED_AUDIT, REWIND_FINISHED_AUDIT, MAX_SESSIONS + 1) as { id: string }[] | undefined;
  if ((rows?.length ?? 0) > MAX_SESSIONS) throw new Error("Rewind inventory limit exceeded");
  return new Set(rows?.map(({ id }) => id));
}

function needsWorkspaceProof({ id, rows }: NativeEvidence, subjects: ReadonlySet<string>): boolean {
  return subjects.has(id) || rows.some(row => (row.event_type === "audit" && monitoringMeta(row).auditType === FORK_AFTER_REWIND_AUDIT)
    || row.event_type === "loop/compact" || extractEnvelope(row.meta_json)?.surface.op === "compact");
}

async function verifyWithoutWorkspaceProof(workspace: string, rows: readonly EvidenceEvent[]): Promise<boolean> {
  if (turnVerificationErrors(rows).length || overflowRetryProblems(rows).length || routeFailoverProblems(rows).length
    || historyRuleProblems(rows).length) return false;
  return withBoundedVerificationReads(workspace, async () => {
    // Loaded lazily, as in runReport: a native route must never evaluate the optional pi modules.
    const { piAiEncodersFromEvents } = await import("../llm/providers/piAi/piAiAdapter.js");
    const encoders = (await piAiEncodersFromEvents(rows)) ?? undefined;
    return deriveRequestsFromEvents(workspace, rows, encoders).every(request => request.status === "reconstructed");
  });
}

async function verifyWorkspaceCandidates(scope: MonitoringScope, reader: Reader, candidates: Map<string, NativeEvidence>, gaps: MonitoringGap[], trust: TrustContext) {
  const accepted = new Set<string>();
  const erasureReasons = new Map<string, string>();
  if (!candidates.size) return { accepted, erasureReasons };
  try {
    checkBatchScope(scope.workspace, reader);
    const proofs = await withBoundedVerificationReads(scope.workspace, () => verifyAgentRuns(scope.workspace, [...candidates.keys()], trust, (id, rows) => {
      if (isDeepStrictEqual(candidates.get(id)?.rows, rows)) accepted.add(id);
    }));
    for (const proof of proofs) {
      const reason = runErasureRefusal(proof);
      if (reason !== undefined) erasureReasons.set(proof.sessionId, reason);
    }
  } catch {
    gaps.push({ evidenceKind: "ledger", id: null, reason: "the workspace-wide verification could not be completed" });
  }
  return { accepted, erasureReasons };
}

async function verifyNativeCandidates(scope: MonitoringScope, reader: Reader, candidates: Map<string, NativeEvidence>, gaps: MonitoringGap[], trust: TrustContext) {
  if (!candidates.size) return [];
  let subjects: ReadonlySet<string>;
  try { subjects = rewindSubjects(reader); }
  catch {
    gaps.push({ evidenceKind: "ledger", id: null, reason: "rewind evidence could not be read within report limits" });
    return [];
  }
  const needsProof = new Map([...candidates].filter(([, candidate]) => needsWorkspaceProof(candidate, subjects)));
  const { accepted, erasureReasons } = await verifyWorkspaceCandidates(scope, reader, needsProof, gaps, trust);
  const verified: NativeEvidence[] = [];
  for (const candidate of candidates.values()) {
    try {
      const ok = needsProof.has(candidate.id) ? accepted.has(candidate.id) : await verifyWithoutWorkspaceProof(scope.workspace, candidate.rows);
      if (ok) {
        verified.push(candidate);
        continue;
      }
    } catch { /* Report the incomplete proof below. */ }
    gaps.push({ evidenceKind: "session", id: candidate.id,
      reason: erasureReasons.get(candidate.id) ?? "session changed or native requests or related rewind or compaction evidence did not verify" });
  }
  return verified;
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

/** The operator's trust when the whole ledger passes a fresh issuance verdict, else why not. */
function ledgerTrust(workspace: string): { trust: TrustContext | null; errors: string[]; notClean: string | null } {
  try {
    const issuance = issuanceContext(workspace), ledger = verifyLedgerForIssuance(workspace, issuance);
    return { trust: issuance.trust, errors: ledger.ok ? [] : ledger.errors, notClean: ledger.ok ? null : ledger.notClean ?? "failed" };
  } catch (error) { return { trust: null, errors: [error instanceof Error ? error.message : String(error)], notClean: "trust-context-unavailable" }; }
}

const NOTHING = () => ({ verified: [] as NativeEvidence[], operations: [], trustRoot: null, driftPayloads: new Map<string, Buffer>() });

/**
 * Verified native sessions of the period, each verified under the operator's trust context (never workspace self-trust):
 * the reader opens under that context and must anchor the monitor key, and the workspace-proof path passes it on.
 * `wholeLedger: "required"` (the signed monitoring and post-market reports): nothing counts unless a fresh verdict of the
 * whole ledger is clean. `"reported"` (canary and shadow drift): sessions that verify individually under operator trust
 * still count, and `ledgerNotClean` names the whole-ledger status so the caller holds a canary and labels its report.
 */
export async function readMonitoringEvidence(scope: MonitoringScope, gaps: MonitoringGap[], options: { wholeLedger?: "required" | "reported" } = {}) {
  gaps.push(...unverifiedUnsigned(scope));
  const ledger = ledgerTrust(scope.workspace);
  const ledgerNotClean = ledger.notClean;
  if (ledger.errors.length > 0) {
    const required = options.wholeLedger !== "reported" || ledger.trust === null;
    gaps.push({ evidenceKind: "ledger", id: null, reason: `the workspace ledger is not clean enough to rely on${required ? ", so no session is counted as verified" : ""}: ${ledger.errors.slice(0, 3).join("; ")}` });
    if (required) return { ...NOTHING(), ledgerNotClean };
  }
  let reader: Reader;
  try { reader = openUpdateEvidence(scope.workspace, ledger.trust!); }
  catch {
    gaps.push({ evidenceKind: "ledger", id: null, reason: "evidence store or trust root could not be verified" });
    return { ...NOTHING(), ledgerNotClean: ledgerNotClean ?? "trust-root-unverified" };
  }
  try {
    if (!reader.trustRoot.anchored) {
      gaps.push({ evidenceKind: "ledger", id: null, reason: "the monitor key is not admitted by the operator's trust context, so no session is counted as verified" });
      return { ...NOTHING(), ledgerNotClean: ledgerNotClean ?? "monitor-key-not-pinned" };
    }
    const ids = nativeInventory(scope, reader, gaps);
    const operations = periodOperations(scope, reader, gaps);
    const driftPayloads = readDriftPayloads(reader, operations);
    const verified = await verifyNativeCandidates(scope, reader, nativeCandidates(scope, reader, ids, gaps), gaps, ledger.trust!);
    return { verified, operations, trustRoot: reader.trustRoot, driftPayloads, ledgerNotClean };
  } finally { reader.close(); }
}
