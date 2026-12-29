/**
 * Session start authentication with a machine-local "verified through" mark.
 *
 * A SQLite session start authenticates the existing history (C16). Re-checking every row at every start costs about
 * 8 s per 50,000 rows under the write lock, so after a start authenticates the store this machine records how far it
 * got, in its high-water store (src/keys/highWater.ts, outside every workspace):
 *
 * - rows: the store's row count M and a digest of row M (id, previous hash, event hash, writer signature);
 * - sessions: a cutoff T before the snapshot and a digest of every session record sealed before T.
 *
 * - full: the time of the last full pass, which only a full pass records.
 *
 * The next start checks that row M is still exactly that row and that the sealed records are unchanged. It
 * authenticates row M again in full (payload, event hash, link to row M-1, signature, receipt, and its session's seal),
 * then the rows after M, and re-judges only the sessions that can have changed: those with rows from M on, every
 * unsealed session, every session sealed at or after T and every row whose session record is missing. Their session
 * chains and lifecycle are judged over their complete rows. A pass records the mark only when it authenticated
 * everything the mark covers: a full pass, or an incremental pass from a mark such passes established.
 *
 * The full check runs instead when the workspace or the organisation floor selects it (sessionStartPolicy.ts), or when
 * the last full pass on this machine is older than FULL_START_MAX_AGE_MS (24 hours).
 *
 * LIMIT, stated on purpose: a change to rows before the mark (other than row M), or to a session record sealed before
 * it, is not noticed by an incremental start. It is found by `amc verify` or `amc agent-loop verify`, by the next full
 * start (at least daily), or at once with `sessions.startAuthentication: full`. The mark is machine-local, so a store
 * copied to another machine gets one full check there.
 *
 * Anything else takes the full check, never a skip: no mark, an unreadable mark, a changed sealed record, a workspace
 * with a provider-bound ledger-row or receipt key (their admission is store-wide), a JSONL or Postgres store, a monitor
 * pin in the environment that does not match, or any error on the incremental path. The key names the workspace identity, the head anchor
 * epoch (so `amc session accept-head` starts over), the store's first row and a digest of the start's trust (a new pin,
 * distrust or revocation starts over). A marked row that is gone or different is itself a refusal finding, beside the
 * full check's own findings.
 */
import { join } from "node:path";
import { readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { boundProviderKey } from "../keys/keyset.js";
import { receiptRowProblemsFrom } from "../keys/receiptSqlAuthority.js";
import { operationalRowProblemsFrom } from "../keys/operationalLedgerWindow.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { noteCheckedRows } from "../ledger/checkedRows.js";
import { verifyEvents, verifySessions } from "../ledger/ledgerEventChecks.js";
import { SESSION_STALE_AFTER_MS, verifyNativeSessionStart, verifyRuns, type VerifyResult } from "../ledger/ledgerVerification.js";
import { hasOptionalLegacyTable } from "../ledger/legacyOptionalTables.js";
import { gatewaySealWitnesses } from "../ledger/interruptedSessions.js";
import { verifyOutcomeEvents } from "../ledger/outcomeVerification.js";
import { GATEWAY_SESSION_STALE_AFTER_MS } from "../ledger/sessionLiveness.js";
import { verifySessionChains } from "../ledger/sessionVerification.js";
import { jsonlEventsPath } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent, OutcomeEvent, SessionRecord } from "../types.js";
import { pathExists } from "../utils/fs.js";
import { getPublicKeyPem } from "../crypto/keys.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { ACCEPT_HEAD_COMMAND, readHeadMark, workspaceIdentity } from "./ledgerHeadAnchor.js";
import { sessionSealVerification } from "./sessionSealVerification.js";
import { clockKey, markKeys } from "./sessionStartKeys.js";
import { FULL_START_MAX_AGE_MS, startAuthenticationPolicy } from "./sessionStartPolicy.js";
import { loadStartSummary, lostSessionFindings, saveStartSummary, sessionsOf, startSummaryOf, StartSummaryInvalid, type StartSummary } from "./sessionStartSummary.js";
import { hasOriginCompaction } from "./surfaceCompaction.js";

