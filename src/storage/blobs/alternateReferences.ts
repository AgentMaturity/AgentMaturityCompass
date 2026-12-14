import { readSessionStoreMarker } from "../../persistence/openSessionEventStore.js";
import { visitEventRows } from "../../persistence/jsonl/jsonlEventLog.js";
import { PostgresSessionEventStore, postgresPublicationRows } from "../../persistence/postgres/postgresSessionEventStore.js";
import type { EvidenceEvent } from "../../types.js";
import { containedExists } from "../../utils/containedFs.js";

/** The workspace ledger and the selected session store can both refer to blobs.
 * Read the retained session rows without starting a writer or creating a chain. */
export function visitAlternateReferences(workspace: string, visit: (event: EvidenceEvent) => void) {
  const backend = readSessionStoreMarker(workspace);
  if (containedExists(workspace, ".amc/jsonl/events.jsonl")) visitEventRows(workspace, visit);
  else if (backend === "jsonl") throw new Error("Cannot check the missing JSONL event log.");
  const current = postgresPublicationRows(workspace);
  if (current) {
    for (const row of current) visit(row);
    return;
  }
  if (backend !== "postgres") return;
  const reader = new PostgresSessionEventStore(workspace, { readOnly: true });
  try {
    const snapshot = reader.readChainSnapshot();
    if (!snapshot) throw new Error("Cannot check the missing PostgreSQL chain.");
    for (const entry of snapshot.events) visit(entry.event);
  } finally { reader.close(); }
}
