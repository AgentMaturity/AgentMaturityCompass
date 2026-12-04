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
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { writeFileAtomic } from "../utils/fs.js";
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

/** Done: completed, or ended on something other than a provider failure or a harness that never started the turn. */
export function attemptDone(record: DoneFacts): boolean {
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
  const root = join(workspace, ".amc", "eval", "runs");
  const dir = join(root, key);
  const existing = existsSync(join(dir, "run.json")) ? JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as { runId: string; createdAt: number } : null;
  if (existing !== null && !fresh) {
    const store = { key, dir, runId: existing.runId, createdAt: existing.createdAt };
    if (existsSync(resultsPath(store))) throw new Error(`this run (key ${key.slice(0, 16)}…, run ${existing.runId}) already completed; add --fresh to run it again from the start`);
    return store;
  }
  if (existing !== null) renameSync(dir, `${dir}.${existing.runId}`);
  mkdirSync(join(dir, "attempts"), { recursive: true, mode: 0o700 });
  const store = { key, dir, runId: randomUUID().replace(/-/g, "").slice(0, 16), createdAt: Date.now() };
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

/** The verified ledger facts a rerun checks, read once. */
export function settledLedger(workspace: string): { readonly rows: ReturnType<typeof readBudgetEvents>; readonly sealed: ReadonlySet<string> } {
  return { rows: readBudgetEvents(workspace), sealed: sealedSessionIds(workspace) };
}

/** A settled attempt whose sealed row, record digest and sealed agent session all check and which is done; else null. */
export function loadSettled<R extends DoneFacts & { readonly sessionId: string | null }, E, C>(store: RunStore, taskId: string, attempt: number,
  ledger: ReturnType<typeof settledLedger>): SettledAttempt<R, E, C> | null {
  const path = attemptPath(store, taskId, attempt);
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path, "utf8");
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
