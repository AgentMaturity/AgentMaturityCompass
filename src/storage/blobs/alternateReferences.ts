import { readSessionStoreMarker } from "../../persistence/openSessionEventStore.js";
import { visitEventRows } from "../../persistence/jsonl/jsonlEventLog.js";
import { readSignedPostgresHeadForCheck } from "../../persistence/postgres/postgresHead.js";
import { authenticatedPostgresEvents, PostgresSessionEventStore, postgresPublication, readPostgresChainId } from "../../persistence/postgres/postgresSessionEventStore.js";
import type { EvidenceEvent } from "../../types.js";
import { containedExists } from "../../utils/containedFs.js";
import { canonicalize } from "../../utils/json.js";

function unreadable(): never {
  throw new Error("Cannot confirm the PostgreSQL session history against its signed workspace head. Check the selected database and restore the matching records.");
}

function readPostgres(workspace: string) {
  const reader = new PostgresSessionEventStore(workspace, { readOnly: true });
  try { return reader.readChainSnapshot(); } finally { reader.close(); }
}

function backendOf(workspace: string) {
  const backend = readSessionStoreMarker(workspace);
  if (!backend && containedExists(workspace, ".amc/session-store.json")) throw new Error("The session store selection is unreadable.");
  return backend;
}

export type PostgresReferences = ReturnType<typeof preparePostgresReferences>;

/** Query before the local blob lock. A session writer already owns its chain's transaction.
 * A warm writer can skip the scan only while the same verified index is still current. */
export function preparePostgresReferences(workspace: string, previousWriter?: object) {
  const active = postgresPublication(workspace);
  if (!active && backendOf(workspace) !== "postgres") return null;
  const reuse = active !== null && active.token === previousWriter;
  try {
    const chainId = readPostgresChainId(workspace);
    const signed = readSignedPostgresHeadForCheck(workspace);
    if (!chainId || signed.error) return unreadable();
    const snapshot = reuse ? null : active ? active.read() : readPostgres(workspace);
    const rows = snapshot && snapshot.chainId === chainId ? authenticatedPostgresEvents(workspace, snapshot, signed) : null;
    if (!reuse && !rows) return unreadable();
    return { rows, token: active?.token, assertCurrent() {
      if (chainId !== readPostgresChainId(workspace) || canonicalize(signed) !== canonicalize(readSignedPostgresHeadForCheck(workspace)))
        return unreadable();
    } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "POSTGRES_UNAVAILABLE") throw error;
    return unreadable();
  }
}

/** Local I/O only. A concurrent switch or a changed head requires a fresh read outside the lock. */
export function visitAlternateReferences(workspace: string, postgres: PostgresReferences, visit: (event: EvidenceEvent) => void) {
  const backend = backendOf(workspace);
  if (containedExists(workspace, ".amc/jsonl/events.jsonl")) visitEventRows(workspace, visit);
  else if (backend === "jsonl") throw new Error("Cannot check the missing JSONL event log.");
  if (!postgres) {
    if (backend === "postgres") return unreadable();
    return;
  }
  if (!postgres.rows) throw new Error("The blob index changed. Retry with a fresh PostgreSQL snapshot.");
  for (const row of postgres.rows) visit(row);
  postgres.assertCurrent();
}
