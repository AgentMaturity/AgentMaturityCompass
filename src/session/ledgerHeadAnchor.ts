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
 * The anchor never makes a reader or writer refuse; it affects verification verdicts, and two gates that decide on signed
 * rows ask it too (reasoningMemoryGate.ts, governor/agentRules.ts). A mark only rises, so an
 * owner who restores an older copy on purpose moves it with a signed acceptance (`ledgerHeadAcceptance.ts`), which
 * starts a new epoch. Verification requires each epoch after the first to have its signed acceptance row in the ledger.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { basename, join } from "node:path";
import type Database from "better-sqlite3";
import { highWaterIds, highWaterKey, highWaterPath, readHighWater, recordHighWater, type HighWaterEntry } from "../keys/highWater.js";
import { openEvidenceReader } from "../ledger/ledgerConnection.js";
import { indexAnchoredPath, nativeWorkspacePath, otherAnchoredPaths, ownHeadScope, pathRecordKey, splitFrom } from "./ledgerHeadPaths.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { jsonlEventsPath, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { getPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { containedExists } from "../utils/containedFs.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";

export type HeadAnchorBackend = "sqlite" | "jsonl";
type HeadAnchorStatus = "matched" | "store-shorter" | "store-different" | "store-missing" | "unaccepted-move" | "identity-changed" | "reanchor-needed" | "copy"
  | "no-mark" | "mark-unreadable" | "unsupported-backend" | "not-checked";
