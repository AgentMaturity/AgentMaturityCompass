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
 * Marks are keyed by the workspace's path AND its identity: the sha256 of the monitor (ledger-row) public key that
 * verification authenticates the store against, the value `--expect-monitor` pins. A per-path record names the
 * identity this machine anchored at the path. A store that verifies under another identity (replaced, re-signed with
 * a new key, or a workspace re-created over old evidence) is its own outcome, `head-anchor-identity-changed` (exit 3),
 * whatever the flags. Only the person-run signed `amc session accept-head` moves an existing path record; `amc init`
 * (on a folder with no evidence store) and seals write it only where none exists yet.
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
import { getPublicKeyPem } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { containedExists } from "../utils/containedFs.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export type HeadAnchorBackend = "sqlite" | "jsonl";
type HeadAnchorStatus = "matched" | "store-shorter" | "store-different" | "store-missing" | "unaccepted-move" | "identity-changed"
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
export const HEAD_ANCHOR_IDENTITY_CHANGED_NOTE = "This machine anchored a different workspace identity at this path; the store was replaced or the "
  + `workspace was re-created. If that was you, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
const STORE_NAME: Record<HeadAnchorBackend, string> = { sqlite: "evidence ledger", jsonl: "session log" };

const epochKey = (workspace: string, backend: HeadAnchorBackend, identity: string) =>
  `ledger-head-epoch:${backend}:${workspaceScope(workspace)}:${identity.slice(0, 32)}`;
const headKey = (workspace: string, backend: HeadAnchorBackend, identity: string, epoch: number) =>
  `ledger-head:${backend}:${workspaceScope(workspace)}:${identity.slice(0, 32)}#${epoch}`;
const pathKey = (workspace: string) => `ledger-head-path:${workspaceScope(workspace)}`;

