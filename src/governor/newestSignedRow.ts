import { legacyLedgerRowKeys, operationalEvidenceProblems } from "../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";

/** The newest row of one kind in the signed records, for one agent when it is named, or null. Throws when the row does not verify. */
export function newestSignedRow(workspace: string, auditType: string, agentId?: string): EvidenceEvent | null {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const row = ledger.db.prepare(`SELECT * FROM evidence_events WHERE event_type = 'audit' AND json_valid(meta_json) AND json_extract(meta_json, '$.auditType') = ?
      ${agentId === undefined ? "" : "AND json_extract(meta_json, '$.agentId') = ?"} ORDER BY rowid DESC LIMIT 1`).get(auditType, ...(agentId === undefined ? [] : [agentId])) as EvidenceEvent | undefined;
    if (row === undefined) return null;
    const problems = operationalEvidenceProblems(workspace, [row], { ledger, trust: workspaceSelfTrust(workspace) });
    verifyRowIntegrity(legacyLedgerRowKeys(workspace), row, problems, workspace);
    if (problems.length > 0) throw new Error(`The newest ${auditType} row does not verify: ${problems.join("; ")}`);
    return evidenceWithOpenedMetadata(workspace, row);
  } finally { ledger.close(); }
}
