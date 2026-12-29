import { resolve } from "node:path";
import type { Ledger } from "./ledger.js";

// A process-local hint for an extra read only. Every admission still checks its own snapshot under the write lock.
const checked = new Map<string, number>();
const MAX_STORES = 256;
const MAX_NEW_ROWS = 256;

export function noteCheckedRows(ledger: Ledger, count: number): void {
  const store = resolve(ledger.db.name);
  if (checked.size >= MAX_STORES && !checked.has(store)) checked.delete(checked.keys().next().value!);
  checked.set(store, count);
}

/** A few new rows are cheaper to check once. A gap in the row ids can only cause an extra pass. */
export function worthCheckingBeforeLock(ledger: Ledger): boolean {
  if (ledger.db.inTransaction) return false;
  const last = ledger.db.prepare("SELECT max(rowid) FROM evidence_events").pluck().get() as number | null;
  return last !== null && last > (checked.get(resolve(ledger.db.name)) ?? 0) + MAX_NEW_ROWS;
}
