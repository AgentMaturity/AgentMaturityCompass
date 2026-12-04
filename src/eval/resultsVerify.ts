/**
 * HL-47 (b): `amc eval suite verify`. A results file passes when its signed rows and digests verify
 * (verifyEvaluatedResults) and every number re-derives from what its attempts store (deriveRun). `--all` also reads
 * every stored results file and recounts every sealed run from its signed rows alone; a run with no stored file is
 * listed as not stored, which is not a failure.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { sealedSessionIds } from "./evalAudit.js";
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
  return { path, runId, problems };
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