type StartVerdict = Pick<VerifyResult, "chain" | "sessions">;
interface MarkState {
  readonly genesis: string; readonly count: number; readonly row: EvidenceEvent; readonly at: number; readonly sealed: readonly SessionRecord[];
  readonly summary: StartSummary;
}
interface Attempt { readonly verdict?: StartVerdict; readonly state?: MarkState; readonly mismatch?: string; readonly reason?: string; readonly aheadMs?: number }

/** What the last start on this process did, for tests: "full" or "incremental", and how many rows it authenticated. */
let lastRun: { readonly mode: "full" | "incremental"; readonly rowsAuthenticated: number } = { mode: "full", rowsAuthenticated: 0 };
let lastFullReason: string | undefined;
/** Why the last start on this process took the full check, or undefined after an incremental one. */
export const lastFullStartReason = () => lastFullReason;
export const lastStartVerification = () => lastRun;

const rowDigest = (row: EvidenceEvent) => sha256Hex(canonicalize({ id: row.id, prev: row.prev_event_hash, hash: row.event_hash, sig: row.writer_sig }));
const sealedDigest = (records: readonly SessionRecord[]) => sha256Hex(canonicalize(records));
// Strictly before T: a record sealed in T's millisecond, before or after the snapshot, is re-judged instead.
const SEALED_AT = "SELECT * FROM sessions WHERE ended_ts IS NOT NULL AND ended_ts < ? ORDER BY rowid";


function startNewClockEpoch(workspace: string, aheadMs: number): void {
  try {
    const key = clockKey(workspace, workspaceIdentity(workspace)), next = (readHighWater(key)?.sequence ?? 0) + 1;
    recordHighWater(key, next, sha256Hex(`session-start-clock:${next}`));
    process.stderr.write(`[amc] This machine's session start record was dated in the future: it was recorded ${Math.round(aheadMs / 3_600_000)} h ahead of this clock. `
      + "This start ran the full check under the current clock and recorded it again; no action is needed.\n");
  } catch { /* the next start takes the full check again */ }
}

const firstHash = (ledger: Ledger) => ledger.db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1").pluck().get() as string | undefined;

// Allow the writer's 5 s busy_timeout plus 5 s for the short seal transaction. Later seals are judged again.
const sealCutoff = (at: number) => at - 10_000;

