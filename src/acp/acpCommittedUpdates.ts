import { getPublicKeyHistory, verifyHexDigestAny } from "../crypto/keys.js";
import { evidenceWithOpenedMetadata, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { extractEnvelope, SESSION_GENESIS } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";
import { operationalEvidenceProblems, type OperationalEvidenceOptions } from "../keys/operationalLedgerReader.js";

export const ACP_MAX_SESSION_ROWS = 100_000;
export const ACP_MAX_TURN_UPDATE_BYTES = 32 * 1024 * 1024;

/** Authenticate each newly committed row before projecting it as native output. */
export function validateAcpCommittedTail(workspace: string, sessionId: string, events: readonly EvidenceEvent[], from: number, previousHash: string | null, options: OperationalEvidenceOptions = {}): string | null {
  if (events.length > ACP_MAX_SESSION_ROWS || !Number.isSafeInteger(from) || from > events.length || from < 0) throw new Error("ACP session history exceeds its bound or was truncated.");
  if ((from === 0 && previousHash !== null) || (from > 0 && (previousHash === null || events[from - 1]?.event_hash !== previousHash))) throw new Error("ACP's previously observed session head changed.");
  // Re-admit the observed prefix even when no new row arrived: archived issuers and the global quota remain relevant.
  const delegated = operationalEvidenceProblems(workspace, events, options);
  if (delegated.length) throw new Error(`ACP committed delegation invalid: ${delegated.slice(0, 3).join("; ")}`);
  if (from === events.length) return previousHash;
  const keys = getPublicKeyHistory(workspace, "monitor");
  let previous = from > 0 ? events[from - 1]!.event_hash : SESSION_GENESIS;
  for (let index = from; index < events.length; index += 1) {
    const event = events[index]!;
    if (recomputeEventHash(workspace, event, []) !== event.event_hash || !verifyHexDigestAny(event.event_hash, event.writer_sig, keys)) throw new Error("ACP committed row authentication failed.");
    const envelope = extractEnvelope(evidenceWithOpenedMetadata(workspace, event).meta_json);
    if (event.session_id !== sessionId || !envelope || envelope.sessionId !== sessionId || envelope.seq !== index || envelope.prevSessionEventHash !== previous) throw new Error("ACP session sequence or ownership envelope is invalid.");
    previous = event.event_hash;
  }
  return previous;
}