/** The workspace identity marks are keyed by: the fingerprint verification computes for the ledger-row key. */
export function workspaceIdentity(workspace: string): string {
  return sha256Hex(Buffer.from(boundProviderKey(workspace, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor"), "utf8"));
}

/** The identity this machine anchored at this path, or null when it anchored none. Throws when the state is unreadable. */
export function readPathIdentity(workspace: string): HighWaterEntry | null {
  return readHighWater(pathKey(workspace));
}

/** Move the path record to `identity` (init of a fresh workspace, or a signed owner acceptance). */
export function recordPathIdentity(workspace: string, identity: string): boolean {
  const seen = readPathIdentity(workspace);
  return seen?.sha256 === identity || recordHighWater(pathKey(workspace), (seen?.sequence ?? 0) + 1, identity);
}

/** Whether either evidence store exists at `workspace`; `amc init` asks before it creates the SQLite file. */
export function evidenceStoreExists(workspace: string): boolean {
  return pathExists(join(workspace, SQLITE_PATH)) || pathExists(jsonlEventsPath(workspace));
}

/**
 * `amc init` created a workspace. The path record is written only for the first workspace this machine sees at the
 * path, and only when no evidence store existed before init; an existing record is never overwritten, because deleting
 * `.amc` and running init again is open to anyone who can write the folder. Never throws.
 */
export function recordCreatedWorkspaceIdentity(workspace: string, storeExistedBefore: boolean): void {
  try {
    const identity = workspaceIdentity(workspace), anchored = readPathIdentity(workspace);
    if (anchored === null && !storeExistedBefore) recordPathIdentity(workspace, identity);
    else if (anchored !== null && anchored.sha256 !== identity) {
      process.stderr.write(`This machine anchored a different workspace at this folder: verification will report an identity change until you run ${ACCEPT_HEAD_COMMAND}.\n`);
    }
  } catch { /* availability first: verification reports what it finds */ }
}
/** The audit session of one acceptance, named by the digest its epoch mark carries. */
export const acceptanceSessionId = (digest: string) => `ledger-head-acceptance-${digest.slice(0, 32)}`;

/** The current mark. Throws when the machine-local state is unreadable or an epoch has no head (an incomplete move). */
export function readHeadMark(workspace: string, backend: HeadAnchorBackend, identity: string): HeadMark & { epochDigest: string | null } {
  const epochMark = readHighWater(epochKey(workspace, backend, identity));
  const epoch = epochMark?.sequence ?? 0;
  const mark = readHighWater(headKey(workspace, backend, identity, epoch));
  if (epoch > 0 && mark === null) throw new Error("The head anchor on this machine names an epoch without a head.");
  return { epoch, mark, epochDigest: epochMark?.sha256 ?? null };
}

/**
 * Read both marks before any store is read, so a seal during verification never puts the mark past the snapshot. With a
 * changed identity, the marks of the identity anchored at the path are read too (`previous`): the evidence written under
 * it stays in the store after a key rotation, so a cut made with the change is still reported until a person accepts it.
 */
export function captureHeadMarks(workspace: string, identity: string | null):
  CapturedHeadMarks & { digests: Partial<Record<HeadAnchorBackend, string>>; identityChanged: boolean; previous?: CapturedHeadMarks } {
  const digests: Partial<Record<HeadAnchorBackend, string>> = {};
  const read = (backend: HeadAnchorBackend, at: string | null, keep: boolean): HeadMark | "unreadable" => {
    if (at === null) return { epoch: 0, mark: null };
    try {
      const { epochDigest, ...mark } = readHeadMark(workspace, backend, at);
      if (keep && epochDigest !== null) digests[backend] = epochDigest;
      return mark;
    } catch { return "unreadable"; }
  };
  let anchored: HighWaterEntry | null = null;
  try { anchored = readPathIdentity(workspace); } catch { /* an unreadable state reports its marks as unreadable */ }
  const identityChanged = anchored !== null && anchored.sha256 !== identity;
  const previous = identityChanged && anchored !== null ? { sqlite: read("sqlite", anchored.sha256, false), jsonl: read("jsonl", anchored.sha256, false) } : undefined;
  return { sqlite: read("sqlite", identity, true), jsonl: read("jsonl", identity, true), digests, identityChanged, ...(previous ? { previous } : {}) };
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
    const identity = workspaceIdentity(workspace);
    const { epoch, mark } = readHeadMark(workspace, backend, identity);
    const head = readStoreHead(workspace, backend, mark?.sequence);
    if (head.count === 0 || head.last === undefined) return;
    if (mark !== null && !storeHoldsMark(head, mark)) return;
    recordHighWater(headKey(workspace, backend, identity, epoch), head.count, head.last);
    // Only the first anchor at a path names it; a different identity never moves the record from here.
    if (readPathIdentity(workspace) === null) recordPathIdentity(workspace, identity);
  } catch { /* availability first: verification reports the anchor as not checked */ }
}

/**
 * Start a new epoch at exactly the head the signed acceptance names; only `ledgerHeadAcceptance.ts` calls this, after
 * its row commits. Refuses unless the store, re-read now, still holds that head (`exact`: and ends there).
 */
export function moveHeadMark(workspace: string, backend: HeadAnchorBackend, identity: string, epoch: number, acceptanceDigest: string,
  expected: { readonly position: number; readonly eventHash: string | null }, exact: boolean): boolean {
  const head = readStoreHead(workspace, backend, expected.position || undefined);
  const sha = expected.position === 0 ? acceptanceDigest : expected.eventHash;
  if (sha === null || !storeHoldsMark(head, { sequence: expected.position, sha256: sha }) || (exact && head.count !== expected.position)) return false;
  // Head first, then the epoch: a failure in between leaves the old epoch, which still reports the removal.
  return recordHighWater(headKey(workspace, backend, identity, epoch), expected.position, sha)
    && recordHighWater(epochKey(workspace, backend, identity), epoch, acceptanceDigest);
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

/** One store's comparison: under the current identity, and under the identity anchored at the path when it changed. */
export interface StoreHeadView { readonly finding: HeadAnchorFinding; readonly previous?: HeadAnchorFinding }
export function inspectStoreHead(marks: ReturnType<typeof captureHeadMarks>, backend: HeadAnchorBackend, history: StoreHistory): StoreHeadView {
  const finding = checkCapturedHead(marks[backend], backend, history);
  return marks.previous ? { finding, previous: checkCapturedHead(marks.previous[backend], backend, history) } : { finding };
}

/**
 * The signed acceptance that opened `digest`'s epoch for `backend`, read from the verified SQLite snapshot. A row counts
 * only when its owner signature verifies over the canonical acceptance (the quarantine journal's auditor check), it
 * names this workspace and identity, its change for `backend` left the previous epoch, and its heads are no later than
 * the current mark (a mark starts at the accepted head and only rises): for the evidence ledger, the row sits at its
 * signed position. Any other row is ignored and reported.
 */
function acceptanceProblem(db: Database.Database, workspace: string, identity: string, backend: HeadAnchorBackend, captured: HeadMark,
  digest: string | undefined): string | undefined {
  const lead = `This machine's record for the ${STORE_NAME[backend]} was moved to a new starting point, but the evidence ledger holds no `;
  if (digest === undefined) return `${lead}signed acceptance for that move: the record on this machine was changed outside AMC.`;
  const rows = db.prepare(`SELECT e.meta_json AS meta, (SELECT count(*) FROM evidence_events x WHERE x.rowid <= e.rowid) AS position
    FROM evidence_events e WHERE e.session_id = ? AND e.event_type = 'audit'`).all(acceptanceSessionId(digest)) as Array<{ meta: string; position: number }>;
  const markAt = captured.mark?.sequence ?? 0;
  for (const row of rows) {
    try {
      const meta = JSON.parse(row.meta) as { auditType?: unknown; ownerSignature?: unknown; acceptance?: {
        workspace?: unknown; identity?: unknown; acceptanceRowPosition?: unknown;
        changes?: Array<{ backend?: unknown; epoch?: unknown; store?: { position?: unknown } }> } };
      const acceptance = meta.acceptance;
      if (meta.auditType !== LEDGER_HEAD_ACCEPTED_AUDIT || acceptance === undefined) continue;
      const bytes = Buffer.from(canonicalize(acceptance));
      const change = acceptance.changes?.find(entry => entry.backend === backend && entry.epoch === captured.epoch - 1);
      const head = backend === "sqlite" ? acceptance.acceptanceRowPosition : change?.store?.position;
      if (sha256Hex(bytes) === digest && typeof meta.ownerSignature === "string" && Buffer.byteLength(meta.ownerSignature) <= 32_768
        && verifyAuditorSignatureBytes(workspace, "REPAIR_RECEIPT", bytes, Buffer.from(meta.ownerSignature)).valid
        && acceptance.workspace === workspaceScope(workspace) && acceptance.identity === identity && change !== undefined
        && typeof head === "number" && head <= markAt && (backend !== "sqlite" || row.position === head)) return undefined;
    } catch { /* an unreadable row is not an acceptance */ }
  }
  return rows.length === 0 ? `${lead}signed acceptance for that move: the record on this machine was changed outside AMC, or the acceptance was removed.`
    : `${lead}valid signed acceptance for that move: its acceptance record failed the owner signature, workspace, identity or position check and was ignored.`;
}

export interface SqliteHeadView extends StoreHeadView { readonly acceptanceProblems: Partial<Record<HeadAnchorBackend, string>> }

/** Inside the verified SQLite snapshot: the SQLite comparison, and each moved epoch's signed acceptance. */
export function inspectSqliteHeadAnchor(workspace: string, identity: string | null, marks: ReturnType<typeof captureHeadMarks>,
  db: Database.Database): SqliteHeadView {
  const acceptanceProblems: Partial<Record<HeadAnchorBackend, string>> = {};
  for (const backend of BACKENDS) {
    const captured = marks[backend];
    if (captured === "unreadable" || captured.epoch === 0 || identity === null) continue;
    const problem = acceptanceProblem(db, workspace, identity, backend, captured, marks.digests[backend]);
    if (problem !== undefined) acceptanceProblems[backend] = problem;
  }
  return { ...inspectStoreHead(marks, "sqlite", sqliteStoreHistory(db)), acceptanceProblems };
}

const missingStore = (position: number, backend: HeadAnchorBackend): HeadAnchorFinding => ({ checked: true, position, status: "store-missing",
  problem: `This machine recorded evidence up to position ${position} in the ${STORE_NAME[backend]}, but that store was not `
    + `found or not verified here: it was removed, switched to another backend, or could not be read.${NEXT_STEP}` });

/**
 * One report for the workspace, driven by this machine's marks: every marked store must have been verified and still
 * hold its mark, and every moved epoch must have its signed acceptance. A failure wins; otherwise the store that holds
 * the session evidence reports (Postgres keeps its own signed head and gets no machine mark here).
 */
export function workspaceHeadAnchor(marker: string | null, marks: ReturnType<typeof captureHeadMarks>,
  seen: { sqlite?: SqliteHeadView; jsonl?: StoreHeadView }): { report: HeadAnchorReport; problems: string[] } {
  const findings: Partial<Record<HeadAnchorBackend, HeadAnchorFinding>> = { sqlite: seen.sqlite?.finding, jsonl: seen.jsonl?.finding };
  const problems: string[] = [];
  let failed: HeadAnchorFinding | undefined;
  for (const backend of BACKENDS) {
    const captured = marks.previous?.[backend];
    if (captured === undefined || !comparable(captured)) continue;
    const finding = seen[backend]?.previous ?? missingStore(captured.mark.sequence, backend);
    if (finding.problem !== undefined) {
      problems.push(finding.problem);
      failed ??= finding;
    }
  }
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
    const finding = findings[backend] ?? missingStore(captured.mark.sequence, backend);
    if (finding.problem !== undefined) {
      problems.push(finding.problem);
      failed ??= finding;
    }
  }
  const primary = failed ?? (marks.identityChanged ? { checked: true, position: null, status: "identity-changed" as const } : undefined) ?? (marker === "postgres" ? { checked: false, position: null, status: "unsupported-backend" as const }
    : marker === "jsonl" ? findings.jsonl : findings.sqlite) ?? { checked: false, position: null, status: "not-checked" as const };
  return { report: { checked: primary.checked, position: primary.position, status: primary.status }, problems };
}
