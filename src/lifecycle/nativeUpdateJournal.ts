import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { sha256Hex } from "../utils/hash.js";
import { openUpdateSqliteLedger, readUpdateAuditInSession } from "./updateEvidenceReader.js";

const BINARY = "amc-native-update";
const POLICY_STREAM = "UPDATE_POLICY_INSTALLATION";
const GRANT_STREAM = "UPDATE_VERSION_AUTHORIZATION";
export const UPDATE_POLICY_STREAM = { auditType: POLICY_STREAM, agentId: "@workspace", prefix: "native-update-policy-" };

export function updateGrantStream(agentId: string) {
  return { auditType: GRANT_STREAM, agentId, prefix: `native-update-grant-${sha256Hex(agentId)}-` };
}

type Stream = typeof UPDATE_POLICY_STREAM;

export function findNativeUpdateJournalHead(workspace: string, { prefix }: Stream): string | null {
  const ledger = openUpdateSqliteLedger(workspace);
  if (ledger === null) return null;
  try {
    // Both indexes carry the sequence independently from metadata. Losing either half still exposes the head.
    const upper = `${prefix.slice(0, -1)}.`;
    return ledger.db.transaction(() => {
      const session = ledger.db.prepare("SELECT session_id FROM sessions WHERE session_id >= ? AND session_id < ? ORDER BY session_id DESC LIMIT 1")
        .pluck().get(prefix, upper) as string | undefined;
      const event = ledger.db.prepare("SELECT session_id FROM evidence_events INDEXED BY idx_events_session_ts WHERE session_id >= ? AND session_id < ? ORDER BY session_id DESC LIMIT 1")
        .pluck().get(prefix, upper) as string | undefined;
      return [session ?? "", event ?? ""].sort().at(-1) || null;
    })();
  } finally {
    ledger.close();
  }
}

export function readNativeUpdateJournal(workspace: string, stream: Stream) {
  const sessionId = findNativeUpdateJournalHead(workspace, stream);
  if (sessionId === null) return null;
  const suffix = sessionId.slice(stream.prefix.length);
  const sequence = Number(suffix);
  if (!/^\d{16}$/.test(suffix) || !Number.isSafeInteger(sequence) || sequence < 1) throw new Error("The native update journal sequence is invalid.");
  const entry = readUpdateAuditInSession(workspace, sessionId, stream.auditType, stream.agentId);
  if (entry.meta.sequence !== sequence) throw new Error("The native update journal sequence does not match its signed row.");
  return { ...entry, sequence };
}

/** Caller owns the workspace config-pair lock and has verified the previous journal entry. */
export function appendNativeUpdateJournal(workspace: string, stream: Stream, sequence: number, payload: Record<string, unknown>, beforeCommit?: () => void): void {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Native update authority requires signed evidence.");
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error("The native update journal sequence is invalid.");
  const sessionId = `${stream.prefix}${String(sequence).padStart(16, "0")}`;
  const ledger = openLedger(workspace);
  try {
    runImmediateTransaction(ledger.db, () => {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: BINARY, binarySha256: sha256Hex(BINARY) });
      const body = { ...payload, auditType: stream.auditType, agentId: stream.agentId, sequence, ts: Date.now() };
      // All authority is in the signed header, which survives routine detached-payload retention.
      ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", ts: body.ts,
        meta: { ...body, trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
      beforeCommit?.();
    });
  } finally {
    ledger.close();
  }
}
