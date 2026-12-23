/**
 * Locating a recorded diagnostic run by id or alias ("latest", "prev").
 *
 * Split from runner.ts with G9-02: these readers SELECT which report a command
 * like `amc report latest` displays — they do not score, which is why they are
 * deliberately permissive where scoring consumers go through
 * `sealedRunReportVerifies` instead. Keeping them in their own module keeps
 * that boundary visible.
 */
import { lstatSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { chosenAgentId } from "../fleet/chosenAgent.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import { containedExists, listContainedDir, readContained, readContainedOrNull } from "../utils/containedFs.js";
import { RunReportReadError } from "./runReportReadError.js";
import { resolveRunAlias } from "./runAliases.js";
import { sealedRunReportVerifies } from "./reportSeal.js";
import { openLedger } from "../ledger/ledger.js";
import { runHashVerificationKeys } from "../ledger/runHashSignature.js";
import { sha256Hex } from "../utils/hash.js";
import type { DiagnosticReport } from "../types.js";

/** A run id names a file (`<runsDir>/<runId>.json`), so nothing that could leave the runs directory is one. */
const RUN_ID = /^[A-Za-z0-9_-]+$/;
const MAX_RUN_REPORT_BYTES = 16 * 1024 * 1024;
const workspaceRelative = (workspace: string, file: string): string => relative(workspace, file).split(sep).join("/");

/** A bounded regular report beneath the workspace, including its agent and runs directories. */
export function readRunReportBytes(workspace: string, file: string): Buffer {
  return readContained(workspace, workspaceRelative(workspace, file), MAX_RUN_REPORT_BYTES);
}

export function runReportFilesIn(workspace: string, dir: string): string[] {
  try {
    return listContainedDir(workspace, workspaceRelative(workspace, dir)).filter(name => name.endsWith(".json")).map(name => join(dir, name));
  } catch {
    throw new RunReportReadError(409, "The stored runs folder could not be read safely.");
  }
}

/** Every run file of this workspace, whoever's it is. A folder that cannot be listed safely adds none. */
function storedRunFiles(workspace: string): string[] {
  const names = (list: () => string[]): string[] => { try { return list(); } catch { return []; } }; // e.g. a file in .amc/agents
  const agents = names(() => listContainedDir(workspace, ".amc/agents")).map((id) => join(workspace, ".amc", "agents", id, "runs"));
  return [join(workspace, ".amc", "runs"), ...agents].flatMap((dir) => names(() => runReportFilesIn(workspace, dir)));
}

/** The run with this id: the named agent's, or with no agent named whoever's it is, because the id names one run. */
export function loadRunReport(workspace: string, runId: string, agentId?: string): DiagnosticReport {
  if (!RUN_ID.test(runId)) throw Object.assign(new RunReportReadError(400, "RUN_ID_INVALID: Supply a run id."), { code: "RUN_ID_INVALID" });
  const fileName = `${runId}.json`;
  const legacy = `.amc/runs/${fileName}`;
  let bytes: Buffer | null;
  try {
    const scoped = workspaceRelative(workspace, join(getAgentPaths(workspace, agentId).runsDir, fileName));
    bytes = readContainedOrNull(workspace, scoped, MAX_RUN_REPORT_BYTES);
    if (bytes === null && scoped !== legacy) bytes = readContainedOrNull(workspace, legacy, MAX_RUN_REPORT_BYTES);
    if (bytes === null && !agentId?.trim()) {
      const elsewhere = storedRunFiles(workspace).find((file) => basename(file) === fileName);
      if (elsewhere) bytes = readContainedOrNull(workspace, workspaceRelative(workspace, elsewhere), MAX_RUN_REPORT_BYTES);
    }
  } catch {
    throw new RunReportReadError(409, "The stored run report could not be read safely.");
  }
  if (bytes === null) throw new RunReportReadError(404, "run report not found");
  let report: unknown;
  try {
    report = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new RunReportReadError(400, "invalid JSON body");
  }
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new RunReportReadError(409, "The stored run report has an invalid format.");
  }
  // The legacy folder also holds default's reports. A recorded owner must match an explicit selection.
  if (agentId?.trim() && "agentId" in report && report.agentId !== resolveAgentId(workspace, agentId)) {
    throw new RunReportReadError(404, "run report not found");
  }
  return report as DiagnosticReport;
}

