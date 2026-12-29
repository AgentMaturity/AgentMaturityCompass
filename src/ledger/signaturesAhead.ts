import { join } from "node:path";
import { getPublicKeyHistory, getPublicKeyPem } from "../crypto/keys.js";
import { verifyAhead } from "../keys/algorithmPolicy.js";
import { assertNoRestore } from "../lifecycle/restoreLock.js";
import { EMPTY_SESSION_SEAL_DIGEST } from "../persistence/sessionEventRows.js";
import { assertStorageAdmission } from "../residency/checkEgress.js";
import { decodeSessionSeal, sessionSealDigest } from "../trust/sessionSealFormat.js";
import { pathExists } from "../utils/fs.js";
import { isSha256HexDigest } from "../utils/hash.js";
import { openLedger } from "./ledger.js";

// Covers a history of 60,000 rows, even with one seal per row. Limit queued jobs and work across key rotations too.
const MOST_ROWS = 65_536, MOST_CHECKS = 2 * MOST_ROWS, BATCH = 2_048;
const SMALL_STORE = 256;

/**
 * Whoever reads the records checks the signature of every row first, one after the other. This does the arithmetic on the
 * other cores before that. It gives no verdict and hides none: the check itself runs as always, reads the rows again and
 * refuses what is wrong. A store that cannot be read here is left to that check, which says why. The promise ends with the
 * last signature and never fails. Callers can overlap it with other work before admission.
 */
export async function beginSignatureChecks(workspace: string, largeOnly = false): Promise<void> {
  try {
    // The same two checks as openLedgerToRead, which may also create or upgrade a store. That is not the task here.
    assertNoRestore(workspace);
    assertStorageAdmission(workspace);
    const ledger = openLedger(workspace, { readonly: true });
    let rows: { event_hash: string; writer_sig: string }[];
    let seals: { session_id: string; session_final_event_hash: string; session_seal_sig: string }[];
    try {
      // On a small store leave the work to the ordinary check, with no wait for helper threads.
      if (largeOnly && !ledger.db.prepare("SELECT 1 FROM evidence_events WHERE rowid >= ? LIMIT 1").get(SMALL_STORE)) return;
      rows = ledger.db.prepare("SELECT event_hash, writer_sig FROM evidence_events ORDER BY rowid DESC LIMIT ?").all(MOST_ROWS) as typeof rows;
      seals = ledger.db.prepare(`SELECT session_id, session_final_event_hash, session_seal_sig FROM sessions
        WHERE session_seal_sig IS NOT NULL ORDER BY rowid DESC LIMIT ?`).all(MOST_ROWS) as typeof seals;
    } finally { ledger.close(); }
    // Only predict the signature inputs. The verifier determines the actual tail and checks the seal's version and scope.
    for (const { session_id: id, session_final_event_hash: hash, session_seal_sig: value } of seals) {
      const seal = decodeSessionSeal(value);
      if (!seal || !id || !isSha256HexDigest(hash)) continue;
      const digest = seal.version === 1 ? hash : sessionSealDigest(id, hash === EMPTY_SESSION_SEAL_DIGEST ? null : hash);
      rows.push({ event_hash: digest, writer_sig: seal.signature });
    }
    // On a rotated store spend the bounded work on the current key first.
    const keys = new Set([getPublicKeyPem(workspace, "monitor"), ...getPublicKeyHistory(workspace, "monitor")]);
    let tried = 0, begun: Promise<void>[] = [];
    for (const key of keys) for (const { event_hash: hash, writer_sig: signature } of rows) {
      if (tried++ >= MOST_CHECKS) { await Promise.all(begun); return; }
      if (!isSha256HexDigest(hash)) continue;
      const pending = verifyAhead(Buffer.from(hash, "hex"), key, Buffer.from(signature, "base64"));
      if (pending !== null) begun.push(pending);
      if (begun.length === BATCH) { await Promise.all(begun); begun = []; }
    }
    await Promise.all(begun);
  } catch { /* The real check reads the same store and names what is wrong. */ }
}

/** The commands of a person that read all records of the folder. For any other one this does nothing. */
const READS_ALL = /^(?:verify|verify all|status|usage|told|sessions list|session (?:open|rename|away|back|project|delete|find|latest|changes|commit)|agent-loop verify)$/;
// Chat runs agent-loop in a child for every question. Ask starts its own work while opening the folder.
const ASKS_AI = new Set(["agent-loop run", "review", "native-schedule run-due", "native-schedule watch", "audit monitoring shadow run",
  "eval suite run", "eval suite calibrate", "eval cross-review", "experiment run", "experiment-architecture", "evolve run", "evolve meta",
  "assurance run", "assurance pilot", "prompt pack stage preview", "wire"]);
export async function signaturesFor(command: string, workspace: string): Promise<void> {
  const asks = ASKS_AI.has(command);
  if ((asks || READS_ALL.test(command)) && pathExists(join(workspace, ".amc", "evidence.sqlite"))) await beginSignatureChecks(workspace, asks);
}
