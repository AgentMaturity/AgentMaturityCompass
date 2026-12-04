/**
 * HL-47 (b): `amc eval suite verify`. A results file passes when its signed rows and digests verify
 * (verifyEvaluatedResults) and every number re-derives from what its attempts store (deriveRun). `--all` also reads
 * every stored results file and recounts every sealed run from its signed rows alone; a run with no stored file is
 * listed as not stored, which is not a failure.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { readEventPayload } from "../session/eventPayload.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { sealedSessionIds } from "./evalAudit.js";
import { MAX_QUOTE_SOURCE_BYTES, quoteVerdict, type CheckResult, type FileRead } from "./evaluatorChecks.js";
import { readHostileFile } from "./hostileRead.js";
import { verdictsDigest, verifyEvaluatedResults } from "./evaluatorRecord.js";
import { deriveRun, recountRuns, type LedgerRun } from "./resultsDerivation.js";
import { readNoFollow } from "./resumableRun.js";

const MAX_RESULTS_BYTES = 64 * 1024 * 1024;

export interface FileCheck { readonly path: string; readonly runId: string | null; readonly problems: readonly string[] }

/** Signature and digest problems, then every field that does not re-derive (`derived:<field>`). */
export function verifyResultsFile(workspace: string, path: string): FileCheck {
  let json: string, parsed: { runId?: unknown };
  try { json = readNoFollow(path, MAX_RESULTS_BYTES) ?? ""; parsed = JSON.parse(json) as { runId?: unknown }; } catch (error) {
    return { path, runId: null, problems: [`unreadable: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const runId = typeof parsed.runId === "string" ? parsed.runId : null;
  const problems: string[] = [];
  try { problems.push(...verifyEvaluatedResults(workspace, json).problems); } catch (error) { problems.push(`ledger: ${error instanceof Error ? error.message : String(error)}`); }
  try { problems.push(...deriveRun(parsed as Parameters<typeof deriveRun>[0]).map((field) => `derived:${field}`)); } catch (error) {
    problems.push(`derived: the file's shape cannot be re-derived (${error instanceof Error ? error.message : String(error)})`);
  }
  try { problems.push(...quoteProblems(workspace, parsed as StoredRun)); } catch (error) {
    problems.push(`derived: a quote check cannot be graded again (${error instanceof Error ? error.message : String(error)})`);
  }
  return { path, runId, problems };
}

type StoredInput = { sha256?: string; absent?: true; refused?: string };
interface StoredRun { readonly tasks?: ReadonlyArray<{ readonly taskId: string; readonly attempts: ReadonlyArray<{ readonly attempt: number; readonly sessionId?: string | null; readonly answer?: { ref: string | null; sha256: string | null };
  readonly inputs?: { files: Record<string, StoredInput> } | null; readonly criteria?: ReadonlyArray<{ readonly id: string; readonly checks: readonly CheckResult[] }> }> }> }

/** Quote checks that ran nothing of their own, by reason and the only status that reason has: an unsealed session, a silent pushback, a check that threw. */
const QUOTE_UNGRADED: Readonly<Record<string, string>> = { "session-not-sealed": "error", "no-text-after-pushback": "fail", "check-error": "error" };

/**
 * HL-50: every quote check graded again from what the attempt kept: its answer (the signed session row) and its source
 * (the input store). A pass, fail or not-run must match in status, reason, detail and reference; an error in status and reason.
 */
function quoteProblems(workspace: string, run: StoredRun): string[] {
  const problems: string[] = [];
  let rows: ReturnType<typeof readBudgetEvents> | null = null;
  const answerText = (answer: { ref: string | null; sha256: string | null } | undefined, sessionId: string | null | undefined): string | null => {
    if (answer === undefined || answer.sha256 === null || answer.ref === null) return null;
    // The kept answer counts only when it is a row of this attempt's own session.
    const named = /^session:(.+)#([^#]+)$/.exec(answer.ref);
    if (named === null || sessionId == null || named[1] !== sessionId) throw new Error(`the answer ${answer.ref} is not a row of this attempt's session`);
    const rowId = named[2]!;
    const row = (rows ??= readBudgetEvents(workspace)).find((event) => event.id === rowId && event.session_id === sessionId && event.payload_sha256 === answer.sha256);
    const payload = row === undefined ? null : readEventPayload(workspace, row);
    if (payload === null || payload.status !== "ok" || sha256Hex(payload.bytes) !== answer.sha256) throw new Error(`the answer ${answer.ref} cannot be read as recorded`);
    return payload.bytes.toString("utf8");
  };
  const source = (input: StoredInput | undefined): FileRead => {
    if (input === undefined) throw new Error("the quote source is not in the attempt's inputs");
    if (input.absent === true) return { kind: "absent" };
    if (input.refused !== undefined) return { kind: "error", reason: input.refused, detail: "" };
    const read = readHostileFile(join(workspace, ".amc", "eval", "inputs"), String(input.sha256), MAX_QUOTE_SOURCE_BYTES);
    if (read.kind === "error") return read;
    if (read.kind !== "ok" || sha256Hex(read.bytes) !== input.sha256) throw new Error(`the kept input ${String(input.sha256).slice(0, 16)}… is missing or changed`);
    return { kind: "ok", bytes: read.bytes, sha256: input.sha256, mode: read.mode };
  };
  for (const task of run.tasks ?? []) for (const attempt of task.attempts) for (const criterion of attempt.criteria ?? []) criterion.checks.forEach((check, index) => {
    if (check.type !== "quote" || QUOTE_UNGRADED[check.reason] === check.status) return;
    const at = `derived:tasks.${task.taskId}.attempts.${attempt.attempt}.criteria.${criterion.id}.checks.${index}`;
    try {
      if (check.quote === undefined) throw new Error("the check does not record its file, marker and minChars");
      const spec = check.quote;
      // The text reference is the answer's row; with no answer row the run named the session's row range, kept as stored.
      const derived = quoteVerdict(spec, answerText(attempt.answer, attempt.sessionId), attempt.answer?.ref ?? check.ref, () => source(attempt.inputs?.files[spec.file]));
      const fields = (result: CheckResult) => derived.status === "error" ? { status: result.status, reason: result.reason }
        : { status: result.status, reason: result.reason, detail: result.detail, ref: result.ref, quote: result.quote };
      if (canonicalize(fields(check)) !== canonicalize(fields(derived))) problems.push(at);
    } catch (error) { problems.push(`${at} (${error instanceof Error ? error.message : String(error)})`); }
  });
  return problems;
}

/** R2: what a walk found: an entry that is a symbolic link is skipped and named, at every level. */
interface Walk { readonly files: string[]; readonly skipped: string[] }
const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
/** The entries of a real folder (not a link), or none; links among them are kept for the caller to skip. */
function entries(dir: string, walk: Walk): string[] {
  if (isLink(dir)) { walk.skipped.push(dir); return []; }
  return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true ? readdirSync(dir).sort().map((name) => join(dir, name)) : [];
}
/** A results file that exists and is not a link is kept; a link is skipped and named. */
function keep(path: string, walk: Walk): void {
  if (isLink(path)) walk.skipped.push(path);
  else if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === true) walk.files.push(path);
}

/** The results files AMC keeps: `.amc/eval/runs/<key>/results.json`, evolve runs and placed validation results. */
export function storedResultFiles(workspace: string): Walk {
  const amc = join(workspace, ".amc");
  const walk: Walk = { files: [], skipped: [] };
  for (const dir of entries(join(amc, "eval", "runs"), walk)) {
    if (isLink(dir)) walk.skipped.push(dir); else keep(join(dir, "results.json"), walk);
  }
  for (const loop of entries(join(amc, "evolve"), walk)) for (const file of entries(join(loop, "runs"), walk)) if (file.endsWith(".json")) keep(file, walk);
  for (const file of entries(join(amc, "validation", "suite-results"), walk)) if (file.endsWith(".json")) keep(file, walk);
  return walk;
}

/** Every sealed run recounted from the verified ledger's signed rows. */
export function ledgerRuns(workspace: string): LedgerRun[] {
  const audits = readBudgetEvents(workspace).filter((row) => row.event_type === "audit").map((row) => ({ sessionId: row.session_id, meta: budgetMeta(row) }));
  return recountRuns(audits, sealedSessionIds(workspace), verdictsDigest);
}