/** `checked` is true only when a mark on this machine was compared with the verified store. */
export interface HeadAnchorReport {
  /** Other paths this machine anchored the same store at; their records were checked too. */
  readonly otherPaths?: readonly string[];
  /** With status "copy": the anchored path of the store this is a copy of, where this copy ends and where that record is. */
  readonly copyOf?: string;
  readonly copyEndsAt?: number;
  readonly recordedAt?: number;
  /** Anchored paths whose store is there but no longer verifies or no longer holds this machine's record for it. */
  readonly anchorLost?: readonly string[];
  readonly checked: boolean;
  readonly position: number | null;
  readonly status: HeadAnchorStatus;
  /** With status "matched": how many records of the checked store follow the marked one. Absent when none do. */
  readonly newer?: number;
}
export interface HeadAnchorFinding extends HeadAnchorReport {
  readonly problem?: string;
  /** Where the compared store ends (set by a comparison). */
  readonly storeCount?: number;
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
import { ACCEPT_HEAD_COMMAND } from "./acceptHeadCommand.js";
export { ACCEPT_HEAD_COMMAND };
export const LEDGER_HEAD_ACCEPTED_AUDIT = "LEDGER_HEAD_ACCEPTED";
const NEXT_STEP = ` If you restored an older copy on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
export const HEAD_ANCHOR_UNCHECKED_NOTE = "This machine has no record of where this evidence ended, so removal of the newest evidence cannot be detected here.";
/** A store anchored at another path on this machine, not here: a copy or a moved folder. */
export const HEAD_ANCHOR_REANCHOR_NOTE = "This machine anchored this evidence at another path, not here: this is a copy or a moved folder, and "
  + `evidence written here is not covered. If this is where the workspace lives now, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
/** Statuses that exit 3 whatever the flags, cleared only by a person's accept-head. */
export const anchorNeedsPerson = (status: string | undefined) => status === "identity-changed" || status === "reanchor-needed";
export const HEAD_ANCHOR_IDENTITY_CHANGED_NOTE = "This machine anchored a different workspace identity at this path; the store was replaced or the "
  + `workspace was re-created. If that was you, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`;
const STORE_NAME: Record<HeadAnchorBackend, string> = { sqlite: "evidence ledger", jsonl: "session log" };

const epochKeyAt = (scope: string, backend: HeadAnchorBackend, identity: string) => `ledger-head-epoch:${backend}:${scope}:${identity.slice(0, 32)}`;
const headKeyAt = (scope: string, backend: HeadAnchorBackend, identity: string, epoch: number) => `ledger-head:${backend}:${scope}:${identity.slice(0, 32)}#${epoch}`;
const epochKey = (workspace: string, backend: HeadAnchorBackend, identity: string) => epochKeyAt(headScope(workspace), backend, identity);
const headKey = (workspace: string, backend: HeadAnchorBackend, identity: string, epoch: number) => headKeyAt(headScope(workspace), backend, identity, epoch);
/** The machine-local scope of this workspace's own marks: its path as the file system stores it (ledgerHeadPaths.ts). */
export const headScope = (workspace: string) => ownHeadScope(workspace);
const pathKey = (workspace: string) => pathRecordKey(headScope(workspace));
/** Written by a key rotation that carried the anchor (ledgerIdentityTransition.ts): the identity it left, and its signed record. */
export const transitionFromKey = (workspace: string, to: string) => `ledger-head-from:${headScope(workspace)}:${to.slice(0, 32)}`;
export const transitionKey = (workspace: string, to: string) => `ledger-head-transition:${headScope(workspace)}:${to.slice(0, 32)}`;
export const LEDGER_IDENTITY_TRANSITION_AUDIT = "LEDGER_IDENTITY_TRANSITION";
export const transitionSessionId = (digest: string) => `ledger-identity-transition-${digest.slice(0, 32)}`;
const MAX_TRANSITIONS = 16;

type CopyFacts = Pick<HeadAnchorReport, "copyOf" | "copyEndsAt" | "recordedAt">;
/** The marks of another path this machine anchored the same store at. */
export interface ElsewhereMarks { readonly path: string; readonly marks: CapturedHeadMarks; readonly live: boolean; readonly lost: boolean }

/** Verifies the store at another anchored path under the caller's trust: true only when its signed chain and seals pass. */
export type AnchoredStoreVerifier = (path: string, identity: string) => boolean;
export interface AnchoredPath { readonly path: string; readonly scope: string; readonly identity: string; readonly live: boolean; readonly lost: boolean }

const holdsOwnRecord = (path: string, identity: string, scope?: string) => {
  try { return pendingHeadChanges(path, identity, scope).length === 0; } catch { return false; }
};

/**
 * The other paths this machine anchored this store at. One is the live original, so this path is only a copy of it,
 * only when the store there is this store, still holds every mark recorded for that path, and fully verifies under the
 * caller's trust (`verifies`, which the caller memoises once per command). Anything less is not an original: this path
 * then reads as the store moved, and the store left there is named as lost. Without a verifier nothing is live. A path
 * a person split off from a live original (a kept copy) stops checking that original's record only while its own
 * record holds and the original stays live; every other anchored path's record is still checked. Throws when unreadable.
 */
export function anchoredElsewhere(workspace: string, verifies?: AnchoredStoreVerifier, store = workspace): AnchoredPath[] {
  const others = otherAnchoredPaths(workspace, store);
  if (others.length === 0) return [];
  const own = readPathIdentity(workspace), from = splitFrom(workspace, store);
  // Liveness decides only a copy (no record here) or a split; an anchored path that split from nothing never pays for it.
  const judge = own === null || from.length > 0;
  const judged = others.map(other => {
    const live = judge && !other.leadsHere && other.hasStore && verifies !== undefined
      && holdsOwnRecord(other.path, other.identity, other.scope) && verifies(other.path, other.identity);
    return { path: other.path, scope: other.scope, identity: other.identity, live, lost: judge && other.hasStore && !other.leadsHere && !live };
  });
  return own !== null && from.length > 0 && holdsOwnRecord(store, own.sha256, headScope(workspace)) ? judged.filter(entry => !(entry.live && from.includes(entry.path))) : judged;
}

/** An earlier identity whose marks still apply: the one anchored at the path (identity changed), or one a rotation carried from. */
export interface EarlierIdentity { readonly identity: string; readonly to: string; readonly transition: string | null; readonly marks: CapturedHeadMarks }

/**
 * Every earlier identity whose marks still apply, newest first: the one anchored at the path when the identity changed,
 * then each one a rotation carried the anchor from (followed from the anchored identity when it changed, so a cut made
 * before a carried rotation stays reported after a later uncarried change). Throws when the records are unreadable.
 */
export function earlierIdentities(workspace: string, identity: string, anchored: string | null = readPathIdentity(workspace)?.sha256 ?? null):
  Array<{ identity: string; to: string; transition: string | null }> {
  const changed = anchored !== null && anchored !== identity;
  const chain = transitionChain(workspace, changed ? anchored : identity).map(link => ({ identity: link.from, to: link.to, transition: link.transition }));
  return changed ? [{ identity: anchored, to: identity, transition: null }, ...chain] : chain;
}

export interface HeadChange {
  readonly backend: HeadAnchorBackend;
  readonly epoch: number;
  readonly recorded: { readonly position: number; readonly eventHash: string };
  readonly store: { readonly position: number; readonly eventHash: string | null };
}

/** The stores whose evidence no longer holds this machine's mark for `identity`. Throws when the machine-local state is unreadable. */
export function pendingHeadChanges(workspace: string, identity: string, scope = headScope(workspace)): HeadChange[] {
  const changes: HeadChange[] = [];
  for (const backend of BACKENDS) {
    const { epoch, mark } = readHeadMarkAt(scope, backend, identity);
    if (mark === null) continue;
    const head = readStoreHead(workspace, backend, mark.sequence);
    if (storeHoldsMark(head, mark)) continue;
    changes.push({ backend, epoch, recorded: { position: mark.sequence, eventHash: mark.sha256 }, store: { position: head.count, eventHash: head.last ?? null } });
  }
  return changes;
}

/** The rotations this machine recorded into `identity`, newest first, from its own records only. Throws when they are unreadable. */
export function transitionChain(workspace: string, identity: string): Array<{ from: string; to: string; transition: string }> {
  const chain: Array<{ from: string; to: string; transition: string }> = [];
  for (let to = identity; chain.length < MAX_TRANSITIONS;) {
    const from = readHighWater(transitionFromKey(workspace, to)), transition = readHighWater(transitionKey(workspace, to));
    if (from === null || transition === null || chain.some(link => link.from === from.sha256)) break;
    chain.push({ from: from.sha256, to, transition: transition.sha256 });
    to = from.sha256;
  }
  return chain;
}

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
  // Acceptance can retire a moved folder from the index. Keep its agent marks here before that happens.
  if (!seen) {
    for (const other of otherAnchoredPaths(workspace)) {
      const prefix = other.scope + ":";
      for (const id of highWaterIds("agent-rules").filter(name => name.startsWith(prefix))) {
        const mark = readHighWater(highWaterKey("agent-rules", id));
        const key = highWaterKey("agent-rules", headScope(workspace) + ":" + id.slice(prefix.length));
        if (mark && !readHighWater(key) && !recordHighWater(key, mark.sequence, mark.sha256)) return false;
      }
    }
  }
  const recorded = seen?.sha256 === identity || recordHighWater(pathKey(workspace), (seen?.sequence ?? 0) + 1, identity);
  if (recorded) indexAnchoredPath(workspace);
  return recorded;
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
  return readHeadMarkAt(headScope(workspace), backend, identity);
}

