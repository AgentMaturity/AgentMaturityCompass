import { randomUUID } from "node:crypto";
import { openLedger } from "../../ledger/ledger.js";
import { sha256Hex } from "../../utils/hash.js";

/**
 * HP-26: a person-run command's evidence (signing the hosts file, a one-off delegation, a cross-vendor review) as one
 * sealed ledger session of audit rows, the way other person-run signing commands record theirs. Rows are appended as
 * they happen, so a row describing a step is written before the step's effect; `close` seals the session.
 */
export interface AuditLog {
  append(meta: Readonly<Record<string, unknown>> & { readonly auditType: string }): void;
  close(): void;
}

export function openAuditLog(workspace: string, binary: string): AuditLog {
  const ledger = openLedger(workspace);
  const sessionId = `${binary}-${randomUUID()}`;
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: binary, binarySha256: sha256Hex(binary) });
  } catch (error) { ledger.close(); throw error; }
  let closed = false;
  return {
    append(meta) {
      const row = { severity: "LOW", trustTier: "OBSERVED", ...meta };
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: JSON.stringify({ ...row, ts: Date.now() }), payloadExt: "json", inline: true, meta: row });
    },
    close() {
      if (closed) return;
      closed = true;
      try { ledger.sealSession(sessionId); } finally { ledger.close(); }
    }
  };
}