function readMarkState(ledger: Ledger, summary: StartSummary, at: number): MarkState | undefined {
  const db = ledger.db, genesis = firstHash(ledger);
  const row = db.prepare("SELECT * FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as EvidenceEvent | undefined;
  const count = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  if (genesis === undefined || row === undefined) return undefined;
  return { genesis, count, row, at, sealed: db.prepare(SEALED_AT).all(sealCutoff(at)) as SessionRecord[], summary };
}

/**
 * Never fails a start: a mark that cannot be raised (read-only home, a concurrent start ahead of this one) stays put.
 * Only a pass that authenticated everything the mark covers records it: a full pass, or an incremental pass from a
 * mark such passes established. Only a full pass records the time of the last full pass.
 */
function recordMark(workspace: string, trust: TrustContext, state: MarkState | undefined, full: boolean): string | undefined {
  if (state === undefined) return undefined;
  try {
    const keys = markKeys(workspace, trust, state.genesis), digest = saveStartSummary(state.summary);
    // Publish the summary last. Until both summaries agree on the evidence head, readers take the full pass.
    if (!recordPointer(workspace, state.genesis, digest, state.summary)) return undefined;
    recordHighWater(keys.rows, state.count, rowDigest(state.row));
    recordHighWater(keys.sessions, sealCutoff(state.at), sealedDigest(state.sealed));
    if (full) recordHighWater(keys.full, state.at, rowDigest(state.row));
    // At the same evidence head the pointer can also know newly recorded or sealed sessions.
    if (readHighWater(keys.summary)?.sequence !== state.count) recordHighWater(keys.summary, state.count, digest);
  } catch (error) { if (error instanceof StartSummaryInvalid) return error.message; /* otherwise the next start takes the full check */ }
  return undefined;
}

/**
 * The newest summary this machine recorded for this store, whatever trust, clock or head epoch its marks are filed
 * under: keyed by workspace identity and first row only, so changing any of those never hides sessions lost before it.
 */
const pointerKey = (workspace: string, genesis: string) =>
  `session-start-pointer:sqlite:${workspaceScope(workspace)}:${workspaceIdentity(workspace).slice(0, 32)}:${genesis.slice(0, 16)}`;

/**
 * One high-water entry holds the pointer: the summary digest, and the head epoch it was recorded under encoded in the
 * sequence (epoch * 2^32 + a counter). The epoch therefore cannot be missing beside a pointer, and the entry is
 * written in one step, so no partial write leaves a pointer without its epoch.
 */
const EPOCH_SPAN = 2 ** 32;
const pointerEpoch = (sequence: number) => Math.floor(sequence / EPOCH_SPAN);

function recordPointer(workspace: string, genesis: string, digest: string, summary: StartSummary): boolean {
  const key = pointerKey(workspace, genesis), current = readHighWater(key);
  if (current?.sha256 === digest) return true;
  const { headEpoch, streams } = summary;
  if (current && pointerEpoch(current.sequence) >= headEpoch) {
    const old = loadStartSummary(current.sha256);
    if (!old || old.headEpoch !== headEpoch || old.streams.evidence.count > streams.evidence.count) return false;
    // A session row may be inserted or sealed without appending another evidence row.
    if (old.streams.evidence.count === streams.evidence.count && (old.streams.evidence.head !== streams.evidence.head ||
      (old.sessions.recorded.length >= summary.sessions.recorded.length && old.sessions.sealed.length >= summary.sessions.sealed.length))) return false;
    const recorded = new Set(summary.sessions.recorded), sealed = new Set(summary.sessions.sealed);
    if (old.sessions.recorded.some(id => !recorded.has(id)) || old.sessions.sealed.some(id => !sealed.has(id))) return false;
  }
  // A concurrent update at this sequence is rejected under the high-water lock, including for legacy counters.
  return recordHighWater(key, Math.max((current?.sequence ?? 0) + 1, headEpoch * EPOCH_SPAN), digest);
}

const headEpochOf = (workspace: string) => readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).epoch;

type Previous = { readonly state: "none" } | { readonly state: "unreadable"; readonly headEpoch: number }
  | { readonly state: "ok"; readonly summary: StartSummary; readonly digest: string };

function previousSummary(workspace: string, genesis: string | undefined): Previous {
  if (genesis === undefined) return { state: "none" };
  const key = pointerKey(workspace, genesis), pointer = readHighWater(key);
  if (pointer === null) return { state: "none" };
  const summary = loadStartSummary(pointer.sha256);
  return summary === null ? { state: "unreadable", headEpoch: pointerEpoch(pointer.sequence) } : { state: "ok", summary, digest: pointer.sha256 };
}

/** The first statement supplies the key only. The snapshot must start after every external read. */
function captureMarks(workspace: string, trust: TrustContext, ledger: Ledger) {
  const genesis = firstHash(ledger), epoch = headEpochOf(workspace);
  const keys = genesis === undefined ? undefined : markKeys(workspace, trust, genesis);
  const rowsMark = keys ? readHighWater(keys.rows) : null, sessionsMark = keys ? readHighWater(keys.sessions) : null;
  const fullMark = keys ? readHighWater(keys.full) : null, summaryMark = keys ? readHighWater(keys.summary) : null;
  const previous = previousSummary(workspace, genesis);
  const summary = !summaryMark ? null : previous.state === "ok" && previous.digest === summaryMark.sha256
    ? previous.summary : loadStartSummary(summaryMark.sha256);
  // Keep the trust-specific carry. Either summary can know sessions the other has not yet recorded.
  const known = previous.state === "ok" ? previous.summary : null;
  const sessions = summary && known && summary !== known && summary.headEpoch === epoch && known.headEpoch === epoch ? {
    recorded: [...new Set([...summary.sessions.recorded, ...known.sessions.recorded])],
    sealed: [...new Set([...summary.sessions.sealed, ...known.sessions.sealed])]
  } : known?.sessions ?? summary?.sessions;
  return { genesis, epoch, rowsMark, sessionsMark, fullMark, summaryMark, previous, summary, sessions, at: Date.now() };
}

