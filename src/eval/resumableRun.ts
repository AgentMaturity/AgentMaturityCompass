/**
 * HL-48: an eval suite run that can be resumed after an interruption.
 *
 * A run is keyed by the canonical digest of everything that decides its attempts (suite and fixture digests, the
 * route, step limit, agent, grader mode, attempts per task, task selection, persona, judge route and the evaluator
 * digest) and kept under `.amc/eval/runs/<key>/`. The run id is random when the key's folder is first made and reused
 * afterwards, so trial ids keep their `<runId>:<task>:<n>` form.
 *
 * Each attempt that is done is written to `attempts/<name>.json` when it settles, then a sealed bookkeeping session
 * `eval-attempt-<runId>-<name>-<record digest>` binds the record's digest in an `EVAL_ATTEMPT_SETTLED` row. A rerun reuses an attempt
 * only when that row, the record digest and the attempt's sealed agent session all check and the record is done. An
 * attempt that ended on a provider-side failure is not done: the run stops there (`EvalRunInterrupted`), and no results
 * file, evaluator session or run row is written, so a partial run is never a signed result.
 */
import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, renameSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { readBoundedBytes, writeFileAtomic } from "../utils/fs.js";
import { appendSealedEvalAudit, sealedSessionIds } from "./evalAudit.js";
import { PROVIDER_FAILURE_CODES } from "./resultsDerivation.js";

const EVAL_ATTEMPT_SETTLED_AUDIT = "EVAL_ATTEMPT_SETTLED";
const RUN_SCHEMA = "amc.eval-run/v1";

/** What a settled attempt keeps: the shape `runAttempt` returns. */
export interface SettledAttempt<R, E, C> { readonly record: R; readonly evaluation: E; readonly cost: C }
interface DoneFacts { readonly outcome: string; readonly failureCode?: string | null; readonly turnStarted?: boolean }

export interface RunStore { readonly key: string; readonly dir: string; readonly runId: string; readonly createdAt: number }

/** The run stopped on a provider-side failure; the attempts settled so far are kept for a rerun of the same command. */
export class EvalRunInterrupted extends Error {
  constructor(readonly runId: string, readonly key: string, readonly failureCode: string, readonly taskId: string, readonly attempt: number) {
    super(`eval run ${runId} stopped at ${taskId}#${attempt} on a provider-side failure (${failureCode}); no results were written`);
    this.name = "EvalRunInterrupted";
  }
}

export const runKey = (inputs: Record<string, unknown>): string => sha256Hex(canonicalize(inputs));

const KEY = /^[0-9a-f]{64}$/;
/** The run id format `openRunStore` generates. */
const RUN_ID = /^[0-9a-f]{16}$/;
const MAX_RUN_JSON_BYTES = 64 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
const newRunId = (): string => randomUUID().replace(/-/g, "").slice(0, 16);

/** Refuses a symbolic link at `path` (absent is fine). */
function refuseLink(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) throw new Error(`${path} is a symbolic link; eval run state is not read through links`);
}

/** A regular file read without following a link, at most `max` bytes; null when absent; throws on a link, a non-file or an oversize file. */
export function readNoFollow(path: string, max: number): string | null {
  if (!existsSync(path) && lstatSync(path, { throwIfNoEntry: false }) === undefined) return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    const bytes = readBoundedBytes(fd, max);
    if (bytes === null) throw new Error(`${path} is larger than ${max} bytes`);
    return bytes.toString("utf8");
  } finally { closeSync(fd); }
}

/** run.json: `{ runId, createdAt }` checked strictly, or null when absent; a bad or unreadable file throws its reason. */
function readRunRecord(path: string): { runId: string; createdAt: number } | null {
  const text = readNoFollow(path, MAX_RUN_JSON_BYTES);
  if (text === null) return null;
  const parsed = JSON.parse(text) as { runId?: unknown; createdAt?: unknown } | null;
  const runId = parsed?.runId, createdAt = parsed?.createdAt;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) throw new Error("runId is not 16 lowercase hex digits");
  if (typeof createdAt !== "number" || !Number.isSafeInteger(createdAt) || createdAt < 0) throw new Error("createdAt is not a non-negative integer");
  return { runId, createdAt };
}

/** Done: completed, or ended on something other than a provider failure or a harness that never started the turn. */
function attemptDone(record: DoneFacts): boolean {
  if (record.outcome === "completed") return true;
  const code = record.failureCode ?? null;
  if (code !== null) return !PROVIDER_FAILURE_CODES.includes(code);
  return record.turnStarted === true;
}

export const providerFailureOf = (record: DoneFacts): string | null =>
  record.failureCode !== undefined && record.failureCode !== null && PROVIDER_FAILURE_CODES.includes(record.failureCode) ? record.failureCode : null;

const attemptName = (taskId: string, attempt: number): string => sha256Hex(`${taskId}\0${attempt}`).slice(0, 16);
/** Named by the record's digest too, so an attempt run again after its settled record failed a check settles under a new session. */
export const settleSessionId = (runId: string, taskId: string, attempt: number, recordSha256: string): string =>
  `eval-attempt-${runId}-${attemptName(taskId, attempt)}-${recordSha256.slice(0, 16)}`;
const attemptPath = (store: RunStore, taskId: string, attempt: number): string => join(store.dir, "attempts", `${attemptName(taskId, attempt)}.json`);
const resultsPath = (store: RunStore): string => join(store.dir, "results.json");

