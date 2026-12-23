import { z } from "zod";
import { verifyCurrentPurposeCredentialSignature } from "../keys/purposeCredentialSignature.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../ledger/ledger.js";
import { canonicalize } from "../utils/json.js";
import { listContainedDir, readContained } from "../utils/containedFs.js";
import { readRevokedLeaseIds } from "./leaseStore.js";
import { issuanceRecord, issuedDirectory, issuedFields } from "./leaseIssuance.js";

const receipt = z.strictObject({ record: issuanceRecord, signature: z.string() });

export function issuedLeases(workspace: string) {
  const asOf = Date.now(), records = new Map<string, z.infer<typeof issuedFields>>();
  function add(fields: z.infer<typeof issuedFields>) {
    if (fields.issuedTs <= asOf && fields.expiresTs > asOf) records.set(fields.leaseId, fields);
  }
  let damaged = false;
  for (const file of listContainedDir(workspace, issuedDirectory)) {
    if (!file.endsWith(".json")) continue;
    try {
      const { record, signature } = receipt.parse(JSON.parse(readContained(workspace, issuedDirectory + "/" + file, 64 * 1024).toString()));
      if (record.leaseId + ".json" !== file || !verifyCurrentPurposeCredentialSignature(workspace, "lease",
        Buffer.from(canonicalize(record)), Buffer.from(signature, "base64"))) { damaged = true; continue; }
      add(record);
    } catch { damaged = true; }
  }
  // Older Studio issuances have signed scope metadata. Older CLI issuances have no exhaustive index.
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const older = ledger.db.prepare(`SELECT id, meta_json FROM evidence_events
        WHERE event_type='audit' AND session_id LIKE 'studio-audit-%' AND meta_json LIKE '%CONSOLE_LEASE_ISSUED%'`).all() as {id:string;meta_json:string}[];
      for (const row of older) {
        const meta = JSON.parse(row.meta_json) as Record<string,unknown>;
        const fields = issuedFields.safeParse(meta);
        if (meta.auditType !== "CONSOLE_LEASE_ISSUED" || !fields.success || fields.data.expiresTs <= asOf || records.has(fields.data.leaseId)) continue;
        if (verifyEvidenceEventIntegrity({ledger,eventId:row.id}).ok) add(fields.data);
        else damaged = true;
      }
    } finally { ledger.close(); }
  } catch { damaged = true; }
  const revoked = readRevokedLeaseIds(workspace);
  if (!revoked.ok) throw new Error("Check revoked passes.");
  const leases = Array.from(records.values()).sort((a,b) => b.issuedTs - a.issuedTs).map(({leaseId,agentId,scopes,expiresTs}) =>
    ({leaseId,agentId,scopes,expiresTs,revoked:revoked.ids.has(leaseId)}));
  return { leases, asOf, complete: false, message: "AMC cannot list every older pass.",
    ...(damaged && { warning: "AMC could not check every pass record." }) };
}
