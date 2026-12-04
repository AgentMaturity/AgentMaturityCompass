/**
 * HL-47 (b): `amc eval suite verify`. A results file passes when its signed rows and digests verify
 * (verifyEvaluatedResults) and every number re-derives from what its attempts store (deriveRun). `--all` also reads
 * every stored results file and recounts every sealed run from its signed rows alone; a run with no stored file is
 * listed as not stored, which is not a failure.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { sealedSessionIds } from "./evalAudit.js";
import { verdictsDigest, verifyEvaluatedResults } from "./evaluatorRecord.js";
import { deriveRun, recountRuns, type LedgerRun } from "./resultsDerivation.js";
import { readNoFollow } from "./resumableRun.js";

/** Results files are read without following a link, at most this many bytes. */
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

const jsonFiles = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).sort().map((name) => join(dir, name)) : [];

/** The results files AMC keeps: `.amc/eval/runs/<key>/results.json`, evolve runs and placed validation results. */
export function storedResultFiles(workspace: string): string[] {
  const amc = join(workspace, ".amc");
  const runs = join(amc, "eval", "runs"), evolve = join(amc, "evolve");
  return [
    ...(existsSync(runs) ? readdirSync(runs).sort().map((key) => join(runs, key, "results.json")).filter((path) => existsSync(path)) : []),
    ...(existsSync(evolve) ? readdirSync(evolve).sort().flatMap((loop) => jsonFiles(join(evolve, loop, "runs"))) : []),
    ...jsonFiles(join(amc, "validation", "suite-results"))
  ];
}

/** Every sealed run recounted from the verified ledger's signed rows. */
export function ledgerRuns(workspace: string): LedgerRun[] {
  const audits = readBudgetEvents(workspace).filter((row) => row.event_type === "audit").map((row) => ({ sessionId: row.session_id, meta: budgetMeta(row) }));
  return recountRuns(audits, sealedSessionIds(workspace), verdictsDigest);
}