export interface ResolvedRunReport {
  requestedRunId: string;
  resolvedRunId: string;
  resolvedBy: "exact" | "latest" | "alias" | "prefix";
  alias?: string;
  report: DiagnosticReport;
  /**
   * CLI-04: false when the run's seal does not verify: a hand edit, a file AMC did not write, an unsigned run, or a 1.x
   * run. Its `report` then reads INVALID (or UNSIGNED) with verificationPassed false, so no display says VALID or PASSED.
   * Nothing inside the file decides this: its own status or version could have been edited too.
   */
  sealVerified: boolean;
}

function listRunReportCandidates(workspace: string, agentId?: string): DiagnosticReport[] {
  const resolvedAgentId = resolveAgentId(workspace, agentId);
  const agentPaths = getAgentPaths(workspace, resolvedAgentId);
  const legacyRunsDir = join(workspace, ".amc", "runs");
  const dirs = Array.from(new Set([agentPaths.runsDir, legacyRunsDir]));
  const reports: DiagnosticReport[] = [];

  for (const dir of dirs) {
    for (const file of runReportFilesIn(workspace, dir)) {
      // Deliberately UNVERIFIED: this resolves which report a command like
      // `amc report latest` displays — it selects, it does not score. Refusing
      // unsigned files here would brick lookup on noSign workspaces; scoring
      // consumers go through sealedRunReportVerifies instead (G9-02).
      try {
        const report = JSON.parse(readRunReportBytes(workspace, file).toString("utf8")) as DiagnosticReport;
        if (report.agentId && report.agentId !== resolvedAgentId) {
          continue;
        }
        reports.push(report);
      } catch {
        // Ignore corrupt legacy run files when resolving convenience aliases.
      }
    }
  }

  const recorded = ledgerRunTimes(workspace);
  const time = (report: DiagnosticReport): number => recorded.get(report.runId) ?? report.ts;
  return reports.sort((a, b) => time(b) - time(a));
}

/** When the ledger recorded each run, by run id. Empty when this folder has no ledger that can be read. */
function ledgerRunTimes(workspace: string): ReadonlyMap<string, number> {
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try { return new Map(ledger.listRuns().map((row) => [row.run_id, row.ts])); } finally { ledger.close(); }
  } catch {
    return new Map();
  }
}

/** The run a display command names, never vouched for by its own fields: a seal that fails reads INVALID (CLI-04). */
export function resolveRunReport(workspace: string, runId: string, agentId?: string): ResolvedRunReport {
  const resolved = locateRunReport(workspace, runId, agentId);
  const { report } = resolved;
  if (sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>)) return { ...resolved, sealVerified: true };
  return { ...resolved, sealVerified: false, report: { ...report, status: report.status === "UNSIGNED" ? "UNSIGNED" : "INVALID", verificationPassed: false } };
}