/** The current mark under a given scope (another path this machine anchored the same store at). */
export function readHeadMarkAt(scope: string, backend: HeadAnchorBackend, identity: string): HeadMark & { epochDigest: string | null } {
  const epochMark = readHighWater(epochKeyAt(scope, backend, identity));
  const epoch = epochMark?.sequence ?? 0;
  const mark = readHighWater(headKeyAt(scope, backend, identity, epoch));
  if (epoch > 0 && mark === null) throw new Error("The head anchor on this machine names an epoch without a head.");
  return { epoch, mark, epochDigest: epochMark?.sha256 ?? null };
}

/** The anchored path whose verified live store this unanchored path is a copy of, or null. Never throws. */
function liveOriginOfCopy(workspace: string, verifies: AnchoredStoreVerifier): string | null {
  try {
    if (readPathIdentity(workspace) !== null) return null;
    return anchoredElsewhere(workspace, verifies).find(other => other.live)?.path ?? null;
  } catch { return null; }
}

/** A session start in a copy of a live original is refused: a person makes the copy its own store first (accept-head signs the split). */
export function refuseStartInCopy(workspace: string, verifies: AnchoredStoreVerifier): void {
  const original = liveOriginOfCopy(workspace, verifies);
  if (original === null) return;
  throw new Error(`This workspace is a copy of the evidence anchored at ${oneLineText(original, 512)} on this machine. To start sessions here, `
    + `make it its own store first: run amc session accept-head --reason "<why>" yourself in a terminal in this folder.`);
}

