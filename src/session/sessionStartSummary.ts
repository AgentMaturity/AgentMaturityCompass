/**
 * What a session start's authentication pass accumulated up to its verified mark (sessionStartMark.ts), kept beside
 * this machine's high-water store: each SQLite stream's row count and last hash, and for a provider-bound ledger-row
 * key the operational carry (delegation use sequences seen) and the delegations known then. The file is named by the
 * digest of its bytes, and the high-water store holds that digest at the marked row count, so an altered, missing or
 * unreadable summary takes the full check.
 */
import { dirname } from "node:path";
import { z } from "zod";
import { highWaterPath } from "../keys/highWater.js";
import { operationalCarryOf } from "../keys/operationalLedgerWindow.js";
import type { OperationalCarry } from "../keys/operationalDelegation.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import type { Ledger } from "../ledger/ledger.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const position = z.strictObject({ count: z.number().int().nonnegative().safe(), head: z.string().min(1).max(128) });
const summarySchema = z.strictObject({
  v: z.literal(1),
  streams: z.strictObject({ evidence: position, outcome: position }),
  operational: z.strictObject({
    carry: z.strictObject({
      streams: z.strictObject({ "sqlite-evidence": position, "jsonl-evidence": position, "sqlite-outcome": position }),
      used: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.array(z.number().int().positive().safe()))
    }),
    grants: z.array(z.string().regex(/^[0-9a-f]{64}$/))
  }).nullable()
});
export interface StartSummary {
  readonly v: 1;
  readonly streams: z.infer<typeof summarySchema>["streams"];
  readonly operational: { readonly carry: OperationalCarry; readonly grants: readonly string[] } | null;
}

const DIR = "session-start";

/** The summary a full pass over this snapshot reaches. A function of the rows (and the delegation chain they were written under). */
export function startSummaryOf(workspace: string, ledger: Ledger): StartSummary {
  const db = ledger.db;
  const last = (table: "evidence_events" | "outcome_events", genesis: string) => {
    if (!hasTable(db, table)) return { count: 0, head: genesis };
    const head = db.prepare(`SELECT event_hash FROM ${table} ORDER BY rowid DESC LIMIT 1`).pluck().get() as string | undefined;
    return { count: db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number, head: head ?? genesis };
  };
  return { v: 1, streams: { evidence: last("evidence_events", "GENESIS"), outcome: last("outcome_events", "GENESIS_OUTCOME") },
    operational: operationalCarryOf(workspace, ledger) };
}

/** Writes the summary and returns its digest. Throws when it cannot be written; the caller then records no mark. */
export function saveStartSummary(summary: StartSummary): string {
  const bytes = canonicalize(summary), digest = sha256Hex(bytes), root = dirname(highWaterPath());
  ensureContainedDir(root, DIR);
  writeContained(root, `${DIR}/${digest}.json`, bytes, 0o600);
  return digest;
}

/** The summary with this digest, or null when it is missing, altered or does not parse. */
export function loadStartSummary(digest: string): StartSummary | null {
  if (!/^[0-9a-f]{64}$/.test(digest)) return null;
  try {
    const bytes = readContainedOrNull(dirname(highWaterPath()), `${DIR}/${digest}.json`, 16 * 1024 * 1024);
    if (bytes === null || sha256Hex(bytes) !== digest) return null;
    const parsed = summarySchema.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data as StartSummary : null;
  } catch { return null; }
}