type StartMarks = ReturnType<typeof captureMarks>;

/**
 * Digests of the sessions this machine's newest start summary recorded that this store no longer holds. For
 * `amc session accept-head`, which shows the count before the person confirms and signs the digests into its row.
 */
export function sessionsDroppedSinceLastStart(workspace: string): readonly string[] {
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const genesis = firstHash(ledger), previous = previousSummary(workspace, genesis);
      if (previous.state !== "ok") return [];
      return ledger.db.transaction(() => {
        if (firstHash(ledger) !== genesis) return [];
        const now = new Set(sessionsOf(ledger).recorded);
        return previous.summary.sessions.recorded.filter(digest => !now.has(digest));
      })();
    } finally { ledger.close(); }
  } catch { return []; }
}

/**
 * Sessions lost since this machine's newest summary refuse the start, unless a person accepted an older head since
 * (`amc session accept-head` raises the head epoch): then they are named once and the new summary is recorded. A
 * summary that cannot be read where one was recorded refuses too, with the same way out.
 */
function lostSinceLastSummary(ledger: Ledger, { previous, epoch, sessions }: StartMarks): string[] {
  if (previous.state === "unreadable") {
    return epoch > previous.headEpoch ? [] : [`This machine's record of the store at its last verified start cannot be read, so sessions lost since `
      + `cannot be checked. Run amc verify; if you restored or replaced the evidence on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.`];
  }
  const lost = sessions ? lostSessionFindings(ledger, sessions) : [];
  if (lost.length === 0 || previous.state === "none" || epoch <= previous.summary.headEpoch) return lost;
  process.stderr.write(`[amc] Accepted older head: ${lost.length} session(s) this machine had seen are no longer in the evidence. ${lost.slice(0, 5).join("; ")}\n`);
  return [];
}

function incrementalEligible(workspace: string): boolean {
  const marker = readSessionStoreMarker(workspace);
  return (marker === null || marker === "sqlite") && pathExists(join(workspace, ".amc", "evidence.sqlite")) && !pathExists(jsonlEventsPath(workspace))
    && monitorPinHolds(workspace);
}

/** A monitor pin in the environment is one comparison; a pin that does not hold takes the full check, which reports it. */
function monitorPinHolds(workspace: string): boolean {
  const pin = process.env.AMC_EXPECTED_MONITOR_FINGERPRINT?.trim().toLowerCase();
  if (!pin) return true;
  try { return sha256Hex(Buffer.from(getPublicKeyPem(workspace, "monitor"), "utf8")) === pin; } catch { return false; }
}

/** Whether authenticating before the write lock saves work: only when the start under the lock can then be incremental. */
export function preLockAuthenticationHelps(workspace: string): boolean {
  try { return startAuthenticationPolicy(workspace).mode === "incremental" && incrementalEligible(workspace); } catch { return false; }
}

