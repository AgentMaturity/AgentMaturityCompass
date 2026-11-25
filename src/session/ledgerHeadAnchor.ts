/**
 * Ledger head anchor: where this machine last saw a workspace's evidence end.
 *
 * A hash chain shows that the rows present are consistent with each other; it cannot show that rows after the last
 * one were not cut off. So each time this machine seals a session or a native turn, it records in its machine-local
 * high-water store (`src/keys/highWater.ts`, outside every workspace) the store's event count and the hash of the
 * event at that count. Workspace verification then requires the store to still hold that event at that position:
 * the store may have grown since, never shrunk or changed there.
 *
 * Both stores keep one global chain across sessions (`prev_event_hash`), so a removed session or a cut session tail
 * shortens that chain on JSONL as on SQLite, and the position plus its hash is the whole mark for both backends.
 *
 * Writing a mark never fails a write: any error records nothing and verification reports the anchor as not checked.
 * The anchor never makes a reader or writer refuse; it affects verification verdicts only. A mark only rises, so an
 * owner who restores an older copy on purpose moves it with a signed acceptance (`ledgerHeadAcceptance.ts`), which
 * starts a new epoch of the mark.
 */
import { join } from "node:path";
import Database from "better-sqlite3";
import { readHighWater, recordHighWater, workspaceScope, type HighWaterEntry } from "../keys/highWater.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { containedExists } from "../utils/containedFs.js";

export type HeadAnchorBackend = "sqlite" | "jsonl";
export type HeadAnchorStatus = "matched" | "store-shorter" | "store-different" | "no-mark" | "mark-unreadable" | "unsupported-backend" | "not-checked";
/** `checked` is true only when a mark on this machine was compared with the verified store. */
export interface HeadAnchorReport {
  readonly checked: boolean;
  readonly position: number | null;
  readonly status: HeadAnchorStatus;
}
export interface HeadAnchorFinding extends HeadAnchorReport {
  readonly problem?: string;
}
export interface StoreHistory {
  readonly eventCount: number;
  /** One-based position in the store's global event chain. */
  eventHashAt(position: number): string | undefined;
}

const SQLITE_PATH = ".amc/evidence.sqlite";
export const ACCEPT_HEAD_COMMAND = "amc session accept-head";
const NEXT_STEP = ` If you restored an older copy on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
export const HEAD_ANCHOR_UNCHECKED_NOTE = "This machine has no record of where this evidence ended, so removal of the newest evidence cannot be detected here.";

const epochKey = (workspace: string, backend: HeadAnchorBackend) => `ledger-head-epoch:${backend}:${workspaceScope(workspace)}`;
const headKey = (workspace: string, backend: HeadAnchorBackend, epoch: number) => `ledger-head:${backend}:${workspaceScope(workspace)}#${epoch}`;

/** The current mark. Throws when the machine-local state is unreadable or an epoch has no head (an incomplete move). */
export function readHeadMark(workspace: string, backend: HeadAnchorBackend): { epoch: number; mark: HighWaterEntry | null } {
  const epoch = readHighWater(epochKey(workspace, backend))?.sequence ?? 0;
  const mark = readHighWater(headKey(workspace, backend, epoch));
  if (epoch > 0 && mark === null) throw new Error("The head anchor on this machine names an epoch without a head.");
  return { epoch, mark };
}

/** A read-only view over SQLite evidence rows; call it inside the caller's read transaction. */
export function sqliteStoreHistory(db: Database.Database): StoreHistory {
  const eventCount = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  // ponytail: OFFSET scans up to the position; a rowid-to-position index if very large stores make seals slow.
  const at = db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1 OFFSET ?").pluck();
  return { eventCount, eventHashAt: position => position >= 1 && position <= eventCount ? at.get(position - 1) as string | undefined : undefined };
}

interface StoreHead { readonly count: number; readonly last: string | undefined; readonly atMark: string | undefined }

