import type { EvidenceLedgerReader } from "../ledger/ledger.js";
import { EMPTY_SESSION_SEAL_DIGEST } from "../persistence/sessionEventRows.js";
import { verifySessionSealSignature } from "../persistence/sessionRecordVerification.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { SEAL_DOWNGRADE_UNCHECKED, sealDowngradeUnchecked, sessionSealVerification, type SessionSealVerification } from "./sessionSealVerification.js";

type PersistedSeal = Pick<SessionRecord, "session_id" | "session_final_event_hash" | "session_seal_sig">;

export function verifySqliteSessionSeal(record: PersistedSeal, last: string | undefined, keys: readonly string[],
  errors: string[], cutover: SessionSealVerification): boolean {
  const subject = `Session ${oneLineText(record.session_id)}`;
  const hash = record.session_final_event_hash, signature = record.session_seal_sig;
  if (!hash || !signature) { errors.push(`${subject} missing seal`); return false; }
  const before = errors.length;
  if (hash !== (last ?? EMPTY_SESSION_SEAL_DIGEST)) errors.push(`${subject} final hash mismatch`);
  if (!verifySessionSealSignature(record.session_id, hash, signature, keys, last === undefined)) errors.push(`${subject} seal signature invalid`);
  if (errors.length === before) cutover.admit(record, last !== undefined, errors);
  return errors.length === before;
}

/** Cover the selected session's sealed tail and the cutover witness with the existing prefix checks. */
export function selectSqliteSealPrefix(ledger: EvidenceLedgerReader, event: EvidenceEvent & { row_id: number }) {
  const cutover = sessionSealVerification(ledger.workspace, "sqlite");
  const tail = ledger.db.prepare("SELECT rowid AS row_id, event_hash FROM evidence_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(event.session_id) as { row_id: number; event_hash: string } | undefined;
  const position = cutover.cutoverEventCount;
  const markRow = position !== null && position > 0 ? ledger.db.prepare("SELECT rowid AS row_id FROM evidence_events ORDER BY rowid LIMIT 1 OFFSET ?")
    .get(position - 1) as { row_id: number } | undefined : undefined;
  return {
    lastRowId: Math.max(event.row_id, tail?.row_id ?? 0, markRow?.row_id ?? 0),
    verify(prefix: readonly EvidenceEvent[], keys: readonly string[], errors: string[]) {
      const record = ledger.db.prepare("SELECT * FROM sessions WHERE session_id = ? LIMIT 1").get(event.session_id) as SessionRecord | undefined;
      for (const row of prefix) cutover.observe(row);
      const sealedTail = tail && prefix.some(row => row.session_id === event.session_id && row.event_hash === tail.event_hash);
      if (!record || !sealedTail) errors.push(`Session ${oneLineText(event.session_id)} missing seal`);
      else {
        verifySqliteSessionSeal(record, tail.event_hash, keys, errors, cutover);
      }
      const emptyRecords = ledger.db.prepare("SELECT * FROM sessions WHERE session_final_event_hash = ?")
        .all(EMPTY_SESSION_SEAL_DIGEST) as SessionRecord[];
      if (cutover.cutoverEventCount === null && ledger.db.prepare("SELECT 1 FROM sessions WHERE session_seal_sig GLOB 'amc.session-seal/v2:*' LIMIT 1").get()) {
        cutover.observeBoundSealFormat();
      }
      const status = cutover.finish(errors, emptyRecords);
      if (sealDowngradeUnchecked(status)) errors.push(SEAL_DOWNGRADE_UNCHECKED);
      return status;
    }
  };
}