/**
 * Read both marks before any store is read, so a seal during verification never puts the mark past the snapshot. The
 * marks of earlier identities are read too (`earlier`): the one anchored at the path when the identity changed, or each
 * one a rotation carried the anchor from. The evidence written under them stays in the store, so a cut made with a key
 * change is still reported; a carried rotation counts only with its signed record (`transitionVerdict`).
 * A restore looks up the final path here while its evidence and public keys are still in a private staging folder.
 */
export function captureHeadMarks(workspace: string, identity: string | null, verifies?: AnchoredStoreVerifier, store = workspace):
  CapturedHeadMarks & { digests: Partial<Record<HeadAnchorBackend, string>>; identityChanged: boolean; earlier: EarlierIdentity[]; elsewhere: ElsewhereMarks[];
    anchoredHere: boolean } {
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
  const marksOf = (at: string): CapturedHeadMarks => ({ sqlite: read("sqlite", at, false), jsonl: read("jsonl", at, false) });
  let earlier: EarlierIdentity[] = [];
  if (identity !== null || anchored !== null) {
    try { earlier = earlierIdentities(workspace, identity ?? "", anchored?.sha256 ?? null).map(entry => ({ ...entry, marks: marksOf(entry.identity) })); }
    catch { earlier = [{ identity: "", to: identity ?? "", transition: "unreadable", marks: { sqlite: "unreadable", jsonl: "unreadable" } }]; }
  }
  // Every other path this machine anchored the same store at keeps its record checked here (a moved folder, a copy).
  let elsewhere: ElsewhereMarks[] = [];
  try {
    elsewhere = anchoredElsewhere(workspace, verifies, store).map(other => {
      const at = (backend: HeadAnchorBackend): HeadMark | "unreadable" => {
        try { const { epochDigest: _digest, ...mark } = readHeadMarkAt(other.scope, backend, other.identity); return mark; } catch { return "unreadable"; }
      };
      return { path: other.path, marks: { sqlite: at("sqlite"), jsonl: at("jsonl") }, live: other.live, lost: other.lost };
    });
  } catch { /* an unreadable index checks this path's own record only */ }
  return { sqlite: read("sqlite", identity, true), jsonl: read("jsonl", identity, true), digests, identityChanged, earlier, elsewhere, anchoredHere: anchored !== null };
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
  const db = openEvidenceReader(workspace, 100);
  try {
    return db.transaction(() => {
      const history = sqliteStoreHistory(db);
      return { count: history.eventCount, last: history.eventHashAt(history.eventCount),
        atMark: marked === undefined ? undefined : history.eventHashAt(marked) };
    })();
  } finally { db.close(); }
}

/** Whether the store still holds the marked event at the marked position (an empty-store mark is always held). */
function storeHoldsMark(head: StoreHead, mark: Pick<HighWaterEntry, "sequence" | "sha256">): boolean {
  return mark.sequence === 0 || (head.count >= mark.sequence && head.atMark === mark.sha256);
}

interface RestoreHead { readonly count: number; readonly last: string; readonly identity: string; readonly home: string }
const stagingAudit = new AsyncLocalStorage<{ stage: string; head?: RestoreHead }>();

