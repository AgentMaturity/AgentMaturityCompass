import { join } from "node:path";
import { pathExists } from "../utils/fs.js";
import { neverClosedSessions } from "./interruptedSessions.js";
import { openLedger } from "./ledger.js";

/** Whether a program left a part of this folder's record open. False also for a record that AMC cannot read: `amc verify` says that. */
export function hasNeverClosedPart(workspace: string): boolean {
  if (!pathExists(join(workspace, ".amc", "evidence.sqlite"))) return false;
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try { return neverClosedSessions(ledger, Date.now()).length > 0; } finally { ledger.close(); }
  } catch { return false; }
}
