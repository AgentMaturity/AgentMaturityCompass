import { getPublicKeyHistory } from "../crypto/keys.js";
import { verifyAhead } from "../keys/algorithmPolicy.js";
import { assertNoRestore } from "../lifecycle/restoreLock.js";
import { assertStorageAdmission } from "../residency/checkEgress.js";
import { isSha256HexDigest } from "../utils/hash.js";
import { openLedger } from "./ledger.js";

/** One new chat needs the answers for the whole store. More than this would keep Node's four helper threads busy for seconds. */
const MOST_ROWS = 20_000;

/**
 * A program that starts for a chat checks the signature of every row before it asks an AI. This begins these checks on the
 * other cores while the program still loads. It gives no verdict and hides none: the check itself runs as always, reads the
 * rows again and refuses what is wrong. A store that cannot be read here is left to that check, which says why.
 */
export function beginSignatureChecks(workspace: string): void {
  try {
    // The same two checks as openLedgerToRead, which may also create or upgrade a store. That is not the task here.
    assertNoRestore(workspace);
    assertStorageAdmission(workspace);
    const ledger = openLedger(workspace, { readonly: true });
    let rows: { event_hash: string; writer_sig: string }[];
    try { rows = ledger.db.prepare("SELECT event_hash, writer_sig FROM evidence_events ORDER BY rowid DESC LIMIT ?").all(MOST_ROWS) as typeof rows; }
    finally { ledger.close(); }
    const keys = getPublicKeyHistory(workspace, "monitor");
    for (const { event_hash: hash, writer_sig: signature } of rows)
      if (isSha256HexDigest(hash)) for (const key of keys) verifyAhead(Buffer.from(hash, "hex"), key, Buffer.from(signature, "base64"));
  } catch { /* The real check reads the same store and names what is wrong. */ }
}