/**
 * A restore seals its audit before the rename so a failure can still roll back. Never index that temporary path.
 * Capture just the synchronous writer's request. After publication the caller can raise the mark at the destination
 * only for that exact signed audit, on this machine, through all the usual identity, other-path and prefix checks.
 */
export function stageRestoreAuditHead(stage: string, target: string, audit: () => { eventHash: string }): () => boolean {
  if (!/^\.amc-backup-scratch-[a-zA-Z0-9]{6}$/.test(basename(stage))) throw new Error("Expected a restore staging directory");
  const scope: { stage: string; head?: RestoreHead } = { stage: nativeWorkspacePath(stage) };
  let event: { eventHash: string };
  try { event = stagingAudit.run(scope, audit); }
  finally { scope.stage = ""; } // an inherited async context cannot defer another seal
  const head = scope.head;
  return () => {
    if (!head || head.last !== event.eventHash) return false;
    advanceLedgerHead(target, "sqlite", head);
    // Ordinary seals are best effort. A restore can claim recovery only after reading back this exact signed event.
    try {
      if (head.home !== highWaterPath()) return false;
      const { mark } = readHeadMark(target, "sqlite", head.identity);
      return readPathIdentity(target)?.sha256 === head.identity && mark?.sequence === head.count && mark.sha256 === head.last
        && readStoreHead(target, "sqlite", head.count).atMark === head.last;
    } catch { return false; }
  };
}

/**
 * Raise this machine's mark to the store's committed head. Called after a session seal and after a native turn seal.
 * Never throws. A store that no longer holds the current mark keeps that mark, so removed evidence stays visible to
 * verification even after new evidence is appended.
 */
export function recordLedgerHead(workspace: string, backend: string): void {
  if (backend !== "sqlite" && backend !== "jsonl") return;
  const scope = stagingAudit.getStore();
  if (backend === "sqlite" && scope?.stage && nativeWorkspacePath(workspace) === scope.stage) {
    if (process.env.AMC_NO_SIGN === "1") return;
    try {
      const { count, last } = readStoreHead(workspace, backend);
      if (last) scope.head = { count, last, identity: workspaceIdentity(workspace), home: highWaterPath() };
    } catch { /* no verified stage head to publish */ }
    return;
  }
  advanceLedgerHead(workspace, backend);
}

function advanceLedgerHead(workspace: string, backend: HeadAnchorBackend, staged?: RestoreHead): void {
  try {
    // A store anchored at another path, written at a path a person has not anchored (a copy, a moved folder), raises
    // nothing here and is not indexed: verification there reads reanchor-needed until accept-head anchors this path.
    if (readPathIdentity(workspace) === null && otherAnchoredPaths(workspace).length > 0) return;
    const identity = workspaceIdentity(workspace);
    const { epoch, mark } = readHeadMark(workspace, backend, identity);
    const head = readStoreHead(workspace, backend, mark?.sequence);
    if (head.count === 0 || head.last === undefined) return;
    if (staged && (head.count !== staged.count || head.last !== staged.last || identity !== staged.identity || highWaterPath() !== staged.home)) return;
    if (mark !== null && !storeHoldsMark(head, mark)) return;
    recordHighWater(headKey(workspace, backend, identity, epoch), head.count, head.last);
    // Only the first anchor at a path names it; a different identity never moves the record from here.
    if (readPathIdentity(workspace) === null) recordPathIdentity(workspace, identity);
    else indexAnchoredPath(workspace); // anchored before the reverse index existed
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
    return { checked: true, position, status: "store-shorter", storeCount: history.eventCount, problem: `This machine recorded evidence up to position ${position} in the `
      + `${STORE_NAME[backend]}; the store now ends at ${history.eventCount}: evidence after ${history.eventCount} was removed or the store `
      + `was replaced by an older copy.${NEXT_STEP}` };
  }
  if (history.eventHashAt(position) !== sha256) {
    return { checked: true, position, status: "store-different", storeCount: history.eventCount, problem: `This machine recorded evidence up to position ${position} in the `
      + `${STORE_NAME[backend]}, but the store holds different evidence at that position: it was replaced or rewritten.${NEXT_STEP}` };
  }
  const newer = history.eventCount - position;
  return { checked: true, position, status: "matched", storeCount: history.eventCount, ...(newer > 0 ? { newer } : {}) };
}

