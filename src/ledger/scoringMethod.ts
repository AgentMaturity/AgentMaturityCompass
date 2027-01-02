import type { Ledger } from "./ledger.js";

/** Index the method carried by this run. The same release supports multiple question sets. */
export function indexScoringMethod(ledger: Ledger, version: string, digest: string, createdTs: number): void {
  ledger.db.prepare("INSERT INTO scoring_method(version, spec_digest, created_ts) VALUES (?, ?, ?) ON CONFLICT(version, spec_digest) DO NOTHING")
    .run(version, digest, createdTs);
}
