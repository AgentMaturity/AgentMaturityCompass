/**
 * SR-I1: signed evidence that forbids `amc verify --repair` from sealing a missing seal (LIVE-INTEGRITY-05).
 *
 * A writer without the monitor key can delete a sealed session's newest rows, when they end the ledger, and erase its
 * seal; the session then reads exactly like a crashed one. No signed row can tell the two apart (a row that witnessed the
 * seal comes after it and is deleted with it), so the only evidence is a signed ledger checkpoint (time/checkpoint.ts):
 * it commits to the head row. A session that started at or before the latest checkpoint's head is not sealed: the
 * checkpoint shows the ledger moved past it while it stood unsealed or sealed, and nothing says which. A ledger that no
 * longer holds that head lost rows signed before it. A timestamped checkpoint also leaves a signed `time/checkpoint` row,
 * so a row naming a checkpoint the files no longer hold shows checkpoint files were deleted. Checkpoints that do not
 * verify refuse every seal (fail closed). Without checkpoints nothing is refused here; the plan states the limit and the
 * operator confirms by typing.
 */
import type Database from "better-sqlite3";
import { readCheckpointChain } from "../time/checkpoint.js";
import { workspaceSelfTrust, type TrustContext } from "../trust/trustContext.js";
import type { Ledger } from "./ledger.js";

/** Where the ledger holds an event: its one-based position, its rowid, and how many events the ledger holds. */
export interface LedgerHeadPosition { rowid: number; position: number; total: number }

/** Null when the ledger does not hold an event with this hash. Rows are never deleted by AMC, so position is a count. */
export function ledgerHeadPosition(db: Database.Database, eventHash: string): LedgerHeadPosition | null {
  const row = db.prepare(`SELECT h.rowid AS rowid, (SELECT COUNT(*) FROM evidence_events WHERE rowid <= h.rowid) AS position,
    (SELECT COUNT(*) FROM evidence_events) AS total FROM evidence_events h WHERE h.event_hash = ?`).get(eventHash) as LedgerHeadPosition | undefined;
  return row ?? null;
}

/**
 * The ledger compared with its own signed checkpoints. `unverifiable` is the reader's error when the checkpoint files do
 * not verify under `trust` (then nothing else is compared); `problems` are contradictions between verified checkpoint
 * files and the ledger; `newest` is the newest checkpoint and where the ledger holds its head.
 */
export interface CheckpointComparison {
  unverifiable?: string;
  problems: string[];
  newest?: { sequence: number; claimedAt: string; head: LedgerHeadPosition | null };
}

/**
 * Compares the ledger with the signed checkpoint files, read under `trust` (the trust the caller verifies ledger rows
 * under; the workspace's own keys when it gives none). Two contradictions: the ledger records a checkpoint the files no longer hold, and the ledger no longer holds
 * the head the newest checkpoint committed to, or holds a different number of events up to it. Only the newest
 * checkpoint is compared: no checkpoint is signed over a ledger that contradicts the one before it (time/checkpoint.ts).
 * A workspace with no checkpoint file and no `time/checkpoint` row reports nothing.
 */
export function compareLedgerWithCheckpoints(workspace: string, db: Database.Database, trust: TrustContext | undefined): CheckpointComparison {
  let latest: ReturnType<typeof readCheckpointChain>[number] | undefined;
  try {
    // Without a caller's trust the rows were verified against the workspace's own keys, so the checkpoints are too.
    latest = readCheckpointChain(workspace, trust ?? workspaceSelfTrust(workspace)).at(-1);
  } catch (error) {
    return { unverifiable: error instanceof Error ? error.message : String(error), problems: [] };
  }
  const stamped = (db.prepare(`SELECT MAX(CAST(json_extract(meta_json, '$.checkpointSequence') AS INTEGER)) AS n
    FROM evidence_events WHERE event_type = 'time/checkpoint'`).get() as { n: number | null }).n ?? 0;
  if (stamped > (latest?.checkpoint.sequence ?? 0)) {
    return { problems: [`the ledger records signed checkpoint ${stamped}, which the checkpoint files no longer hold`] };
  }
  if (!latest) return { problems: [] };
  const { sequence, claimedAt, ledger: committed } = latest.checkpoint;
  const head = ledgerHeadPosition(db, committed.headEventHash);
  const problems = !head ? [`the ledger no longer holds the head of signed checkpoint ${sequence} (${claimedAt}): rows signed before it were removed`]
    : head.position !== committed.eventCount
      ? [`the ledger holds ${head.position} events up to the head of signed checkpoint ${sequence} (${claimedAt}), which committed to ${committed.eventCount}`] : [];
  return { problems, newest: { sequence, claimedAt, head } };
}

/** What a verify command reports for a comparison: fixed reasons for files that do not verify (no path or raw error text). */
export function checkpointComparisonErrors(comparison: CheckpointComparison): string[] {
  const reasons = comparison.unverifiable === undefined ? comparison.problems
    : [/: workspace mismatch$/.test(comparison.unverifiable)
      ? "the checkpoint files name another workspace id; this folder's path no longer names the workspace id they were written under"
      : "the checkpoint files in .amc/time/checkpoints do not verify under the trust in use"];
  return reasons.map((reason) => `Signed ledger checkpoints: ${reason}`);
}

export function checkpointSealRefusals(workspace: string, ledger: Ledger, sessionIds: readonly string[]): string[] {
  const comparison = compareLedgerWithCheckpoints(workspace, ledger.db, workspaceSelfTrust(workspace));
  if (comparison.unverifiable !== undefined) return [`the signed ledger checkpoints do not verify (${comparison.unverifiable})`];
  if (comparison.problems.length > 0 || !comparison.newest?.head) return comparison.problems;
  const { sequence, claimedAt, head } = comparison.newest;
  const firstRow = ledger.db.prepare("SELECT MIN(rowid) AS r FROM evidence_events WHERE session_id = ?");
  return sessionIds.filter((id) => ((firstRow.get(id) as { r: number | null }).r ?? Infinity) <= head.rowid)
    .map((id) => `Session ${id} started before signed checkpoint ${sequence} (${claimedAt})`);
}