function locateRunReport(workspace: string, runId: string, agentId?: string): Omit<ResolvedRunReport, "sealVerified"> {
  const requestedRunId = runId.trim();
  if (!requestedRunId) {
    throw new Error("runId is required.");
  }

  if (requestedRunId.toLowerCase() === "latest") {
    const meant = resolveAgentId(workspace, chosenAgentId(workspace, agentId)); // "latest" names no run, so somebody's has to be meant
    const report = listRunReportCandidates(workspace, meant)[0]; // the newest, whatever it says about itself
    if (!report) {
      throw new Error(`No diagnostic runs found for agent ${meant}.`);
    }
    return {
      requestedRunId,
      resolvedRunId: report.runId,
      resolvedBy: "latest",
      report
    };
  }

  try {
    const report = loadRunReport(workspace, requestedRunId, agentId);
    return {
      requestedRunId,
      resolvedRunId: report.runId,
      resolvedBy: "exact",
      report
    };
  } catch (error) {
    if (!(error instanceof RunReportReadError && error.statusCode === 404) &&
        (error as NodeJS.ErrnoException | null)?.code !== "RUN_ID_INVALID") throw error;
  }

  const alias = resolveRunAlias(workspace, requestedRunId, agentId);
  if (alias) {
    try {
      const report = loadRunReport(workspace, alias.runId, agentId);
      return { requestedRunId, resolvedRunId: report.runId, resolvedBy: "alias", alias: alias.alias, report };
    } catch (error) {
      if (!(error instanceof RunReportReadError && error.statusCode === 404)) throw error;
      throw new RunReportReadError(404, `Run alias ${JSON.stringify(alias.alias)} points to a missing run.`);
    }
  }

  const ids = agentId?.trim() ? listRunReportCandidates(workspace, agentId).map((row) => row.runId)
    : storedRunFiles(workspace).map((file) => basename(file, ".json"));
  const matches = [...new Set(ids)].filter((id) => id.startsWith(requestedRunId));
  if (matches.length > 1) throw new Error(`Run ID prefix ${JSON.stringify(requestedRunId)} is ambiguous; matched ${matches.length} runs.`);
  if (matches[0] !== undefined) {
    const report = loadRunReport(workspace, matches[0], agentId);
    return { requestedRunId, resolvedRunId: report.runId, resolvedBy: "prefix", report };
  }
  throw new RunReportReadError(404, `No runId found matching ${JSON.stringify(requestedRunId)}.`);
}

/**
 * The ledger rows whose run is `agentId`'s, in the order given. A row does not say whose run it is; its stored report
 * does, so a row without a readable report belongs to nobody here (runIdsWithoutReport names those).
 */
export function runRowsOfAgent<Row extends { run_id: string }>(workspace: string, rows: readonly Row[], agentId: string, limit = Infinity): Row[] {
  const own: Row[] = [];
  for (const row of rows) {
    if (own.length >= limit) break; // each row costs the reading of one report
    try {
      if ((loadRunReport(workspace, row.run_id, agentId).agentId || "default") === agentId) own.push(row);
    } catch { /* no readable report of this agent */ }
  }
  return own;
}

/** The runs in the ledger for which no agent of this workspace has a report file any more. A history names them, not silence. */
export function runIdsWithoutReport(workspace: string, rows: ReadonlyArray<{ run_id: string }>): string[] {
  const stored = new Set(storedRunFiles(workspace).map((file) => basename(file, ".json")));
  return rows.map((row) => row.run_id).filter((id) => !stored.has(id));
}

/**
 * The agent's run files in name order (not time order: runFilesNewestFirst orders by time), in the runs directory the runner writes (getAgentPaths): `.amc/runs`
 * for a root-scoped default agent, `.amc/agents/<id>/runs` otherwise. Every "latest run" reader goes through here.
 */
export function agentRunFiles(workspace: string, agentId: string): string[] {
  return runReportFilesIn(workspace, getAgentPaths(workspace, agentId).runsDir).sort((a, b) => a.localeCompare(b));
}

/** The time a run file records: -Infinity when its content names none, null when the file cannot be read. */
function recordedRunTime(workspace: string, file: string): number | null {
  let bytes: Buffer;
  try { bytes = readRunReportBytes(workspace, file); } catch { return null; }
  try {
    const { ts } = JSON.parse(bytes.toString("utf8")) as { ts?: unknown };
    return typeof ts === "number" ? ts : -Infinity;
  } catch {
    return -Infinity;
  }
}

/**
 * CLI-05: the agent's run files, newest first, not by name (run ids are random UUIDs, so name order is no order). The ledger
 * knows when it recorded a run, so a file (about 2 MB) is read for its own time only when the ledger has no row for it. A
 * file that names no time comes last; equal times fall back to name order. Display only: nothing here is verified.
 * Throws (409) when the folder cannot be listed safely.
 */
function orderedRunFiles(workspace: string, agentId: string) {
  const files = agentRunFiles(workspace, agentId), recorded = files.length > 0 ? ledgerRunTimes(workspace) : new Map<string, number>();
  return files.map(file => {
    const time = recorded.get(basename(file, ".json"));
    // A report opened for its time has already passed the bounded read during selection.
    const fromFile = time === undefined ? recordedRunTime(workspace, file) : undefined;
    return { file, ts: time ?? fromFile ?? -Infinity, fromFile };
  }).sort((a, b) => b.ts - a.ts || b.file.localeCompare(a.file));
}