/** The sessions whose verdict can differ from the marked one, with their complete rows and records. */
function sessionsToJudge(ledger: Ledger, suffix: readonly EvidenceEvent[], sealedAt: number) {
  const db = ledger.db, ids = new Set(suffix.map(row => row.session_id));
  for (const id of db.prepare("SELECT session_id FROM sessions WHERE ended_ts IS NULL OR ended_ts >= ? OR session_seal_sig IS NULL").pluck().all(sealedAt) as string[]) ids.add(id);
  for (const id of db.prepare("SELECT DISTINCT session_id FROM evidence_events WHERE session_id NOT IN (SELECT session_id FROM sessions)").pluck().all() as string[]) ids.add(id);
  const rowsOf = (selected: ReadonlySet<string>) => db.prepare("SELECT * FROM evidence_events WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
    .all(JSON.stringify([...selected])) as EvidenceEvent[];
  let rows = rowsOf(ids);
  // A gateway start row witnesses the seal of another session; judge that session with it.
  const witnessed = [...gatewaySealWitnesses(rows).keys()].filter(id => !ids.has(id));
  if (witnessed.length) { for (const id of witnessed) ids.add(id); rows = rowsOf(ids); }
  const records = (db.prepare("SELECT * FROM sessions WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY started_ts").all(JSON.stringify([...ids])) as SessionRecord[]);
  return { rows, records };
}

function compareMarkedRow(ledger: Ledger, rowsMark: NonNullable<StartMarks["rowsMark"]>, count: number, dense: boolean) {
  const marked = (dense ? ledger.db.prepare("SELECT * FROM evidence_events WHERE rowid = ?").get(rowsMark.sequence)
    : ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid LIMIT 1 OFFSET ?").get(rowsMark.sequence - 1)) as EvidenceEvent | undefined;
  if (marked === undefined) {
    return { mismatch: `The evidence row this machine verified at position ${rowsMark.sequence} is gone: the ledger now holds ${count} rows. `
      + `If you restored an older copy on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.` };
  }
  if (rowDigest(marked) !== rowsMark.sha256) {
    return { mismatch: `Event ${marked.id} differs from the row this machine verified at position ${rowsMark.sequence}. `
      + `If you restored an older copy on purpose, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal.` };
  }
  return { marked };
}

function incrementalCheck(workspace: string, trust: TrustContext, ledger: Ledger, marks: StartMarks): Attempt {
  const { genesis, rowsMark, sessionsMark, fullMark, summaryMark, summary, at } = marks;
  const db = ledger.db;
  if (genesis === undefined) return { reason: "empty-store" };
  if (firstHash(ledger) !== genesis) return { reason: "store-not-eligible" };
  if (rowsMark === null || sessionsMark === null || fullMark === null || summaryMark === null) return { reason: "no-mark" };
  // A full-pass time in the future (a clock set back) never ages, so it counts as stale.
  const age = Date.now() - fullMark.sequence;
  if (age < -60_000) return { reason: "clock-ahead", aheadMs: -age };
  if (age > FULL_START_MAX_AGE_MS) return { reason: "daily-full" };
  const count = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  const last = db.prepare("SELECT max(rowid) FROM evidence_events").pluck().get() as number | null;
  // Positions are row ids only in an append-only store whose row ids run 1..count.
  if (last !== count) return {};
  const { marked, mismatch } = compareMarkedRow(ledger, rowsMark, count, true);
  if (!marked) return { mismatch };
  if (sealedDigest(db.prepare(SEALED_AT).all(sessionsMark.sequence) as SessionRecord[]) !== sessionsMark.sha256) return { reason: "sealed-records-changed" };
  const latest = marks.previous.state === "ok" ? marks.previous.summary : null;
  if (summaryMark.sequence !== rowsMark.sequence || !summary || !latest || !marks.sessions ||
    summary.headEpoch !== marks.epoch || latest.headEpoch !== marks.epoch ||
    summary.streams.evidence.count !== rowsMark.sequence || summary.streams.evidence.head !== marked.event_hash ||
    latest.streams.evidence.count !== rowsMark.sequence || latest.streams.evidence.head !== marked.event_hash) return { reason: "no-summary" };
  const lost = lostSessionFindings(ledger, marks.sessions);
  if (lost.length) {
    const sealed = new Set(sessionsOf(ledger).sealed);
    if (marks.sessions.sealed.some(id => !sealed.has(id))) return { reason: "sealed-records-changed" };
  }

  const suffix = db.prepare("SELECT * FROM evidence_events WHERE rowid > ? ORDER BY rowid").all(rowsMark.sequence) as EvidenceEvent[];
  // Operational (provider-delegated ledger-row) checks continue from the carried point, as a whole pass would.
  const bound = boundProviderKey(workspace, "ledger-row") !== null;
  if (bound !== (summary.operational !== null)) return { reason: "binding-changed" };
  const operational = summary.operational === null ? null : operationalRowProblemsFrom(workspace, ledger, summary.operational, trust);
  if (summary.operational !== null && operational === null) return { reason: "provider-carry-unavailable" };
  const outcomeTable = hasOptionalLegacyTable(db, "outcome_events");
  const outcomes = outcomeTable ? db.prepare("SELECT * FROM outcome_events WHERE rowid > ? ORDER BY rowid").all(summary.streams.outcome.count) as OutcomeEvent[] : [];
  const outcomeTotal = outcomeTable ? db.prepare("SELECT count(*) FROM outcome_events").pluck().get() as number : 0;
  if (outcomeTable && (db.prepare("SELECT coalesce(max(rowid), 0) FROM outcome_events").pluck().get() as number) !== outcomeTotal) return { reason: "store-not-eligible" };
  const hashAt = (table: "evidence_events" | "outcome_events") => db.prepare(`SELECT event_hash FROM ${table} WHERE rowid = ?`).pluck();
  const evidenceAt = hashAt("evidence_events"), outcomeAt = outcomeTable ? hashAt("outcome_events") : null;
  const receipts = receiptRowProblemsFrom(workspace, { evidence: suffix, outcomes }, {
    from: { "sqlite-evidence": summary.streams.evidence, "sqlite-outcome": summary.streams.outcome },
    headAt: (stream, at) => (stream === "sqlite-evidence" ? evidenceAt.get(at) : outcomeAt?.get(at)) as string | undefined,
    total: stream => stream === "sqlite-evidence" ? count : outcomeTotal
  }, trust);
  const errors = [...lost, ...operational?.errors ?? [], ...receipts], known = db.prepare("SELECT 1 FROM evidence_events WHERE event_hash = ? AND rowid <= ? LIMIT 1");
  // The marked row is authenticated again in full (payload, event hash, link to its predecessor, signature, receipt),
  // and its session is judged again with its seal, before the rows after it.
  const before = rowsMark.sequence === 1 ? "GENESIS"
    : db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = ?").pluck().get(rowsMark.sequence - 1) as string | undefined;
  if (before === undefined) return { reason: "no-mark" };
  verifyEvents([marked, ...suffix], workspace, errors, undefined, [], undefined, false,
    { previous: before, knownHash: hash => known.get(hash, rowsMark.sequence) !== undefined });
  const { rows, records } = sessionsToJudge(ledger, [marked, ...suffix], sessionsMark.sequence);
  // A compaction re-checks its delegated rows against the whole store (validateSurfaceCompactions): take the full check.
  if (bound && rows.some(hasOriginCompaction)) return { reason: "provider-compaction" };
  verifySessionChains(ledger, errors, { trust }, rows);
  const cutover = sessionSealVerification(workspace, "sqlite");
  const lastPositions = new Map((db.prepare("SELECT session_id, max(rowid) AS last FROM evidence_events WHERE session_id IN (SELECT value FROM json_each(?)) GROUP BY session_id")
    .all(JSON.stringify([...new Set(rows.map(row => row.session_id))])) as Array<{ session_id: string; last: number }>).map(row => [row.session_id, row.last] as const));
  const atCutover = cutover.cutoverEventCount === null ? undefined
    : db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = ?").pluck().get(cutover.cutoverEventCount) as string | undefined;
  cutover.seed(count, lastPositions, atCutover);
  const { rollbackChecked: _checked, sealStatus: _status, ...sessions } = verifySessions({ workspace, events: rows, sessions: records, cutover }, errors,
    SESSION_STALE_AFTER_MS, { now: Date.now(), legacyStaleAfterMs: GATEWAY_SESSION_STALE_AFTER_MS }, {}, "continuation");
  verifyRuns(ledger, workspace, errors);
  verifyOutcomeEvents(ledger, workspace, errors);
  lastRun = { mode: "incremental", rowsAuthenticated: suffix.length + 1 };
  const next: StartSummary = { v: 1, streams: { evidence: { count, head: suffix.at(-1)?.event_hash ?? marked.event_hash },
    outcome: { count: outcomeTotal, head: outcomes.at(-1)?.event_hash ?? summary.streams.outcome.head } }, sessions: sessionsOf(ledger), headEpoch: summary.headEpoch,
  operational: operational === null ? null : { carry: operational.carry, grants: operational.grants } };
  return { verdict: { chain: { ok: errors.length === 0, errors }, sessions }, state: readMarkState(ledger, next, at) };
}

function tryIncremental(workspace: string, trust: TrustContext): Attempt {
  const policy = startAuthenticationPolicy(workspace);
  if (policy.mode === "full") return { reason: `policy:${policy.reason}` };
  if (!incrementalEligible(workspace)) return { reason: "store-not-eligible" };
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const marks = captureMarks(workspace, trust, ledger);
      return ledger.db.transaction(() => incrementalCheck(workspace, trust, ledger, marks))();
    }
    finally { ledger.close(); }
  } catch { return { reason: "fast-path-error" }; } // any error on the fast path takes the full check
}

