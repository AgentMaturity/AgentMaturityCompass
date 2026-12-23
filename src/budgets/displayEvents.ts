import { realpathSync } from "node:fs";
import { openLedger } from "../ledger/ledger.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { openHistoryReader } from "../session/sessionHistoryReader.js";
import type { EvidenceEvent } from "../types.js";
import { readBudgetEvents } from "./nativeBudgetUsage.js";

/** Use the selected history and existing operations ledger without initializing either on a display read. */
export function readDisplayEvents(workspace: string): EvidenceEvent[] {
  const ledger = openLedger(workspace, { readonly: true, existingOnly: true });
  try {
    // The local history reader handles SQLite and JSONL. The budget reader also supports Postgres.
    if (readSessionStoreMarker(workspace) !== "postgres") {
      const reader = openHistoryReader(workspace, realpathSync(workspace));
      reader.store.close();
    }
    return readBudgetEvents(workspace, ledger);
  } finally { ledger.close(); }
}