export function runFilesNewestFirst(workspace: string, agentId: string): string[] {
  return orderedRunFiles(workspace, agentId).map(row => row.file);
}

/** The newest run file, or undefined when there is none that can be read. */
export function latestRunFile(workspace: string, agentId: string): string | undefined {
  try {
    return orderedRunFiles(workspace, agentId).find(({ file, fromFile }) =>
      (fromFile === undefined ? recordedRunTime(workspace, file) : fromFile) !== null)?.file;
  } catch {
    return undefined; // Unlistable directories provide no display candidate.
  }
}

/** The newest run file's id (its name), or null when the agent has none. */
export function latestRunId(workspace: string, agentId: string): string | null {
  const latest = latestRunFile(workspace, agentId);
  return latest ? basename(latest, ".json") : null;
}

/** The newest run file's summary, for the "Latest run" lines and `--run latest`. */
export function latestRunSummary(workspace: string, agentId: string): { runId: string; integrityIndex: number; evidenceCoverage?: number; trustLabel: string } | null {
  try {
    const latest = latestRunFile(workspace, agentId);
    if (!latest) return null;
    const parsed = JSON.parse(readRunReportBytes(workspace, latest).toString("utf8")) as { runId?: string; integrityIndex?: number; evidenceCoverage?: number; trustLabel?: string };
    if (!parsed.runId) return null;
    return { runId: parsed.runId, integrityIndex: Number(parsed.integrityIndex ?? 0), evidenceCoverage: parsed.evidenceCoverage, trustLabel: String(parsed.trustLabel ?? "UNKNOWN") };
  } catch {
    return null;
  }
}

/** A run file the verifying reader refused: unparseable, unsealed, or sealed but failing (tampered). */
export interface RefusedRun {
  file: string;
  /** The ts the file claims, or null when unreadable. Attacker-controlled: never trusted to place a tampered file in time. */
  ts: number | null;
  /** Unreadable, or it carries a seal that fails: evidence of tampering rather than an honest unsigned run. */
  tampered: boolean;
}

/** What one run file's exact bytes (by digest) say under one set of verification keys; it holds no report bytes. */
interface RunFileVerdict {
  /** The file's stat identity, or "" while it changed too recently for its stat to vouch for its bytes. */
  stat: string;
  digest: string;
  keys: string;
  /** The scan that last used it: a scan never evicts verdicts it already used (see `remember`). */
  scan: number;
  verified: boolean;
  head: { ts: number; runId: string };
  refused: RefusedRun;
}

/** One file's verdict in one scan, with its bytes when this scan read them. */
interface ScannedFile { file: string; verdict: RunFileVerdict; bytes: Buffer | null }

// Gates re-read every run file at each currentness check (a passport publication does so hundreds of times). A verdict
// is reused without reading the file while its stat identity is unchanged, and without re-verifying while its digest is.
// ponytail: LRU over verdict count, ~300 bytes each; past MAX_CACHED_VERDICTS files in one scan the extra files miss.
const verdicts = new Map<string, RunFileVerdict>();
export const MAX_CACHED_VERDICTS = 4096;
/** A file changed within this window may change again inside one timestamp tick, so its stat does not vouch for it. */
const RACY_MS = 2_000;
let scans = 0;

function statIdentity(workspace: string, file: string): { key: string; changedMs: number } | null {
  try {
    if (!containedExists(workspace, workspaceRelative(workspace, file))) return null;
    const st = lstatSync(file, { bigint: true });
    return { key: `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`, changedMs: Number(st.ctimeMs > st.mtimeMs ? st.ctimeMs : st.mtimeMs) };
  } catch {
    return null;
  }
}

/** Most recently used last. A full cache evicts its least recently used verdict, unless this scan already used it. */
function remember(file: string, verdict: RunFileVerdict): void {
  verdicts.delete(file);
  if (verdicts.size >= MAX_CACHED_VERDICTS) {
    const [oldest, row] = verdicts.entries().next().value as [string, RunFileVerdict];
    if (row.scan === verdict.scan) return;
    verdicts.delete(oldest);
  }
  verdicts.set(file, verdict);
}

