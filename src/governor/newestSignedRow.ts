import { legacyLedgerRowKeys, operationalEvidenceProblems } from "../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";

/** The newest row of one kind in the signed records, for one agent when it is named, or null. Throws when the row does not verify. */
export function newestSignedRow(workspace: string, auditType: string, agentId?: string): EvidenceEvent | null {
  return newestSignedRows(workspace, [auditType], 1, agentId)[0] ?? null;
}

/** The newest rows of these kinds, the newest first. Throws when one of them does not verify. */
export function newestSignedRows(workspace: string, auditTypes: readonly string[], limit: number, agentId?: string): EvidenceEvent[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare(`SELECT * FROM evidence_events WHERE event_type = 'audit' AND json_valid(meta_json) AND json_extract(meta_json, '$.auditType') IN (${auditTypes.map(() => "?").join(", ")})
      ${agentId === undefined ? "" : "AND json_extract(meta_json, '$.agentId') = ?"} ORDER BY rowid DESC LIMIT ?`).all(...auditTypes, ...(agentId === undefined ? [] : [agentId]), limit) as EvidenceEvent[];
    if (rows.length === 0) return [];
    const problems = operationalEvidenceProblems(workspace, rows, { ledger, trust: workspaceSelfTrust(workspace) });
    for (const row of rows) verifyRowIntegrity(legacyLedgerRowKeys(workspace), row, problems, workspace);
    if (problems.length > 0) throw new Error(`The newest ${auditTypes.join(" or ")} row does not verify: ${problems.join("; ")}`);
    return rows.map((row) => evidenceWithOpenedMetadata(workspace, row));
  } finally { ledger.close(); }
}
