import { verifyHexDigestAny } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys, type OperationalEvidenceOptions } from "../keys/operationalLedgerReader.js";
import { hasSealedMetadata, isEncryptedField, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import type { EvidenceLedgerReader } from "../ledger/ledger.js";
import type { EvidenceEvent } from "../types.js";

/** Attests the row key and covered bytes. It cannot identify the component that chose the labels. */
export type WriterSignatureVerdict = "verified" | "unsigned" | "content-changed" | "unverifiable-here"
  | "key-not-admitted" | "delegation-unverified" | "keys-unavailable" | "not-checked";

function unreadable(row: EvidenceEvent): WriterSignatureVerdict {
  try {
    if (hasSealedMetadata(row.meta_json) || isEncryptedField(row.payload_inline) || isEncryptedField(row.canonical_payload_inline)) {
      return "unverifiable-here";
    }
  } catch { /* A malformed preimage still cannot count. */ }
  return "content-changed";
}

/** One authority snapshot per assessment. Always pass original stored rows, before opening metadata. */
export function createWriterSignatureVerifier(workspace: string, ledger: EvidenceLedgerReader, localReadOnly: boolean,
  trust?: OperationalEvidenceOptions["trust"]): (row: EvidenceEvent) => WriterSignatureVerdict {
  let authority: ReturnType<typeof createOperationalEvidenceVerifier> | null;
  let keys: string[];
  try {
    authority = boundProviderKey(workspace, "ledger-row") === null ? null
      : createOperationalEvidenceVerifier(workspace, trust ? { ledger, trust } : { ledger });
    keys = authority ? [] : legacyLedgerRowKeys(workspace);
  } catch {
    return () => "keys-unavailable";
  }
  return row => {
    if (row.writer_sig === "unsigned") return "unsigned";
    try {
      const errors: string[] = [];
      if (recomputeEventHash(workspace, row, errors, localReadOnly) !== row.event_hash || errors.length) return unreadable(row);
    } catch { return unreadable(row); }
    try {
      if (authority) return authority([row]).length === 0 ? "verified" : "delegation-unverified";
      return verifyHexDigestAny(row.event_hash, row.writer_sig, keys) ? "verified" : "key-not-admitted";
    } catch { return authority ? "delegation-unverified" : "key-not-admitted"; }
  };
}
