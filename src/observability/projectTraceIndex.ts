import { createHash } from "node:crypto";
import type { Command } from "commander";
import type Database from "better-sqlite3";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { openLedger } from "../ledger/ledger.js";
import { canonicalize } from "../utils/json.js";

// projectPrefix consists of a 10-character tag, a 64-character scope digest and one underscore.
// These identical expressions let SQLite use the optional derived index on existing ledgers.
const scopePrefix = "substr(id, 1, 75)";
const projections = "id GLOB 'otlp_proj_*'";
const indexName = "idx_amc_projection_scope_time_v1";
export const receiptWindowSelect = `SELECT rowid AS row_id, * FROM evidence_events
  WHERE ${projections} AND ${scopePrefix} = ? AND id GLOB ? AND ts >= ? AND ts < ? ORDER BY ts, rowid LIMIT ?`;

function receiptDigest(db: Database.Database, indexed: boolean) {
  const source = indexed ? "INDEXED BY " + indexName : "NOT INDEXED";
  const query = `SELECT id, ts, event_hash, payload_sha256 FROM evidence_events ${source}
    WHERE ${projections} ORDER BY ${scopePrefix}, ts, rowid`;
  const hash = createHash("sha256");
  let count = 0;
  for (const row of db.prepare(query).raw().iterate()) {
    hash.update(canonicalize(row) + "\n");
    count++;
  }
  return { count, sha256: hash.digest("hex") };
}

/** Rebuild and compare the derived lookup with the authoritative table in a single writer transaction. */
export function rebuildProjectTraceIndex(workspace: string, sessionFile: string, maxRows: number) {
  const owner = () => {
    const actor = localObservabilityPrincipal(workspace, sessionFile);
    if (!actor.roles.includes("OWNER")) throw new Error("Trace index maintenance requires a workspace owner.");
    return actor.userId;
  };
  const principal = owner();
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 1_000_000)
    throw new Error("Select a ledger budget between 1 and 1000000 rows.");
  const ledger = openLedger(workspace);
  try {
    const db = ledger.db;
    return db
      .transaction(() => {
        if (db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET ?").get(maxRows))
          throw new Error("Ledger exceeds the selected maintenance row budget.");
        const authoritative = receiptDigest(db, false);
        // Dropping and recreating inside this transaction also repairs an obsolete definition under this name.
        db.exec("DROP INDEX IF EXISTS " + indexName);
        db.exec(`CREATE INDEX ${indexName} ON evidence_events(${scopePrefix}, ts) WHERE ${projections}`);
        const rebuilt = receiptDigest(db, true);
        if (authoritative.count !== rebuilt.count || authoritative.sha256 !== rebuilt.sha256)
          throw new Error("Rebuilt index differs from the ledger.");
        if (owner() !== principal) throw new Error("Trace index maintenance identity changed.");
        return { schema: "amc.project-trace-index/v1", index: indexName, maxRows, ...rebuilt };
      })
      .immediate();
  } finally {
    ledger.close();
  }
}

export function registerProjectTraceIndex(metric: Command) {
  metric
    .command("rebuild-index")
    .description("Rebuild the local scoped time index and compare every indexed receipt to the ledger")
    .requiredOption("--session-token-file <path>")
    .requiredOption("--max-ledger-rows <count>")
    .action((options: { sessionTokenFile: string; maxLedgerRows: string }) => {
      console.log(
        JSON.stringify(
          rebuildProjectTraceIndex(process.cwd(), options.sessionTokenFile, Number(options.maxLedgerRows)),
          null,
          2
        )
      );
    });
}