/** Compare a verified store with the mark captured before it was read. */
export function checkCapturedHead(captured: HeadMark | "unreadable", backend: HeadAnchorBackend, history: StoreHistory): HeadAnchorFinding {
  if (captured === "unreadable") return { checked: false, position: null, status: "mark-unreadable" };
  if (!comparable(captured)) return { checked: false, position: null, status: "no-mark" };
  return compare(captured.mark.sequence, captured.mark.sha256, backend, history);
}

/** One store's comparison: under the current identity, and under each earlier identity (same order as `marks.earlier`). */
export interface StoreHeadView { readonly finding: HeadAnchorFinding; readonly earlier: readonly HeadAnchorFinding[]; readonly elsewhere: readonly HeadAnchorFinding[] }
export function inspectStoreHead(marks: ReturnType<typeof captureHeadMarks>, backend: HeadAnchorBackend, history: StoreHistory): StoreHeadView {
  return { finding: checkCapturedHead(marks[backend], backend, history),
    earlier: marks.earlier.map(entry => checkCapturedHead(entry.marks[backend], backend, history)),
    elsewhere: marks.elsewhere.map(entry => checkCapturedHead(entry.marks[backend], backend, history)) };
}

type TransitionMeta = { auditType?: unknown; transitionSignature?: unknown; ownerSignature?: unknown; transition?: {
  workspace?: unknown; from?: unknown; to?: unknown; fromPublicKeyPem?: unknown;
  heads?: Partial<Record<HeadAnchorBackend, { position?: unknown; eventHash?: unknown } | null>> };
  acceptance?: { workspace?: unknown; identity?: unknown; identityChange?: { from?: unknown }; earlier?: Array<{ identity?: unknown }> } };

/** Whether a named head is still on the store's chain, at or before its present end. */
function namedHeadHeld(workspace: string, backend: HeadAnchorBackend, head: { position?: unknown; eventHash?: unknown } | null | undefined,
  history: StoreHistory): boolean {
  if (head === null) return true;
  if (typeof head?.position !== "number" || typeof head.eventHash !== "string" || head.position < 1) return false;
  if (backend === "sqlite") return history.eventHashAt(head.position) === head.eventHash;
  return readStoreHead(workspace, "jsonl", head.position).atMark === head.eventHash;
}

/**
 * The signed record of one rotation this machine carried the anchor across, read from the verified SQLite snapshot. It
 * counts only when it is signed by the earlier identity's own key (its public key must hash to the identity this
 * machine recorded, never a key the store alone supplies), names this workspace and both identities, and the heads it
 * names are still on the chain. A person's signed acceptance of that identity change counts too (`accept-head`).
 */
