import { eventMeta } from "../claims/evidenceProvenance.js";
import { RECEIPT_AUTHORITY_META } from "../keys/receiptAuthority.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { verifyEvidencePayload } from "../ledger/retentionVerification.js";
import { buildRetentionProofIndex, type RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { verifyReceipt } from "../receipts/receipt.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";

function receiptMatches(row: EvidenceEvent, workspace: string): boolean {
  const meta = eventMeta(row);
  if (RECEIPT_AUTHORITY_META in meta) return false; // A delegated receipt needs its full authority epoch.
  if (meta.receipt === undefined) return meta.receipt_id === undefined && meta.receipt_sha256 === undefined;
  if (typeof meta.receipt !== "string" || meta.receipt.length === 0 || sha256Hex(meta.receipt) !== meta.receipt_sha256) return false;
  const { ok, payload } = verifyReceipt(meta.receipt, getPurposeKeyHistory(workspace, "receipt"));
  const bodySha = typeof meta.bodySha256 === "string" && meta.bodySha256.length === 64 ? meta.bodySha256 : row.payload_sha256;
  return ok && payload !== null && payload.event_hash === row.event_hash && payload.session_id === row.session_id &&
    payload.receipt_id === meta.receipt_id && payload.body_sha256 === bodySha && payload.ts === row.ts;
}

/** Verify the bytes behind selected operations rows after their local signatures have been checked. */
export function validationOperationsVerifier(workspace: string): (rows: readonly EvidenceEvent[]) => boolean {
  let retention: RetentionProofIndex | undefined;
  return rows => rows.every(row => {
    const retained = row.archived === 1 || row.payload_pruned === 1;
    if (retained) {
      retention ??= buildRetentionProofIndex(workspace);
      if (!retention.ok) return false;
    }
    const problems: string[] = [], unavailable: string[] = [];
    verifyEvidencePayload(row, workspace, problems, undefined, retention, unavailable);
    return !problems.length && !unavailable.length && receiptMatches(row, workspace);
  });
}
