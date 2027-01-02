import { existsSync } from "node:fs";
import { join } from "node:path";
import { assertNoRestore } from "../lifecycle/restoreLock.js";
import { assertStorageAdmission } from "../residency/checkEgress.js";
import { openLedger, type Ledger } from "./ledger.js";
import { schemaIsCurrent } from "./ledgerSchema.js";

/**
 * The evidence store for a check that only reads. A writer places and removes a lock file, and any write ends the
 * reuse of a check pass (src/utils/checkPass.ts), so a check that opened a writer made every gate around it read
 * everything again. The two checks a writer makes first still run. Only a store that is missing or older than this
 * AMC is opened by a writer, because only a writer creates and upgrades it.
 */
export function openLedgerToRead(workspace: string): Ledger {
  assertNoRestore(workspace);
  assertStorageAdmission(workspace);
  if (existsSync(join(workspace, ".amc", "evidence.sqlite"))) {
    const reader = openLedger(workspace, { readonly: true });
    let current = false;
    try { current = schemaIsCurrent(reader.db); } finally { if (!current) reader.close(); }
    if (current) return reader;
  }
  return openLedger(workspace);
}