/** "accepted": a person signed the identity change (and with it what the earlier identity's records showed). */
export function transitionVerdict(db: Database.Database, workspace: string, link: { from: string; to: string; transition: string },
  scope = headScope(workspace)): "transition" | "accepted" | string {
  const lead = "A key change at this path carried this machine's record forward, but ";
  const history = sqliteStoreHistory(db);
  const rows = db.prepare("SELECT meta_json FROM evidence_events WHERE session_id IN (?, ?) AND event_type = 'audit'").pluck()
    .all(transitionSessionId(link.transition), acceptanceSessionId(link.transition)) as string[];
  for (const raw of rows) {
    try {
      const meta = JSON.parse(raw) as TransitionMeta;
      if (meta.auditType === LEDGER_HEAD_ACCEPTED_AUDIT && meta.acceptance !== undefined && typeof meta.ownerSignature === "string") {
        const bytes = Buffer.from(canonicalize(meta.acceptance));
        if (sha256Hex(bytes) === link.transition && meta.acceptance.workspace === scope && meta.acceptance.identity === link.to
          && (meta.acceptance.identityChange?.from === link.from || (meta.acceptance.earlier ?? []).some(entry => entry.identity === link.from))
          && verifyAuditorSignatureBytes(workspace, "REPAIR_RECEIPT", bytes, Buffer.from(meta.ownerSignature)).valid) return "accepted";
        continue;
      }
      const statement = meta.transition;
      if (meta.auditType !== LEDGER_IDENTITY_TRANSITION_AUDIT || statement === undefined || typeof meta.transitionSignature !== "string"
        || typeof statement.fromPublicKeyPem !== "string") continue;
      if (sha256Hex(Buffer.from(canonicalize(statement))) === link.transition && statement.workspace === scope
        && statement.from === link.from && statement.to === link.to && sha256Hex(Buffer.from(statement.fromPublicKeyPem, "utf8")) === link.from
        && verifyHexDigestAny(link.transition, meta.transitionSignature, [statement.fromPublicKeyPem])
        && BACKENDS.every(backend => namedHeadHeld(workspace, backend, statement.heads?.[backend], history))) return "transition";
    } catch { /* an unreadable row is not a transition */ }
  }
  return rows.length === 0 ? `${lead}the evidence ledger holds no signed record of that change.`
    : `${lead}its record failed the earlier key's signature, the identity or the named-head check and was ignored.`;
}

/**
 * The signed acceptance that opened `digest`'s epoch for `backend`, read from the verified SQLite snapshot. A row counts
 * only when its owner signature verifies over the canonical acceptance (the quarantine journal's auditor check), it
 * names this workspace and identity, its change for `backend` left the previous epoch, and its heads are no later than
 * the current mark (a mark starts at the accepted head and only rises): for the evidence ledger, the row sits at its
 * signed position. Any other row is ignored and reported.
 */
function acceptanceProblem(db: Database.Database, workspace: string, identity: string, backend: HeadAnchorBackend, captured: HeadMark,
  digest: string | undefined, scope: string): string | undefined {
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
        && acceptance.workspace === scope && acceptance.identity === identity && change !== undefined
        && typeof head === "number" && head <= markAt && (backend !== "sqlite" || row.position === head)) return undefined;
    } catch { /* an unreadable row is not an acceptance */ }
  }
  return rows.length === 0 ? `${lead}signed acceptance for that move: the record on this machine was changed outside AMC, or the acceptance was removed.`
    : `${lead}valid signed acceptance for that move: its acceptance record failed the owner signature, workspace, identity or position check and was ignored.`;
}

export interface SqliteHeadView extends StoreHeadView {
  readonly acceptanceProblems: Partial<Record<HeadAnchorBackend, string>>;
  readonly transitionProblem?: string;
  /** Index into `marks.earlier` of the first change a person accepted: records from there back were accepted with it. */
  readonly acceptedFrom?: number;
}

