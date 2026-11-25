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
 * Verification is driven by the marks on this machine, not by the workspace's own files: every store this machine
 * marked must be present, verified and still hold its mark, whatever the backend marker says.
 *
 * Writing a mark never fails a write: any error records nothing and verification reports the anchor as not checked.
 * The anchor never makes a reader or writer refuse; it affects verification verdicts only. A mark only rises, so an
 * owner who restores an older copy on purpose moves it with a signed acceptance (`ledgerHeadAcceptance.ts`), which
 * starts a new epoch. Verification requires each epoch after the first to have its signed acceptance row in the ledger.
 */
import { join } from "node:path";
import Database from "better-sqlite3";
import { readHighWater, recordHighWater, workspaceScope, type HighWaterEntry } from "../keys/highWater.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { jsonlEventsPath, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { containedExists } from "../utils/containedFs.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export type HeadAnchorBackend = "sqlite" | "jsonl";
export type HeadAnchorStatus = "matched" | "store-shorter" | "store-different" | "store-missing" | "unaccepted-move"
  | "no-mark" | "mark-unreadable" | "unsupported-backend" | "not-checked";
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
/** A head mark at position 0 records an accepted empty store: nothing to compare. */
export type HeadMark = { readonly epoch: number; readonly mark: HighWaterEntry | null };
export type CapturedHeadMarks = Readonly<Record<HeadAnchorBackend, HeadMark | "unreadable">>;

const BACKENDS: readonly HeadAnchorBackend[] = ["sqlite", "jsonl"];
const SQLITE_PATH = ".amc/evidence.sqlite";
export const ACCEPT_HEAD_COMMAND = "amc session accept-head";
export const LEDGER_HEAD_ACCEPTED_AUDIT = "LEDGER_HEAD_ACCEPTED";
const NEXT_STEP = ` If you restored an older copy on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
export const HEAD_ANCHOR_UNCHECKED_NOTE = "This machine has no record of where this evidence ended, so removal of the newest evidence cannot be detected here.";
const STORE_NAME: Record<HeadAnchorBackend, string> = { sqlite: "evidence ledger", jsonl: "session log" };

const epochKey = (workspace: string, backend: HeadAnchorBackend) => `ledger-head-epoch:${backend}:${workspaceScope(workspace)}`;
const headKey = (workspace: string, backend: HeadAnchorBackend, epoch: number) => `ledger-head:${backend}:${workspaceScope(workspace)}#${epoch}`;
/** The audit session of one acceptance, named by the digest its epoch mark carries. */
export const acceptanceSessionId = (digest: string) => `ledger-head-acceptance-${digest.slice(0, 32)}`;

/** The current mark. Throws when the machine-local state is unreadable or an epoch has no head (an incomplete move). */
export function readHeadMark(workspace: string, backend: HeadAnchorBackend): HeadMark & { epochDigest: string | null } {
  const epochMark = readHighWater(epochKey(workspace, backend));
  const epoch = epochMark?.sequence ?? 0;
  const mark = readHighWater(headKey(workspace, backend, epoch));
  if (epoch > 0 && mark === null) throw new Error("The head anchor on this machine names an epoch without a head.");
  return { epoch, mark, epochDigest: epochMark?.sha256 ?? null };
}

/** Read both marks before any store is read, so a seal during verification never puts the mark past the snapshot. */
export function captureHeadMarks(workspace: string): CapturedHeadMarks & { digests: Partial<Record<HeadAnchorBackend, string>> } {
  const digests: Partial<Record<HeadAnchorBackend, string>> = {};
  const read = (backend: HeadAnchorBackend): HeadMark | "unreadable" => {
    try {
      const { epochDigest, ...mark } = readHeadMark(workspace, backend);
      if (epochDigest !== null) digests[backend] = epochDigest;
      return mark;
    } catch { return "unreadable"; }
  };
  return { sqlite: read("sqlite"), jsonl: read("jsonl"), digests };
}

const comparable = (mark: HeadMark | "unreadable"): mark is HeadMark & { mark: HighWaterEntry } =>
  mark !== "unreadable" && mark.mark !== null && mark.mark.sequence > 0;