function runFileVerdict(workspace: string, file: string, keys: readonly string[] | null, scan: number, trustStat: boolean): ScannedFile | null {
  const keyText = keys === null ? null : JSON.stringify(keys), known = keyText === null ? undefined : verdicts.get(file);
  const stat = statIdentity(workspace, file);
  const usable = known !== undefined && known.keys === keyText;
  if (trustStat && usable && stat !== null && known.stat === stat.key && known.stat !== "") {
    const verdict = { ...known, scan };
    remember(file, verdict);
    return { file, verdict, bytes: null };
  }
  let bytes: Buffer;
  try {
    bytes = readRunReportBytes(workspace, file);
  } catch {
    return null;
  }
  const digest = sha256Hex(bytes);
  const statKey = stat !== null && stat.changedMs < Date.now() - RACY_MS ? stat.key : "";
  if (usable && known.digest === digest) {
    const verdict = { ...known, stat: statKey, scan };
    remember(file, verdict);
    return { file, verdict, bytes };
  }
  let parsed: Record<string, unknown> | null, unparseable = false;
  try {
    parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown> | null;
  } catch {
    parsed = null; unparseable = true;
  }
  const verified = parsed !== null && typeof parsed === "object" && keys !== null && sealedRunReportVerifies(workspace, parsed, keys);
  const seal = parsed?.runSealSig;
  const verdict: RunFileVerdict = { stat: statKey, digest, keys: keyText ?? "", scan, verified, head: { ts: parsed?.ts as number, runId: parsed?.runId as string },
    refused: unparseable ? { file, ts: null, tampered: true }
      : { file, ts: typeof parsed?.ts === "number" && Number.isFinite(parsed.ts) ? parsed.ts : null,
        tampered: typeof seal === "string" && seal.length > 0 && seal !== "unsigned" } };
  if (keyText !== null) remember(file, verdict);
  return { file, verdict, bytes };
}

/** Every run file's verdict, the sealed ones newest first (the order `scanVerifiedRuns` returns runs in). */
function runFileVerdicts(workspace: string, agentId: string, trustStat: boolean): { sealed: ScannedFile[]; refused: RefusedRun[] } {
  let keys: readonly string[] | null;
  try {
    keys = runHashVerificationKeys(workspace);
  } catch {
    keys = null;
  }
  const scan = ++scans, sealed: ScannedFile[] = [], refused: RefusedRun[] = [];
  let files: string[];
  try { files = agentRunFiles(workspace, agentId); }
  catch { return { sealed, refused: [{ file: getAgentPaths(workspace, agentId).runsDir, ts: null, tampered: true }] }; }
  for (const file of files) {
    const scanned = runFileVerdict(workspace, file, keys, scan, trustStat);
    if (scanned === null) refused.push({ file, ts: null, tampered: true });
    else if (scanned.verdict.verified) sealed.push(scanned);
    else refused.push({ ...scanned.verdict.refused });
  }
  sealed.sort((a, b) => b.verdict.head.ts - a.verdict.head.ts || b.verdict.head.runId.localeCompare(a.verdict.head.runId));
  return { sealed, refused };
}

/**
 * A fresh report for each caller, parsed from bytes whose digest is the verified one; null when the file changed after
 * its stat vouched for it, and the caller then scans again reading every file.
 */
function sealedRun(workspace: string, scanned: ScannedFile): DiagnosticReport | null {
  let bytes = scanned.bytes;
  if (bytes === null) {
    try {
      bytes = readRunReportBytes(workspace, scanned.file);
    } catch {
      return null;
    }
    if (sha256Hex(bytes) !== scanned.verdict.digest) return null;
  }
  return JSON.parse(bytes.toString("utf8")) as DiagnosticReport;
}

