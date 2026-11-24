import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadAssuranceSummary } from "../../src/diagnostic/assuranceSummary.js";
import { generateL5DeltaReport } from "../../src/diagnostic/l5DeltaReport.js";
import * as resolution from "../../src/diagnostic/runReportResolution.js";
import { lastDriftCheckSummary, runDriftCheck, writeDriftCheckReport } from "../../src/drift/driftDetector.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { latestTrustedRun, scanTrustedRuns } from "../../src/governor/runTrust.js";
import { openLedger } from "../../src/ledger/ledger.js";
import * as containedFs from "../../src/utils/containedFs.js";
import * as fsHelpers from "../../src/utils/fs.js";
import { initWorkspace } from "../../src/workspace.js";
import { observedRunReport, writeSealedRun } from "../helpers/actionPolicyFixtures.js";

const roots: string[] = [];
function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-report-siblings-")));
  roots.push(root);
  return root;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** An unexpected unbounded read fails before reaching the filesystem. All inputs here are ordinary fixture files. */
function forbidRawRead(file: string) {
  const read = fsHelpers.readUtf8;
  return vi.spyOn(fsHelpers, "readUtf8").mockImplementation((path) => {
    if (path === file) throw new Error("Unexpected unbounded report read");
    return read(path);
  });
}

it("reads the selected L5 report through the bounded reader", () => {
  const root = workspace(), file = join(root, ".amc", "runs", "current.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ runId: "current", questionScores: [] }));
  vi.spyOn(resolution, "latestRunFile").mockReturnValue(file);
  forbidRawRead(file);
  expect(generateL5DeltaReport({ workspace: root, agentId: "default" }).runId).toBe("current");
});

it("checks the seal of an assurance report after a bounded read", () => {
  const root = workspace(), file = join(root, ".amc", "reports", "assurance", "unsigned.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ts: 1 }));
  const raw = forbidRawRead(file);
  expect(loadAssuranceSummary(root, "default", 0, 2).unverifiableReports).toEqual([file]);
  expect(raw).not.toHaveBeenCalledWith(file);
});

it("names a listed assurance report when its bounded read is refused", () => {
  const root = workspace(), file = join(root, ".amc", "reports", "assurance", "unreadable.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "{}");
  vi.spyOn(resolution, "readRunReportBytes").mockImplementationOnce(() => { throw new Error("report unreadable"); });
  expect(loadAssuranceSummary(root, "default", 0, 2).unverifiableReports).toEqual([file]);
});

it("withholds assurance and display scores when the reports directory cannot be listed", () => {
  const root = workspace(), dir = join(root, ".amc", "reports", "assurance");
  mkdirSync(dirname(dir), { recursive: true });
  writeFileSync(dir, "not a directory");
  expect(loadAssuranceSummary(root, "default", 0, 2).unverifiableReports).toEqual([dir]);
  vi.spyOn(resolution, "latestRunFile").mockImplementationOnce(() => { throw new Error("directory unavailable"); });
  expect(generateL5DeltaReport({ workspace: root, agentId: "default" }).runId).toBeNull();
});

it("checks another agent's ledger run against bounded report bytes", () => {
  const root = workspace();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "sibling-report-test");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  writeSealedRun(root, observedRunReport("default"));
  const other = writeSealedRun(root, { ...observedRunReport("other"), runId: "other.run" });
  const file = join(getAgentPaths(root, "other").runsDir, `${other.runId}.json`);
  forbidRawRead(file);
  expect(latestTrustedRun(root, "default")).toMatchObject({ refusal: null, run: { agentId: "default" } });
  const listDirectory = containedFs.listContainedDir;
  vi.spyOn(containedFs, "listContainedDir").mockImplementation((workspace, dir) => {
    if (dir !== ".amc/agents") return listDirectory(workspace, dir);
    throw new Error("fleet directory unavailable");
  });
  expect(latestTrustedRun(root, "default").refusal).toContain("no matching run file");
});

it("refuses to open a nested path supplied as a ledger run ID", () => {
  const root = workspace();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "sibling-report-test");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  writeSealedRun(root, observedRunReport("default"));
  const ledger = openLedger(root);
  try {
    const row = ledger.listRuns()[0]!;
    ledger.insertRun({ ...row, run_id: "folder/run", ts: row.ts + 1 });
  } finally { ledger.close(); }
  const checked = vi.spyOn(resolution, "readRunReportBytes").mockImplementation(() => { throw new Error("unexpected lookup"); });
  expect(latestTrustedRun(root, "default").refusal).toContain("no matching run file");
  expect(checked).not.toHaveBeenCalled();
});

it("withholds the history when its directory can no longer be listed after verification", () => {
  const root = workspace();
  vi.spyOn(resolution, "agentRunFiles").mockImplementationOnce(() => { throw new Error("directory unavailable"); });
  const history = scanTrustedRuns(root, "default");
  expect(history.runs).toEqual([]);
  expect(history.untrusted).toContain("the run directory could not be read to check run history");
});

it("withholds a drift comparison if a verified report cannot be reread as bounded data", async () => {
  const root = workspace();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "sibling-report-test");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const run = writeSealedRun(root, observedRunReport("default"));
  const file = join(getAgentPaths(root, "default").runsDir, `${run.runId}.json`);
  const unsigned = join(dirname(file), "never-trusted.json");
  writeFileSync(unsigned, JSON.stringify({ runId: "never-trusted", ts: 0, runSealSig: "unsigned" }));
  const raw = forbidRawRead(file);
  const checked = vi.spyOn(resolution, "readRunReportBytes").mockImplementationOnce(() => { throw new Error("report unavailable"); });
  const result = await runDriftCheck({ workspace: root, agentId: "default" });
  expect(result.triggered).toBe(false);
  expect(result.reasons).toEqual(["INSUFFICIENT_EVIDENCE: verified run files changed or could not be read; drift not evaluated"]);
  expect(raw).not.toHaveBeenCalledWith(file);
  expect(checked).not.toHaveBeenCalledWith(root, unsigned);
  expect(lastDriftCheckSummary(root, "default")).toEqual({ incidentId: null, activeFreeze: false });
  const output = writeDriftCheckReport({ workspace: root, outFile: "drift.md", result });
  expect(readFileSync(output, "utf8")).toContain(result.reasons[0]);
});