/** A read-only view over SQLite evidence rows; call it inside the caller's read transaction. */
export function sqliteStoreHistory(db: Database.Database): StoreHistory {
  const eventCount = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  // Counted from the end: the marked position is usually near the tail, and the tail itself is the first row read.
  const fromEnd = db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid DESC LIMIT 1 OFFSET ?").pluck();
  return { eventCount, eventHashAt: position => position >= 1 && position <= eventCount ? fromEnd.get(eventCount - position) as string | undefined : undefined };
}

export interface StoreHead { readonly count: number; readonly last: string | undefined; readonly atMark: string | undefined }

/** The committed head of one store, read through its own read-only handle, so a rolled-back write is never marked. */
export function readStoreHead(workspace: string, backend: HeadAnchorBackend, marked?: number): StoreHead {
  if (backend === "jsonl") {
    let count = 0, last: string | undefined, atMark: string | undefined;
    if (!pathExists(jsonlEventsPath(workspace))) return { count, last, atMark };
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

/** Whether the store still holds the marked event at the marked position (an empty-store mark is always held). */
export function storeHoldsMark(head: StoreHead, mark: Pick<HighWaterEntry, "sequence" | "sha256">): boolean {
  return mark.sequence === 0 || (head.count >= mark.sequence && head.atMark === mark.sha256);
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

/**
 * Start a new epoch at exactly the head the signed acceptance names; only `ledgerHeadAcceptance.ts` calls this, after
 * its row commits. Refuses unless the store, re-read now, still holds that head (`exact`: and ends there).
 */
export function moveHeadMark(workspace: string, backend: HeadAnchorBackend, epoch: number, acceptanceDigest: string,
  expected: { readonly position: number; readonly eventHash: string | null }, exact: boolean): boolean {
  const head = readStoreHead(workspace, backend, expected.position || undefined);
  const sha = expected.position === 0 ? acceptanceDigest : expected.eventHash;
  if (sha === null || !storeHoldsMark(head, { sequence: expected.position, sha256: sha }) || (exact && head.count !== expected.position)) return false;
  // Head first, then the epoch: a failure in between leaves the old epoch, which still reports the removal.
  return recordHighWater(headKey(workspace, backend, epoch), expected.position, sha)
    && recordHighWater(epochKey(workspace, backend), epoch, acceptanceDigest);
}

function compare(position: number, sha256: string, backend: HeadAnchorBackend, history: StoreHistory): HeadAnchorFinding {
  if (history.eventCount < position) {
    return { checked: true, position, status: "store-shorter", problem: `This machine recorded evidence up to position ${position} in the `
      + `${STORE_NAME[backend]}; the store now ends at ${history.eventCount}: evidence after ${history.eventCount} was removed or the store `
      + `was replaced by an older copy.${NEXT_STEP}` };
  }
  if (history.eventHashAt(position) !== sha256) {
    return { checked: true, position, status: "store-different", problem: `This machine recorded evidence up to position ${position} in the `
      + `${STORE_NAME[backend]}, but the store holds different evidence at that position: it was replaced or rewritten.${NEXT_STEP}` };
  }
  return { checked: true, position, status: "matched" };
}

/** Compare a verified store with the mark captured before it was read. */
export function checkCapturedHead(captured: HeadMark | "unreadable", backend: HeadAnchorBackend, history: StoreHistory): HeadAnchorFinding {
  if (captured === "unreadable") return { checked: false, position: null, status: "mark-unreadable" };
  if (!comparable(captured)) return { checked: false, position: null, status: "no-mark" };
  return compare(captured.mark.sequence, captured.mark.sha256, backend, history);
}

/** The signed acceptance that opened `digest`'s epoch for `backend`, read from the verified SQLite snapshot. */
function acceptanceProblem(db: Database.Database, backend: HeadAnchorBackend, epoch: number, digest: string | undefined): string | undefined {
  const missing = `This machine's record for the ${STORE_NAME[backend]} was moved to a new starting point, but the evidence ledger holds no `
    + "signed acceptance for that move: the record on this machine was changed outside AMC, or the acceptance was removed.";
  if (digest === undefined) return missing;
  const rows = db.prepare("SELECT meta_json FROM evidence_events WHERE session_id = ? AND event_type = 'audit'").pluck()
    .all(acceptanceSessionId(digest)) as string[];
  for (const json of rows) {
    try {
      const meta = JSON.parse(json) as { auditType?: unknown; acceptance?: { changes?: Array<{ backend?: unknown; epoch?: unknown }> } };
      if (meta.auditType !== LEDGER_HEAD_ACCEPTED_AUDIT || sha256Hex(canonicalize(meta.acceptance)) !== digest) continue;
      if (meta.acceptance?.changes?.some(change => change.backend === backend && change.epoch === epoch - 1)) return undefined;
    } catch { /* an unreadable row is not an acceptance */ }
  }
  return missing;
}

export interface SqliteHeadView { readonly finding: HeadAnchorFinding; readonly acceptanceProblems: Partial<Record<HeadAnchorBackend, string>> }

/** Inside the verified SQLite snapshot: the SQLite comparison, and each moved epoch's signed acceptance. */
export function inspectSqliteHeadAnchor(marks: ReturnType<typeof captureHeadMarks>, db: Database.Database): SqliteHeadView {
  const acceptanceProblems: Partial<Record<HeadAnchorBackend, string>> = {};
  for (const backend of BACKENDS) {
    const captured = marks[backend];
    if (captured === "unreadable" || captured.epoch === 0) continue;
    const problem = acceptanceProblem(db, backend, captured.epoch, marks.digests[backend]);
    if (problem !== undefined) acceptanceProblems[backend] = problem;
  }
  return { finding: checkCapturedHead(marks.sqlite, "sqlite", sqliteStoreHistory(db)), acceptanceProblems };
}

/**
 * One report for the workspace, driven by this machine's marks: every marked store must have been verified and still
 * hold its mark, and every moved epoch must have its signed acceptance. A failure wins; otherwise the store that holds
 * the session evidence reports (Postgres keeps its own signed head and gets no machine mark here).
 */
export function workspaceHeadAnchor(marker: string | null, marks: ReturnType<typeof captureHeadMarks>,
  seen: { sqlite?: SqliteHeadView; jsonl?: HeadAnchorFinding }): { report: HeadAnchorReport; problems: string[] } {
  const findings: Partial<Record<HeadAnchorBackend, HeadAnchorFinding>> = { sqlite: seen.sqlite?.finding, jsonl: seen.jsonl };
  const problems: string[] = [];
  let failed: HeadAnchorFinding | undefined;
  for (const backend of BACKENDS) {
    const captured = marks[backend];
    if (captured !== "unreadable" && captured.epoch > 0) {
      const problem = seen.sqlite ? seen.sqlite.acceptanceProblems[backend] : `This machine's record for the ${STORE_NAME[backend]} was moved `
        + "by a signed acceptance, but the evidence ledger that holds it was not found or not verified here.";
      if (problem !== undefined) {
        problems.push(problem);
        failed ??= { checked: true, position: captured.mark?.sequence ?? null, status: "unaccepted-move" };
      }
    }
    if (!comparable(captured)) continue;
    const finding = findings[backend] ?? { checked: true, position: captured.mark.sequence, status: "store-missing" as const,
      problem: `This machine recorded evidence up to position ${captured.mark.sequence} in the ${STORE_NAME[backend]}, but that store was not `
        + `found or not verified here: it was removed, switched to another backend, or could not be read.${NEXT_STEP}` };
    if (finding.problem !== undefined) {
      problems.push(finding.problem);
      failed ??= finding;
    }
  }
  const primary = failed ?? (marker === "postgres" ? { checked: false, position: null, status: "unsupported-backend" as const }
    : marker === "jsonl" ? findings.jsonl : findings.sqlite) ?? { checked: false, position: null, status: "not-checked" as const };
  return { report: { checked: primary.checked, position: primary.position, status: primary.status }, problems };
}