/** Inside the verified SQLite snapshot: the SQLite comparison, and each moved epoch's signed acceptance. */
export function inspectSqliteHeadAnchor(workspace: string, identity: string | null, marks: ReturnType<typeof captureHeadMarks>,
  db: Database.Database, scope = headScope(workspace)): SqliteHeadView {
  const acceptanceProblems: Partial<Record<HeadAnchorBackend, string>> = {};
  for (const backend of BACKENDS) {
    const captured = marks[backend];
    if (captured === "unreadable" || captured.epoch === 0 || identity === null) continue;
    const problem = acceptanceProblem(db, workspace, identity, backend, captured, marks.digests[backend], scope);
    if (problem !== undefined) acceptanceProblems[backend] = problem;
  }
  let carried: string | undefined, acceptedFrom: number | undefined;
  for (const [index, entry] of marks.earlier.entries()) {
    if (entry.transition === null) continue;
    const verdict = entry.transition === "unreadable" ? "This machine's record of key changes at this path is unreadable."
      : transitionVerdict(db, workspace, { from: entry.identity, to: entry.to, transition: entry.transition }, scope);
    if (verdict === "accepted") { acceptedFrom = index; break; }
    if (verdict !== "transition") { carried = verdict; break; }
  }
  return { ...inspectStoreHead(marks, "sqlite", sqliteStoreHistory(db)), acceptanceProblems, ...(carried ? { transitionProblem: carried } : {}),
    ...(acceptedFrom === undefined ? {} : { acceptedFrom }) };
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
  marks.earlier.forEach((entry, index) => {
    if (seen.sqlite?.acceptedFrom !== undefined && index >= seen.sqlite.acceptedFrom) return;
    for (const backend of BACKENDS) {
      const captured = entry.marks[backend];
      if (!comparable(captured)) continue;
      const finding = seen[backend]?.earlier[index] ?? missingStore(captured.mark.sequence, backend);
      if (finding.problem !== undefined) {
        problems.push(finding.problem);
        failed ??= finding;
      }
    }
  });
  // Another path's record of the same store: a moved folder's old record, or a live copy whose head diverged (a fork).
  // A path with no record of its own whose store is live at an anchored path is a copy (a snapshot handed to an auditor, a
  // backup unpacked to look at): reading it is informational, and only evidence that differs from that store is a finding.
  const copy = !marks.anchoredHere && marks.elsewhere.some(entry => entry.live);
  let copyFacts: CopyFacts | undefined;
  marks.elsewhere.forEach((entry, index) => {
    for (const backend of BACKENDS) {
      const captured = entry.marks[backend];
      if (!comparable(captured)) continue;
      const finding = seen[backend]?.elsewhere[index] ?? missingStore(captured.mark.sequence, backend);
      if (copy && entry.live && finding.status !== "store-different") {
        if (finding.storeCount !== undefined && copyFacts === undefined) copyFacts = { copyOf: entry.path, copyEndsAt: finding.storeCount, recordedAt: captured.mark.sequence };
        continue; // an older snapshot, the same evidence, or more evidence after the record: not a cut
      }
      if (finding.problem !== undefined) {
        problems.push(copy && entry.live
          ? `This copy holds different evidence than the store anchored at ${oneLineText(entry.path, 512)} at position ${captured.mark.sequence} of the ${STORE_NAME[backend]}: it has forked from it.`
          : `Recorded at another path on this machine (${oneLineText(entry.path, 512)}): ${finding.problem} If the copies were both written to, they have forked.`);
        failed ??= finding;
      }
    }
  });
  // A carried key change without its valid signed record is an identity change, as if nothing had been carried.
  const carriedUnproven = marks.earlier.some(entry => entry.transition !== null) && (seen.sqlite === undefined || seen.sqlite.transitionProblem !== undefined);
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
  const lost = marks.elsewhere.filter(entry => entry.lost).map(entry => entry.path);
  const reanchor = !marks.anchoredHere && marks.elsewhere.length > 0 && !copy ? { checked: false, position: null, status: "reanchor-needed" as const } : undefined;
  const copyStatus = copy ? { checked: false, position: null, status: "copy" as const } : undefined;
  const primary: HeadAnchorFinding = failed ?? reanchor ?? copyStatus ?? (marks.identityChanged || carriedUnproven ? { checked: true, position: null, status: "identity-changed" as const } : undefined) ?? (marker === "postgres" ? { checked: false, position: null, status: "unsupported-backend" as const }
    : marker === "jsonl" ? findings.jsonl : findings.sqlite) ?? { checked: false, position: null, status: "not-checked" as const };
  return { report: { checked: primary.checked, position: primary.position, status: primary.status, ...(primary.newer !== undefined ? { newer: primary.newer } : {}), ...(marks.elsewhere.length > 0 ? { otherPaths: marks.elsewhere.map(entry => entry.path) } : {}),
    ...(copyFacts !== undefined && primary.status === "copy" ? copyFacts : {}), ...(lost.length > 0 ? { anchorLost: lost } : {}) }, problems };
}
