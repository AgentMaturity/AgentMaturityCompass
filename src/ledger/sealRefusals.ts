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
import { boundProviderKey } from "../keys/keyset.js";
import { checkpointSequences, diagnoseMovedCheckpoints, readCheckpointChain } from "../time/checkpoint.js";
import { workspaceSelfTrust, type TrustContext } from "../trust/trustContext.js";
import { oneLineText } from "../utils/terminalEscape.js";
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
  /** Diagnostic only. A different ID is always a failed comparison. */
  movedFrom?: string;
  problems: string[];
  newest?: { sequence: number; claimedAt: string; head: LedgerHeadPosition | null };
}

/** The checkpoint files as one read saw them: the newest verified checkpoint, or why the files do not verify. */
export interface CheckpointFilesRead {
  latest?: ReturnType<typeof readCheckpointChain>[number];
  unverifiable?: string;
  otherWorkspace?: NonNullable<ReturnType<typeof diagnoseMovedCheckpoints>>;
}

/** Reads the checkpoint files under `trust` (the workspace's own keys when it gives none); never throws. */
export function readCheckpointFilesForComparison(workspace: string, trust: TrustContext | undefined): CheckpointFilesRead {
  try {
    // No checkpoint file and no delegated ledger key: nothing was signed over this ledger, so no key is needed to say so.
    if (checkpointSequences(workspace).length === 0 && boundProviderKey(workspace, "ledger-row") === null) return {};
    // Without a caller's trust the rows were verified against the workspace's own keys, so the checkpoints are too.
    return { latest: readCheckpointChain(workspace, trust ?? workspaceSelfTrust(workspace)).at(-1) };
  } catch (error) {
    const otherWorkspace = diagnoseMovedCheckpoints(workspace, trust);
    return { unverifiable: error instanceof Error ? error.message : String(error), ...(otherWorkspace ? { otherWorkspace } : {}) };
  }
}

/**
 * Compares the ledger with the signed checkpoint files, read under `trust` (the trust the caller verifies ledger rows
 * under; the workspace's own keys when it gives none). Two contradictions: the ledger records a checkpoint the files no longer hold, and the ledger no longer holds
 * the head the newest checkpoint committed to, or holds a different number of events up to it. Only the newest
 * checkpoint is compared: no checkpoint is signed over a ledger that contradicts the one before it (time/checkpoint.ts).
 * A workspace with no checkpoint file and no `time/checkpoint` row reports nothing.
 *
 * `before` must be read before the caller's view of the ledger begins: a checkpoint file is written after the rows it
 * covers, so every checkpoint read then has its head in that view, and one a writer adds meanwhile is not mistaken for
 * removed rows. A caller that reads the ledger in one transaction passes it, read before the transaction's first read;
 * outside a transaction each query below sees the ledger as of that query, so the default, read now, is early enough.
 */
export function compareLedgerWithCheckpoints(workspace: string, db: Database.Database, trust: TrustContext | undefined,
  before: CheckpointFilesRead = readCheckpointFilesForComparison(workspace, trust)): CheckpointComparison {
  if (before.unverifiable !== undefined && !before.otherWorkspace) return { unverifiable: before.unverifiable, problems: [] };
  const stamped = (db.prepare(`SELECT MAX(CAST(json_extract(meta_json, '$.checkpointSequence') AS INTEGER)) AS n
    FROM evidence_events WHERE event_type = 'time/checkpoint'`).get() as { n: number | null }).n ?? 0;
  if (before.unverifiable !== undefined) {
    // The observed files must account for every timestamp row and the latest
    // signed hash must occur at its signed position. Give no hint on a race.
    const checkpoint = before.otherWorkspace?.checkpoint;
    const matches = checkpoint && stamped <= checkpoint.sequence
      && ledgerHeadPosition(db, checkpoint.ledger.headEventHash)?.position === checkpoint.ledger.eventCount;
    return { unverifiable: before.unverifiable, problems: [], ...(matches ? { movedFrom: checkpoint.workspaceId } : {}) };
  }
  // A `time/checkpoint` row is appended after its file is written, so the files are read again after the rows: a row
  // this view holds names a file that this later read holds, unless the file was removed.
  const after = stamped > (before.latest?.checkpoint.sequence ?? 0) ? readCheckpointFilesForComparison(workspace, trust) : before;
  if (after.unverifiable !== undefined) return { unverifiable: after.unverifiable, problems: [] };
  if (stamped > (after.latest?.checkpoint.sequence ?? 0)) {
    return { problems: [`the ledger records signed checkpoint ${stamped}, which the checkpoint files no longer hold`] };
  }
  if (!before.latest) return { problems: [] };
  const { sequence, claimedAt, ledger: committed } = before.latest.checkpoint;
  const head = ledgerHeadPosition(db, committed.headEventHash);
  const problems = !head ? [`the ledger no longer holds the head of signed checkpoint ${sequence} (${claimedAt}): rows signed before it were removed`]
    : head.position !== committed.eventCount
      ? [`the ledger holds ${head.position} events up to the head of signed checkpoint ${sequence} (${claimedAt}), which committed to ${committed.eventCount}`] : [];
  return { problems, newest: { sequence, claimedAt, head } };
}

/** The ID names a chain whose signatures and latest position were actually checked. */
export function checkpointWorkspaceIdMismatch(workspaceId: string): string {
  const id = oneLineText(workspaceId, 64);
  return `Signed ledger checkpoints: the signed files verify under workspace ID ${id} and the newest checkpoint matches the ledger at its recorded position. This path names another ID. Verify a copy under workspaces/${id}.`;
}

/** What a verify command reports for a comparison: fixed reasons for files that do not verify (no path or raw error text). */
export function checkpointComparisonErrors(comparison: CheckpointComparison): string[] {
  if (comparison.movedFrom !== undefined) return [checkpointWorkspaceIdMismatch(comparison.movedFrom)];
  const reasons = comparison.unverifiable === undefined ? comparison.problems
    : ["the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use"];
  return reasons.map((reason) => `Signed ledger checkpoints: ${reason}`);
}

/**
 * Checkpoint files kept in a workspace with no SQLite ledger: checkpoints are only signed over that ledger, so the
 * ledger they commit to is gone. A session log kept elsewhere (JSONL, PostgreSQL) does not stand in for it.
 */
export function checkpointsWithoutLedger(workspace: string): string[] {
  return checkpointSequences(workspace).length > 0
    ? ["Signed ledger checkpoints: the checkpoints commit to an SQLite evidence ledger that this workspace no longer holds"] : [];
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