/** `pick` over a scan that trusts unchanged stats, or over one that reads every file when a picked file changed since. */
function withSealedRuns<T>(workspace: string, agentId: string,
  pick: (sealed: ScannedFile[], refused: RefusedRun[], read: (row: ScannedFile) => DiagnosticReport) => T): T {
  class Changed extends Error {}
  const read = (row: ScannedFile) => sealedRun(workspace, row) ?? (() => { throw new Changed(); })();
  try {
    const { sealed, refused } = runFileVerdicts(workspace, agentId, true);
    return pick(sealed, refused, read);
  } catch (error) {
    if (!(error instanceof Changed)) throw error;
    const { sealed, refused } = runFileVerdicts(workspace, agentId, false);
    return pick(sealed, refused, (row) => sealedRun(workspace, row)!);
  }
}

/**
 * The seal-only run reader (WP37): the agent's runs whose seal verifies (`sealedRunReportVerifies`), newest first,
 * and every file it refused. The seal is the only check here: nothing binds a run to this agent or to the ledger.
 * Gates and signers read through `latestTrustedRun` / `scanTrustedRuns` (governor/runTrust.ts), which add the agent
 * binding, the ledger anchor and the rollback guard on top; display reads `agentRunFiles`/`loadRunReport`.
 */
export function scanVerifiedRuns(workspace: string, agentId: string): { runs: DiagnosticReport[]; refused: RefusedRun[] } {
  return withSealedRuns(workspace, agentId, (sealed, refused, read) => ({ runs: sealed.map(read), refused }));
}

/** The sealed runs only, newest first; see `scanVerifiedRuns` for the refused files. */
export function listVerifiedRuns(workspace: string, agentId: string): DiagnosticReport[] {
  return scanVerifiedRuns(workspace, agentId).runs;
}

/**
 * Refused runs that block using `selectedTs` as the latest evidence: anything tampered or unreadable (its claimed ts
 * cannot be trusted), and any honest unsigned run newer than the selection. Non-empty means a consumer would roll
 * back to stale evidence, so signing refuses and gates report INSUFFICIENT_EVIDENCE.
 */
export function refusedRunsBlocking(refused: readonly RefusedRun[], selectedTs: number | null): RefusedRun[] {
  return refused.filter((row) => row.tampered || row.ts === null || selectedTs === null || row.ts > selectedTs);
}

/**
 * The newest sealed run, or null with the refused files that block it: a tampered or newer unverifiable run must not
 * silently roll the consumer back to an older sealed run. Seal-only: a gate or signer uses `latestTrustedRun`.
 */
export function latestVerifiedRun(workspace: string, agentId: string): { run: DiagnosticReport | null; blocking: RefusedRun[] } {
  // Only the newest sealed run is parsed for the caller: the rest are read just to order them and find blockers.
  return withSealedRuns(workspace, agentId, (sealed, refused, read) => {
    const blocking = refusedRunsBlocking(refused, sealed[0]?.verdict.head.ts ?? null);
    return { run: blocking.length > 0 || !sealed[0] ? null : read(sealed[0]), blocking };
  });
}

/**
 * `loadRunReport` with the seal checked and the run bound to what was asked: null when it is missing, unreadable, its
 * seal fails, it names another run id, or (given an agent) another agent. Not ledger-anchored: gates and signers use
 * `latestTrustedRun` / `scanTrustedRuns` (governor/runTrust.ts).
 */
export function loadVerifiedRunReport(workspace: string, runId: string, agentId?: string): DiagnosticReport | null {
  try {
    const report = loadRunReport(workspace, runId, agentId);
    if (report.runId !== runId || (agentId !== undefined && report.agentId !== agentId)) return null;
    return sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>) ? report : null;
  } catch {
    return null;
  }
}

/**
 * The newest run for display only (dashboards, `unknowns`, `meta-confidence`, rollup claim lines): the permissive
 * `latest` selection plus whether its seal verifies, so the caller labels an unverified run. Never feed it to a gate or
 * a signer; those use `latestTrustedRun` (governor) or `latestVerifiedRun`.
 */
export function latestDisplayRun(workspace: string, agentId: string): { report: DiagnosticReport; verified: boolean } | null {
  let report: DiagnosticReport;
  try {
    report = resolveRunReport(workspace, "latest", agentId).report;
  } catch {
    return null;
  }
  return { report, verified: sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>) };
}