/** The committed head of one store, read through its own read-only handle, so a rolled-back write is never marked. */
export function readStoreHead(workspace: string, backend: HeadAnchorBackend, marked?: number): StoreHead {
  if (backend === "jsonl") {
    let count = 0, last: string | undefined, atMark: string | undefined;
    withContainedJsonlReads(() => visitEventRows(workspace, row => {
      count += 1;
      last = row.event_hash;
      if (count === marked) atMark = row.event_hash;
    }));
    return { count, last, atMark };
  }
  if (!containedExists(workspace, SQLITE_PATH)) return { count: 0, last: undefined, atMark: undefined };
  for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(workspace, SQLITE_PATH + suffix);
  const db = new Database(join(workspace, SQLITE_PATH), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      const history = sqliteStoreHistory(db);
      return { count: history.eventCount, last: history.eventHashAt(history.eventCount),
        atMark: marked === undefined ? undefined : history.eventHashAt(marked) };
    })();
  } finally { db.close(); }
}

/** Whether the store still holds the marked event at the marked position. */
export function storeHoldsMark(head: StoreHead, mark: HighWaterEntry): boolean {
  return head.count >= mark.sequence && head.atMark === mark.sha256;
}

/**
 * Raise this machine's mark to the store's committed head. Called after a session seal and after a native turn seal.
 * Never throws. A store that no longer holds the current mark keeps that mark, so removed evidence stays visible to
 * verification even after new evidence is appended.
 */
export function recordLedgerHead(workspace: string, backend: string): void {
  if (backend !== "sqlite" && backend !== "jsonl") return;
  try {
    const { epoch, mark } = readHeadMark(workspace, backend);
    const head = readStoreHead(workspace, backend, mark?.sequence);
    if (head.count === 0 || head.last === undefined) return;
    if (mark !== null && !storeHoldsMark(head, mark)) return;
    recordHighWater(headKey(workspace, backend, epoch), head.count, head.last);
  } catch { /* availability first: verification reports the anchor as not checked */ }
}

/** Start a new epoch at the store's current head; only the signed owner acceptance calls this, after its row commits. */
export function moveHeadMark(workspace: string, backend: HeadAnchorBackend, epoch: number, acceptanceDigest: string): boolean {
  const head = readStoreHead(workspace, backend);
  if (head.count === 0 || head.last === undefined) return false;
  // Head first, then the epoch: a failure in between leaves the old epoch, which still reports the removal.
  return recordHighWater(headKey(workspace, backend, epoch), head.count, head.last)
    && recordHighWater(epochKey(workspace, backend), epoch, acceptanceDigest);
}

/** Compare a verified store with this machine's mark. */
export function checkLedgerHeadAnchor(workspace: string, backend: HeadAnchorBackend, history: StoreHistory): HeadAnchorFinding {
  let mark: HighWaterEntry | null;
  try { mark = readHeadMark(workspace, backend).mark; } catch { return { checked: false, position: null, status: "mark-unreadable" }; }
  if (mark === null) return { checked: false, position: null, status: "no-mark" };
  const position = mark.sequence;
  if (history.eventCount < position) {
    return { checked: true, position, status: "store-shorter", problem: `This machine recorded evidence up to position ${position}; the store now ends at `
      + `${history.eventCount}: evidence after ${history.eventCount} was removed or the store was replaced by an older copy.${NEXT_STEP}` };
  }
  if (history.eventHashAt(position) !== mark.sha256) {
    return { checked: true, position, status: "store-different", problem: `This machine recorded evidence up to position ${position}, but the store `
      + `holds different evidence at that position: it was replaced or rewritten.${NEXT_STEP}` };
  }
  return { checked: true, position, status: "matched" };
}

/**
 * One report for the workspace: a failure of either store wins; otherwise the store that holds the session evidence
 * (JSONL on a JSONL workspace, SQLite otherwise). Postgres keeps its own signed head and gets no machine mark here.
 */
export function workspaceHeadAnchor(marker: string | null, found: { sqlite?: HeadAnchorFinding; jsonl?: HeadAnchorFinding }):
  { report: HeadAnchorReport; problems: string[] } {
  const findings = [found.sqlite, found.jsonl].filter((finding): finding is HeadAnchorFinding => finding !== undefined);
  const problems = findings.flatMap(finding => finding.problem === undefined ? [] : [finding.problem]);
  const failed = findings.find(finding => finding.problem !== undefined);
  const primary = failed ?? (marker === "postgres" ? { checked: false, position: null, status: "unsupported-backend" as const }
    : marker === "jsonl" ? found.jsonl : found.sqlite) ?? { checked: false, position: null, status: "not-checked" as const };
  return { report: { checked: primary.checked, position: primary.position, status: primary.status }, problems };
}