/**
 * The key's folder, made with a new random run id, or the one an earlier run of the same key left. A key whose run
 * completed is refused unless `fresh`; `fresh` keeps the old folder as `<key>.<oldRunId>` and starts over.
 */
export function openRunStore(workspace: string, inputs: Record<string, unknown>, fresh: boolean): RunStore {
  const key = runKey(inputs);
  if (!KEY.test(key)) throw new Error("internal: eval run key is not a sha256 digest");
  const root = join(workspace, ".amc", "eval", "runs");
  const dir = join(root, key);
  refuseLink(root);
  refuseLink(dir);
  const recordPath = join(dir, "run.json");
  let existing: { runId: string; createdAt: number } | null, bad: string | null = null;
  try { existing = readRunRecord(recordPath); } catch (error) { existing = null; bad = error instanceof Error ? error.message : String(error); }
  if (bad !== null && !fresh) throw new Error(`${recordPath} is not a valid eval run record (${bad}); add --fresh to start this run over (the folder is kept aside)`);
  if (existing !== null && !fresh) {
    const store = { key, dir, runId: existing.runId, createdAt: existing.createdAt };
    refuseLink(join(dir, "attempts"));
    if (existsSync(resultsPath(store))) throw new Error(`this run (key ${key.slice(0, 16)}…, run ${existing.runId}) already completed; add --fresh to run it again from the start`);
    return store;
  }
  if (existing !== null || bad !== null) {
    // A bad record names nothing read from it: the folder is kept aside under a name made now, beside it in the runs folder.
    const aside = join(root, `${key}.${existing?.runId ?? newRunId()}`);
    if (lstatSync(aside, { throwIfNoEntry: false }) !== undefined) throw new Error(`${aside} already exists; move it before --fresh`);
    renameSync(dir, aside);
  }
  refuseLink(join(dir, "attempts"));
  mkdirSync(join(dir, "attempts"), { recursive: true, mode: 0o700 });
  const store = { key, dir, runId: newRunId(), createdAt: Date.now() };
  writeFileAtomic(join(dir, "run.json"), JSON.stringify({ schema: RUN_SCHEMA, runId: store.runId, createdAt: store.createdAt, key, keyInputs: inputs }, null, 2), 0o600);
  return store;
}

/** Writes a done attempt's record, then the sealed row binding its digest. An attempt that is not done is not settled. */
export function settleAttempt<R extends DoneFacts, E, C>(workspace: string, store: RunStore, suiteSha256: string, taskId: string, attempt: number, run: SettledAttempt<R, E, C>): void {
  if (!attemptDone(run.record)) return;
  const bytes = JSON.stringify(run);
  const recordSha256 = sha256Hex(bytes);
  writeFileAtomic(attemptPath(store, taskId, attempt), bytes, 0o600);
  appendSealedEvalAudit(workspace, settleSessionId(store.runId, taskId, attempt, recordSha256), suiteSha256,
    { trustTier: "OBSERVED", auditType: EVAL_ATTEMPT_SETTLED_AUDIT, runId: store.runId, taskId, attempt, recordSha256 });
}

/** A key whose run row is already recorded (sealed `eval-suite-<runId>`) completed, even if its results.json was lost. */
export function refuseRecordedRun(store: RunStore, ledger: ReturnType<typeof settledLedger>): void {
  if (ledger.sealed.has(`eval-suite-${store.runId}`)) {
    throw new Error(`this run (key ${store.key.slice(0, 16)}…, run ${store.runId}) already completed; add --fresh to run it again from the start`);
  }
}

/** The verified ledger facts a rerun checks, read once. */
export function settledLedger(workspace: string): { readonly rows: ReturnType<typeof readBudgetEvents>; readonly sealed: ReadonlySet<string> } {
  return { rows: readBudgetEvents(workspace), sealed: sealedSessionIds(workspace) };
}

/** A settled attempt whose sealed row, record digest and sealed agent session all check and which is done; else null. */
export function loadSettled<R extends DoneFacts & { readonly sessionId: string | null }, E, C>(store: RunStore, taskId: string, attempt: number,
  ledger: ReturnType<typeof settledLedger>): SettledAttempt<R, E, C> | null {
  const path = attemptPath(store, taskId, attempt);
  const bytes = readNoFollow(path, MAX_RECORD_BYTES);
  if (bytes === null) return null;
  const recordSha256 = sha256Hex(bytes);
  const session = settleSessionId(store.runId, taskId, attempt, recordSha256);
  const bound = ledger.sealed.has(session) && ledger.rows.some((row) => {
    if (row.session_id !== session || row.event_type !== "audit") return false;
    const meta = budgetMeta(row);
    return meta.auditType === EVAL_ATTEMPT_SETTLED_AUDIT && meta.runId === store.runId && meta.taskId === taskId && meta.attempt === attempt && meta.recordSha256 === recordSha256;
  });
  if (!bound) return null;
  const run = JSON.parse(bytes) as SettledAttempt<R, E, C>;
  return run.record.sessionId !== null && ledger.sealed.has(run.record.sessionId) && attemptDone(run.record) ? run : null;
}

export function writeRunResults(store: RunStore, json: string): void {
  writeFileAtomic(resultsPath(store), json, 0o600);
}
