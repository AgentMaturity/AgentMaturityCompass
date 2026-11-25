import { realpathSync } from "node:fs";
import { z } from "zod";
import { checkHighWater } from "../keys/highWater.js";
import { openUpdateSqliteLedger, readUpdateAuditInSession } from "../lifecycle/updateEvidenceReader.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export const SESSION_QUARANTINE_AUDIT = "SESSION_ORPHAN_DISPOSITION";
const PREFIX = "session-orphan-disposition-";
const MAX_ENTRIES = 10_000;

export const quarantineStatement = z.strictObject({
  schema: z.literal("amc.session-orphan-disposition/v1"),
  workspace: z.string().regex(/^[a-f0-9]{64}$/),
  backend: z.enum(["sqlite", "jsonl"]),
  sequence: z.number().int().positive().safe(),
  sessionId: z.string().min(1),
  action: z.enum(["quarantine", "unquarantine"]),
  reasonCode: z.enum(["missing-lifecycle", "missing-open", "missing-seal", "empty-start", "legacy-empty-seal"]),
  reason: z.string().min(1).max(256),
  snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
  at: z.number().int().nonnegative().safe(),
  actor: z.strictObject({ user: z.string().min(1), host: z.string().min(1), how: z.literal("terminal-no-sign-in") })
});
export type SessionQuarantineStatement = z.infer<typeof quarantineStatement>;
type Backend = SessionQuarantineStatement["backend"];

export function quarantineJournalIdentity(workspace: string, backend: Backend) {
  const workspaceDigest = sha256Hex(realpathSync(workspace));
  return { workspaceDigest, key: `session-orphan-disposition:${backend}:${workspaceDigest}` };
}

export function quarantineJournalSessionId(sequence: number): string {
  return PREFIX + String(sequence).padStart(16, "0");
}

function journalIds(workspace: string): string[] {
  const ledger = openUpdateSqliteLedger(workspace);
  if (!ledger) return [];
  try {
    const upper = PREFIX.slice(0, -1) + ".";
    return ledger.db.prepare(`SELECT session_id FROM sessions WHERE session_id >= ? AND session_id < ?
      UNION SELECT session_id FROM evidence_events WHERE session_id >= ? AND session_id < ?
      ORDER BY session_id LIMIT ?`).pluck().all(PREFIX, upper, PREFIX, upper, MAX_ENTRIES + 1) as string[];
  } finally { ledger.close(); }
}

export function readSessionQuarantineJournal(workspace: string, backend: Backend) {
  const { key, workspaceDigest } = quarantineJournalIdentity(workspace, backend);
  const latest = new Map<string, SessionQuarantineStatement>();
  const warnings: string[] = [];
  let sequence = 0, head = sha256Hex("");
  let rollbackChecked = false;
  try {
    const ids = journalIds(workspace);
    if (ids.length > MAX_ENTRIES) throw new Error("The disposition journal exceeds its read limit.");
    for (const id of ids) {
      const number = ++sequence;
      if (id !== quarantineJournalSessionId(number)) throw new Error("The disposition journal has a missing entry.");
      const { meta } = readUpdateAuditInSession(workspace, id, SESSION_QUARANTINE_AUDIT, "@workspace");
      const body = quarantineStatement.parse(meta.disposition);
      const bytes = Buffer.from(canonicalize(body));
      if (body.backend !== backend || body.workspace !== workspaceDigest || body.sequence !== number
        || meta.sequence !== number || typeof meta.ownerSignature !== "string" || Buffer.byteLength(meta.ownerSignature) > 32_768
        || !verifyAuditorSignatureBytes(workspace, "REPAIR_RECEIPT", bytes, Buffer.from(meta.ownerSignature)).valid) {
        throw new Error("The disposition record failed its workspace, identity or owner signature check.");
      }
      head = sha256Hex(bytes);
      latest.set(body.sessionId, body);
    }
    rollbackChecked = checkHighWater(key, sequence, head)?.sequence === sequence;
  } catch (error) {
    // No earlier quarantine can take effect after a missing, changed or unverifiable later entry.
    latest.clear();
    const rollback = error instanceof Error && /^(ROLLBACK_DETECTED|FORK_DETECTED):/.test(error.message);
    warnings.push(rollback ? "The quarantine journal is older than or differs from the head this machine recorded."
      : "A quarantine record could not be authenticated. Quarantine records were ignored.");
  }
  return { latest, warnings, sequence, head, rollbackChecked };
}
