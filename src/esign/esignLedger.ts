import { randomUUID } from "node:crypto";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { openUpdateSqliteLedger, readUpdateAuditInSession } from "../lifecycle/updateEvidenceReader.js";
import { timeEvidenceSchema, type TimeEvidence } from "../time/timeEvidence.js";
import { sha256Hex } from "../utils/hash.js";
import { esignatureSha256 } from "./esignRecord.js";
import { esignatureSchema, hexDigestSchema, type Esignature } from "./esignSchemas.js";

/**
 * Each signature is one `audit` row with auditType ESIGNATURE in its own sealed ledger session `esignature-<id>`, the
 * shape DSAR steps use (src/vault/dsarWorkflowRecords.ts). Each failed password re-entry is an ESIGN_REAUTH_FAILED row
 * (user id and reason code, never the secret). Rows are metadata-only, so they are read back with the verified reader
 * the update journal uses.
 */
const SIGNATURE_AUDIT = "ESIGNATURE";
const REAUTH_FAILED_AUDIT = "ESIGN_REAUTH_FAILED";
const AGENT = "@workspace";
const BINARY = "amc-esign";
const SESSION_PREFIX = "esignature-";

export const esignSessionId = (signatureId: string): string => `${SESSION_PREFIX}${signatureId}`;

function appendSealedAudit(workspace: string, sessionId: string, meta: Record<string, unknown>): { eventId: string; eventHash: string } {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Electronic signatures require signed evidence; unset AMC_NO_SIGN.");
  const ledger = openLedger(workspace);
  try {
    return runImmediateTransaction(ledger.db, () => {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: BINARY, binarySha256: sha256Hex(BINARY) });
      const entry = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit",
        meta: { ...meta, agentId: AGENT, source: "ops", trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
      return { eventId: entry.id, eventHash: entry.eventHash };
    });
  } finally {
    ledger.close();
  }
}

export function appendEsignatureRow(workspace: string, record: Esignature, time: TimeEvidence): { eventId: string; eventHash: string } {
  const parsed = esignatureSchema.parse(record);
  return appendSealedAudit(workspace, esignSessionId(parsed.signatureId), {
    auditType: SIGNATURE_AUDIT, subjectId: parsed.recordDigest, esignVersion: 1, esignature: parsed,
    recordSha256: esignatureSha256(parsed), time: timeEvidenceSchema.parse(time)
  });
}

export type ReauthFailureReason = "invalid-credentials" | "user-mismatch" | "user-revoked" | "no-password";

export function appendReauthFailure(workspace: string, input: { userId: string; reason: ReauthFailureReason; attempt: number; recordDigest: string }): void {
  appendSealedAudit(workspace, `esign-reauth-failed-${randomUUID()}`, {
    auditType: REAUTH_FAILED_AUDIT, subjectId: input.recordDigest, userId: input.userId, reason: input.reason, attempt: input.attempt
  });
}

export interface EsignatureRow {
  record: Esignature;
  recordSha256: string;
  time: TimeEvidence;
  sessionId: string;
  eventId: string;
  eventHash: string;
  /** The stored row itself (hash pre-image, writer signature), so an inspector can recompute it without AMC. */
  row: Record<string, unknown>;
}

/** The verified, sealed row of one signature; throws when it is missing, unsealed, edited or malformed. */
export function readEsignatureRow(workspace: string, signatureId: string): EsignatureRow {
  const sessionId = esignSessionId(signatureId);
  const { row, meta } = readUpdateAuditInSession(workspace, sessionId, SIGNATURE_AUDIT, AGENT);
  return {
    record: esignatureSchema.parse(meta.esignature),
    recordSha256: hexDigestSchema.parse(meta.recordSha256),
    time: timeEvidenceSchema.parse(meta.time),
    sessionId, eventId: row.id, eventHash: row.event_hash, row: { ...row }
  };
}

/** Every signature id with a ledger session, in id order; empty when the workspace has no ledger. */
export function listEsignatureIds(workspace: string): string[] {
  const ledger = openUpdateSqliteLedger(workspace);
  if (ledger === null) return [];
  try {
    const ids = ledger.db.prepare("SELECT session_id FROM sessions WHERE session_id >= ? AND session_id < ? ORDER BY session_id")
      .pluck().all(SESSION_PREFIX, `${SESSION_PREFIX.slice(0, -1)}.`) as string[];
    return ids.map(id => id.slice(SESSION_PREFIX.length)).filter(id => /^esig_[a-f0-9]{32}$/.test(id));
  } finally {
    ledger.close();
  }
}
