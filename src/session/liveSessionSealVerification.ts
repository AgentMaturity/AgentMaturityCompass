import { realpathSync } from "node:fs";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { openLedger } from "../ledger/ledger.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { EMPTY_SESSION_SEAL_DIGEST } from "../persistence/sessionEventRows.js";
import { verifySessionSealSignature } from "../persistence/sessionRecordVerification.js";
import { verifyStoredSessionEventMetadata } from "../persistence/sessionStoreVerification.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import { containedExists } from "../utils/containedFs.js";
import { hasCompleteJsonlRecords } from "./jsonlAppendBoundary.js";
import { openHistoryReader } from "./sessionHistoryReader.js";
import { sessionSealVerification } from "./sessionSealVerification.js";

type Backend = "sqlite" | "jsonl" | "postgres";
const MAX_SCOPE_BYTES = 64 * 1024 * 1024;
const MAX_SCOPE_ROWS = 10_000;
const SQLITE_PATH = ".amc/evidence.sqlite";
type Admission = (record: SessionRecord, hasEvents: boolean) => boolean;
interface Snapshot {
  readonly events: readonly EvidenceEvent[];
  readonly records: readonly SessionRecord[];
}
export interface SessionSealLocation {
  readonly workspace: string;
  readonly backend: Backend;
}

interface Scope extends SessionSealLocation {
  /** Supply only after authenticating this complete physical store's ordered events. */
  readonly snapshot?: Snapshot;
  readonly cutover?: Admission;
}

function sameSeal(stored: SessionRecord | null | undefined, record: SessionRecord): boolean {
  return stored?.session_id === record.session_id && stored.ended_ts !== null && stored.ended_ts === record.ended_ts
    && stored.session_final_event_hash === record.session_final_event_hash && stored.session_seal_sig === record.session_seal_sig;
}

/** Reuse trusted lifecycle rows and their authenticated global order for a batch of verdicts. */
export function liveSessionSealCutover(workspace: string, backend: Backend,
  events: readonly EvidenceEvent[], records: readonly SessionRecord[]): Admission {
  const cutover = backend === "postgres"
    ? (_record: SessionRecord, hasEvents: boolean) => hasEvents
    : sessionSealVerification(workspace, backend, events).verifiedLegacyAdmission(records);
  const lifecycle = new Map(records.map(record => [record.session_id, record]));
  const tails = new Map(events.map(event => [event.session_id, event.event_hash]));
  return (record, hasEvents) => sameSeal(lifecycle.get(record.session_id), record)
    && (tails.get(record.session_id) ?? EMPTY_SESSION_SEAL_DIGEST) === record.session_final_event_hash
    && tails.has(record.session_id) === hasEvents && cutover(record, hasEvents);
}

function verifySelectedSqliteSeal(workspace: string, record: SessionRecord, hasEvents: boolean): boolean {
  if (!containedExists(workspace, SQLITE_PATH)) return false;
  for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(workspace, SQLITE_PATH + suffix);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.db.transaction(() => {
      const size = Number(ledger.db.pragma("page_count", { simple: true })) * Number(ledger.db.pragma("page_size", { simple: true }));
      if (!Number.isSafeInteger(size) || size > MAX_SCOPE_BYTES) return false;
      for (const table of ["evidence_events", "sessions"] as const) {
        if (Number(ledger.db.prepare(`SELECT count(*) FROM (SELECT 1 FROM ${table} LIMIT ?)`).pluck().get(MAX_SCOPE_ROWS + 1)) > MAX_SCOPE_ROWS) return false;
      }
      const events = ledger.getAllEvents();
      return verifyStoredSessionEventMetadata(workspace, events).ok
        && liveSessionSealCutover(workspace, "sqlite", events, ledger.getAllSessions())(record, hasEvents);
    })();
  } finally { ledger.close(); }
}

function verifySelectedJsonlSeal(workspace: string, record: SessionRecord): boolean {
  const reader = openHistoryReader(workspace, realpathSync(workspace));
  try {
    if (reader.backend !== "jsonl" || !hasCompleteJsonlRecords(workspace)) return false;
    return withContainedJsonlReads(() => {
      const events = readEventRows(workspace, MAX_SCOPE_BYTES);
      const records = [...readSessionRecords(workspace, MAX_SCOPE_BYTES).values()];
      const checked = verifyStoredSessionEventMetadata(workspace, events).ok;
      const admitted = checked && liveSessionSealCutover(workspace, "jsonl", events, records)(record, true);
      reader.assertUnchanged();
      return admitted;
    });
  } finally { reader.store.close(); }
}

/** Authenticate the seal and enforce the cutover when this physical store has a local mark. */
export function verifyLiveSessionSeal(record: SessionRecord, tailHash: string | undefined, keys: readonly string[], scope: Scope): boolean {
  const { session_id: id, session_final_event_hash: hash, session_seal_sig: signature } = record;
  if (record.ended_ts === null || !hash || !signature || hash !== (tailHash ?? EMPTY_SESSION_SEAL_DIGEST)
    || !verifySessionSealSignature(id, hash, signature, keys, tailHash === undefined)) return false;
  if (decodeSessionSeal(signature)?.version === 2) return true;
  try {
    const { backend, workspace } = scope;
    if (scope.cutover) return scope.cutover(record, tailHash !== undefined);
    if (scope.snapshot) return liveSessionSealCutover(workspace, backend, scope.snapshot.events, scope.snapshot.records)(record, tailHash !== undefined);
    if (backend === "postgres") return tailHash !== undefined;
    const cutover = sessionSealVerification(workspace, backend);
    // A missing mark retains the existing selected-session check. An unreadable mark still fails admission.
    if (cutover.cutoverEventCount === null) return cutover.verifiedLegacyAdmission([])(record, tailHash !== undefined);
    return backend === "sqlite" ? verifySelectedSqliteSeal(workspace, record, tailHash !== undefined)
      : tailHash !== undefined && verifySelectedJsonlSeal(workspace, record);
  } catch {
    // A present checkpoint must authenticate against the physical store.
    return false;
  }
}
