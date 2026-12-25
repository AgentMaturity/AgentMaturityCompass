import { join } from "node:path";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { verifyAhead } from "../keys/algorithmPolicy.js";
import { assertNoRestore } from "../lifecycle/restoreLock.js";
import { assertStorageAdmission } from "../residency/checkEgress.js";
import { pathExists } from "../utils/fs.js";
import { isSha256HexDigest } from "../utils/hash.js";
import { openLedger } from "./ledger.js";

/** The newest rows of a store. More of them would keep Node's four helper threads busy for seconds. */
const MOST_ROWS = 20_000;

/**
 * Whoever reads the records checks the signature of every row first, one after the other. This does the arithmetic on the
 * other cores before that. It gives no verdict and hides none: the check itself runs as always, reads the rows again and
 * refuses what is wrong. A store that cannot be read here is left to that check, which says why. The promise ends with the
 * last signature and never fails; nobody has to wait for it.
 */
export async function beginSignatureChecks(workspace: string): Promise<void> {
  const begun: (Promise<void> | null)[] = [];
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
      if (isSha256HexDigest(hash)) for (const key of keys) begun.push(verifyAhead(Buffer.from(hash, "hex"), key, Buffer.from(signature, "base64")));
  } catch { /* The real check reads the same store and names what is wrong. */ }
  await Promise.all(begun);
}

/** The commands of a person that read all records of the folder. For any other one this does nothing. */
const READS_ALL = /^(?:verify|verify all|status|usage|told|sessions list|session (?:open|rename|away|back|project|delete|find|latest|changes|commit)|agent-loop verify)$/;
export async function signaturesFor(command: string, workspace: string): Promise<void> {
  if (READS_ALL.test(command) && pathExists(join(workspace, ".amc", "evidence.sqlite"))) await beginSignatureChecks(workspace);
}
