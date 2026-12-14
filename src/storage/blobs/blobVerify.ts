import { join } from "node:path";
import type { EvidenceEvent } from "../../types.js";
import { preparePostgresReferences, visitAlternateReferences } from "./alternateReferences.js";
import { pathExists } from "../../utils/fs.js";
import { openLedger } from "../../ledger/ledger.js";
import { loadBlobMetadata, loadBlobPlaintext, inspectBlobIndex } from "./blobStore.js";
import { matchesBlobIndex } from "./blobIndexContinuity.js";

import type { TrustContext } from "../../trust/trustContext.js";

export interface BlobVerifyOptions {
  trust?: TrustContext;
  decrypt?: boolean;
  verifyLedgerReferences?: boolean;
}

export interface BlobVerifyResult {
  ok: boolean;
  errors: string[];
  checkedBlobRefs: number;
  checkedRows: number;
}

export function verifyBlobStore(
  workspace: string,
  options: BlobVerifyOptions = {}
): BlobVerifyResult {
  const decrypt = options.decrypt ?? true;
  const verifyLedgerRefs = options.verifyLedgerReferences ?? true;
  const errors: string[] = [];
  const chain = inspectBlobIndex(workspace, options.trust);
  const indexed = new Map(chain.rows.map(row => [row.blobId, row]));
  errors.push(...chain.errors);

  let checkedBlobRefs = 0;
  let checkedRows = 0;
  if (verifyLedgerRefs) {
    const check = (event: EvidenceEvent) => {
      if (!event.canonical_payload_path && !event.payload_path && !event.blob_ref) return;
      checkedRows += 1;
      // A rolled-back index and its matching sidecar can still be internally valid.
      // The ledger independently records the id and payload hash the later event needs.
      if (!matchesBlobIndex(event, indexed))
        errors.push(`blob missing from the signed index or changed for event ${event.id}`);
      const payloadPath = event.payload_path;
      if (!payloadPath) return;
      const full = join(workspace, payloadPath);
      if (!pathExists(full)) {
        const meta = (() => {
          try {
            return JSON.parse(event.meta_json) as Record<string, unknown>;
          } catch {
            return {};
          }
        })();
        const pruned = meta.payload_pruned === true || meta.payloadPruned === true || meta.payloadPrunedTs;
        if (!pruned) {
          errors.push(`missing blob file for event ${event.id}: ${payloadPath}`);
        }
        return;
      }
      checkedBlobRefs += 1;
      const metadata = loadBlobMetadata(workspace, payloadPath);
      if (metadata.payloadSha256 !== event.payload_sha256) {
        errors.push(`payload sha mismatch for event ${event.id}`);
      }
      if (decrypt && metadata.encrypted) {
        const decrypted = loadBlobPlaintext(workspace, payloadPath);
        if (decrypted.payloadSha256 !== event.payload_sha256) {
          errors.push(`decrypted payload sha mismatch for event ${event.id}`);
        }
      }
    };
    const ledger = openLedger(workspace);
    try {
      for (const event of ledger.getAllEvents()) check(event);
      try { visitAlternateReferences(workspace, preparePostgresReferences(workspace), check); }
      catch { errors.push("Cannot verify retained JSONL or PostgreSQL session records. Check the stored history and its signed head."); }
    } finally {
      ledger.close();
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedBlobRefs,
    checkedRows
  };
}