/** The start's authentication of the existing SQLite history, incremental past this machine's verified mark. */
export function verifySessionStartHistory(workspace: string, trust: TrustContext): StartVerdict {
  const attempt = tryIncremental(workspace, trust);
  if (attempt.verdict !== undefined) {
    lastFullReason = undefined;
    const invalid = attempt.verdict.chain.ok ? recordMark(workspace, trust, attempt.state, false) : undefined;
    return invalid === undefined ? attempt.verdict : { ...attempt.verdict, chain: { ok: false, errors: [invalid] } };
  }
  lastFullReason = attempt.mismatch === undefined ? attempt.reason ?? "no-mark" : "marked-row-changed";
  let state: MarkState | undefined, rowsAuthenticated = 0, lost: string[] = [];
  let marks: StartMarks | undefined, changed = false;
  const fullPass = () => verifyNativeSessionStart(workspace, { trust, beforeSnapshot: ledger => {
    try { marks = captureMarks(workspace, trust, ledger); } catch { marks = undefined; }
  }, onVerifiedLedger: ledger => {
    if (!marks) {
      lost = ["This machine's record of the store cannot be read, so sessions lost since cannot be checked."];
      return;
    }
    changed = firstHash(ledger) !== marks.genesis;
    if (changed) return;
    lost = lostSinceLastSummary(ledger, marks);
    if (marks.rowsMark && !attempt.mismatch) {
      const count = ledger.db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
      const { mismatch } = compareMarkedRow(ledger, marks.rowsMark, count, false);
      if (mismatch) lost.unshift(mismatch);
    }
    try { state = readMarkState(ledger, startSummaryOf(workspace, ledger, marks.epoch), marks.at); } catch { state = undefined; }
    rowsAuthenticated = state?.count ?? 0;
    noteCheckedRows(ledger, rowsAuthenticated);
  } });
  let full = fullPass();
  // An empty store may have gained its first row. Capture the marks for that row and check again.
  if (changed) full = fullPass();
  if (changed) lost.push("The records changed while AMC checked them. Try again.");
  lastRun = { mode: "full", rowsAuthenticated };
  const errors = [...attempt.mismatch === undefined ? [] : [attempt.mismatch], ...lost, ...full.chain.errors];
  if (errors.length === 0) {
    if (attempt.reason === "clock-ahead") startNewClockEpoch(workspace, attempt.aheadMs ?? 0);
    const invalid = recordMark(workspace, trust, state, true);
    if (invalid !== undefined) errors.push(invalid);
  }
  return { chain: { ok: errors.length === 0, errors }, sessions: full.sessions };
}
