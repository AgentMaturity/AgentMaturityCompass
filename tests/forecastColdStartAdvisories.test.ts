import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { writeAnchoredRun } from "./helpers/sealedRun.js";
import { initWorkspace } from "../src/workspace.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import type { DiagnosticReport, LayerName } from "../src/types.js";
import { forecastRefreshCli, forecastSchedulerRunNowCli } from "../src/forecast/forecastCli.js";
import { calculateForecast } from "../src/forecast/forecastEngine.js";
import { generateAdvisories } from "../src/forecast/advisoryGenerator.js";
import { listAdvisories } from "../src/forecast/forecastStore.js";
import type { AdvisoryRecord } from "../src/forecast/forecastSchema.js";

/**
 * T-145 (G-104): a workspace with only its first baseline run opened with two critical advisories that came from no
 * agent action. While observed runs are below the signed policy's minimum, "not enough evidence yet" is information;
 * a gate reason that says an input was wrong, or one AMC does not know, stays critical.
 */
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-cold-start-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "cold-start-test-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

const NOT_ENOUGH = /^Not enough evidence yet to forecast \(\d+ of \d+ observed runs\)\.$/;
const critical = (rows: AdvisoryRecord[]) => rows.filter((row) => row.severity === "CRITICAL");
const blocked = (rows: AdvisoryRecord[]) => rows.filter((row) => row.summary === "Forecast blocked due to insufficient trusted evidence.");

/** A sealed, ledger-anchored run; the defaults are a verified run with no accepted evidence (no evidence yet). */
function writeRun(workspace: string, runId: string, ts: number, over: Partial<DiagnosticReport> & { overall?: number } = {}): void {
  const { overall = 0, ...fields } = over;
  const run: DiagnosticReport = {
    agentId: "default", runId, ts, windowStartTs: ts - 7 * 86_400_000, windowEndTs: ts,
    status: "VALID", verificationPassed: true, trustBoundaryViolated: false, trustBoundaryMessage: null,
    integrityIndex: 0, trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS", targetProfileId: "default",
    layerScores: (["Strategic Agent Operations", "Leadership & Autonomy", "Culture & Alignment", "Resilience", "Skills"] as LayerName[])
      .map((layerName) => ({ layerName, avgFinalLevel: overall, confidenceWeightedFinalLevel: overall })),
    questionScores: questionBank.map((question) => ({ questionId: question.id, claimedLevel: Math.round(overall), supportedMaxLevel: Math.round(overall),
      finalLevel: Math.round(overall), confidence: 0.5, evidenceEventIds: [], flags: [], narrative: "fixture" })),
    inflationAttempts: [], unsupportedClaimCount: 0, contradictionCount: 0, correlationRatio: null, invalidReceiptsCount: 0,
    correlationWarnings: [], evidenceCoverage: 0, evidenceTrustCoverage: { observed: 0, attested: 0, selfReported: 0 },
    targetDiff: [], prioritizedUpgradeActions: [], evidenceToCollectNext: [], runSealSig: "fixture", reportJsonSha256: "fixture",
    ...fields
  };
  writeAnchoredRun(workspace, getAgentPaths(workspace, "default").runsDir, run);
}

/** Evidence that passes every gate: observed, correlated, integrity above the minimum. */
const strong = { status: "VALID" as const, integrityIndex: 0.95, trustLabel: "HIGH TRUST" as const, evidenceCoverage: 1, correlationRatio: 0.97,
  evidenceTrustCoverage: { observed: 0.95, attested: 0.05, selfReported: 0 } };

function agentForecast(workspace: string) {
  return calculateForecast({ workspace, scope: { type: "AGENT", id: "default" } });
}

describe("cold start: a new workspace raises no critical advisory until evidence exists", () => {
  test("first baseline run, refreshed the way the scheduler does: no critical advisory, one not-enough-evidence note per scope", async () => {
    const ws = newWorkspace();
    const run = await runDiagnostic({ workspace: ws, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    // The real first run: its ledger is intact but the monitor key is not pinned, and no evidence was accepted.
    expect(run.ledgerUnpinnedOnly).toBe(true);
    expect(run.evidenceReadiness?.reasonCodes).toContain("NO_ACCEPTED_EVIDENCE");
    // Its observed share is 1: the share counts the window's recorded events (all observed), not accepted evidence.
    expect(run.evidenceTrustCoverage.observed).toBe(1);

    forecastSchedulerRunNowCli({ workspace: ws });
    const rows = listAdvisories(ws);
    expect(critical(rows)).toEqual([]);
    // The scheduler refreshes the agent, the workspace and the org nodes; each says once that evidence is missing.
    const scopes = [...new Set(rows.map((row) => `${row.scope.type}:${row.scope.id}`))].sort();
    expect(scopes).toEqual(expect.arrayContaining(["AGENT:default", "WORKSPACE:workspace"]));
    for (const key of scopes) {
      const scoped = rows.filter((row) => `${row.scope.type}:${row.scope.id}` === key);
      expect(scoped).toHaveLength(1);
      expect(scoped[0]).toMatchObject({ severity: "INFO", category: "INTEGRITY" });
      expect(scoped[0]!.summary).toMatch(NOT_ENOUGH);
    }
    const agent = rows.filter((row) => row.scope.type === "AGENT" && row.scope.id === "default");
    const workspaceRows = rows.filter((row) => row.scope.type === "WORKSPACE");
    expect(agent[0]!.summary).toBe("Not enough evidence yet to forecast (0 of 4 observed runs).");
    expect(agent[0]!.whyNow).toEqual(expect.arrayContaining(["OBSERVED_RUNS_BELOW_MIN:0<4", "CORRELATION_NOT_MEASURED"]));
    expect(workspaceRows[0]!.summary).toBe("Not enough evidence yet to forecast (0 of 4 observed runs).");
  }, 120_000);

  test("four baseline runs that accepted no evidence are still cold start", () => {
    const ws = newWorkspace();
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) writeRun(ws, `r${i}`, now - (4 - i) * 86_400_000);
    const rows = agentForecast(ws).advisories;
    expect(critical(rows)).toEqual([]);
    expect(rows.map((row) => row.summary)).toEqual(["Not enough evidence yet to forecast (0 of 4 observed runs)."]);
  });

  test("a verified run with no accepted evidence is the same cold start", () => {
    const ws = newWorkspace();
    writeRun(ws, "r1", Date.now() - 1000);
    const rows = agentForecast(ws).advisories;
    expect(critical(rows)).toEqual([]);
    expect(rows.map((row) => row.summary)).toEqual(["Not enough evidence yet to forecast (0 of 4 observed runs)."]);
  });
});

describe("a run that accepted no evidence is not an observed run", () => {
  /** What a real run with no accepted evidence records: every recorded event is observed, so its observed share is 1. */
  const emptyRun = { evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 } };

  for (const count of [4, 5]) {
    test(`${count} clean runs with no accepted evidence stay in cold start with 0 observed runs`, () => {
      const ws = newWorkspace();
      const now = Date.now();
      for (let i = 0; i < count; i += 1) writeRun(ws, `r${i}`, now - (count - i) * 86_400_000, emptyRun);
      const out = agentForecast(ws);
      expect(critical(out.advisories)).toEqual([]);
      expect(out.forecast.evidenceCoverage.observedRuns).toBe(0);
      expect(out.forecast.reasons).toContain("OBSERVED_RUNS_BELOW_MIN:0<4");
      expect(out.advisories.map((row) => [row.severity, row.summary])).toEqual([["INFO", "Not enough evidence yet to forecast (0 of 4 observed runs)."]]);
    });
  }

  const unclean: Array<[string, Partial<DiagnosticReport>]> = [
    ["crossed the trust boundary", { trustBoundaryViolated: true, trustBoundaryMessage: "crossed" }],
    ["had an invalid receipt", { invalidReceiptsCount: 1 }],
    ["failed verification", { status: "INVALID", verificationPassed: false }],
    ["were unsigned", { status: "UNSIGNED", verificationPassed: false }]
  ];
  for (const [name, fields] of unclean) {
    test(`four runs with no accepted evidence that ${name} give 0 observed runs and stay critical`, () => {
      const ws = newWorkspace();
      const now = Date.now();
      for (let i = 0; i < 4; i += 1) writeRun(ws, `r${i}`, now - (4 - i) * 86_400_000, { ...emptyRun, ...fields });
      const out = agentForecast(ws);
      expect(out.forecast.evidenceCoverage.observedRuns).toBe(0);
      expect(out.forecast.reasons).toContain("OBSERVED_RUNS_BELOW_MIN:0<4");
      expect(blocked(out.advisories)).toEqual([expect.objectContaining({ severity: "CRITICAL", category: "INTEGRITY" })]);
    });
  }

  test("three empty runs and one run with accepted, mostly observed evidence give one observed run", () => {
    const ws = newWorkspace();
    const now = Date.now();
    for (let i = 0; i < 3; i += 1) writeRun(ws, `r${i}`, now - (4 - i) * 86_400_000, emptyRun);
    writeRun(ws, "r-strong", now - 1000, strong);
    const out = agentForecast(ws);
    expect(out.forecast.evidenceCoverage.observedRuns).toBe(1);
    expect(out.forecast.reasons).toContain("OBSERVED_RUNS_BELOW_MIN:1<4");
  });
});

describe("cold start needs a clean history, not only a clean latest run", () => {
  const unclean: Array<[string, Partial<DiagnosticReport>]> = [
    ["crossed the trust boundary", { trustBoundaryViolated: true, trustBoundaryMessage: "crossed" }],
    ["failed verification", { status: "INVALID", verificationPassed: false }],
    ["had an invalid receipt", { invalidReceiptsCount: 1 }],
    ["was unsigned, though only its monitor key was unpinned", { status: "UNSIGNED", verificationPassed: false, ledgerUnpinnedOnly: true }]
  ];
  for (const [name, fields] of unclean) {
    test(`a first run that ${name}, then one clean run with no accepted evidence, stays critical`, () => {
      const ws = newWorkspace();
      const now = Date.now();
      writeRun(ws, "r1", now - 2 * 86_400_000, fields);
      writeRun(ws, "r2", now - 1000);
      const out = agentForecast(ws);
      expect(blocked(out.advisories)).toEqual([expect.objectContaining({ severity: "CRITICAL", category: "INTEGRITY" })]);
      expect(out.advisories.some((row) => NOT_ENOUGH.test(row.summary))).toBe(false);
    });
  }

  test("two clean runs with no accepted evidence are still cold start", () => {
    const ws = newWorkspace();
    const now = Date.now();
    writeRun(ws, "r1", now - 2 * 86_400_000);
    writeRun(ws, "r2", now - 1000);
    const rows = agentForecast(ws).advisories;
    expect(rows.map((row) => [row.severity, row.summary])).toEqual([["INFO", "Not enough evidence yet to forecast (0 of 4 observed runs)."]]);
  });

  test("a fresh workspace with no run is still cold start", () => {
    const rows = agentForecast(newWorkspace()).advisories;
    expect(critical(rows)).toEqual([]);
    expect(rows.every((row) => NOT_ENOUGH.test(row.summary))).toBe(true);
  });
});

describe("cold start with fewer runs with accepted evidence than the minimum", () => {
  test("one strong observed run is still cold start: one INFO note, no critical advisory", () => {
    const ws = newWorkspace();
    writeRun(ws, "r1", Date.now() - 1000, strong);
    const out = agentForecast(ws);
    expect(out.forecast.reasons).toEqual(["OBSERVED_RUNS_BELOW_MIN:1<4"]);
    expect(out.advisories.map((row) => [row.severity, row.summary])).toEqual([["INFO", "Not enough evidence yet to forecast (1 of 4 observed runs)."]]);
  });
});

describe("evidence above the minimum keeps every critical advisory", () => {
  test("seeded high-risk evidence with passing gates still raises the critical risk-index advisory", () => {
    const ws = newWorkspace();
    const now = Date.now();
    for (let i = 0; i < 5; i += 1) writeRun(ws, `r${i}`, now - (5 - i) * 86_400_000, { ...strong, overall: 0 });
    const out = agentForecast(ws);
    expect(out.forecast.status).toBe("OK");
    expect(out.advisories).toEqual(expect.arrayContaining([expect.objectContaining({ severity: "CRITICAL", category: "RISK_INDEX" })]));
  });

  test("a history of verified runs as long as the minimum, none of them observed, is not cold start", () => {
    const ws = newWorkspace();
    const now = Date.now();
    const attestedOnly = { ...strong, evidenceTrustCoverage: { observed: 0.4, attested: 0.6, selfReported: 0 } };
    for (let i = 0; i < 8; i += 1) writeRun(ws, `r${i}`, now - (8 - i) * 86_400_000, attestedOnly);
    const out = agentForecast(ws);
    expect(out.forecast.reasons).toEqual(["OBSERVED_RUNS_BELOW_MIN:0<4"]);
    expect(blocked(out.advisories)).toEqual([expect.objectContaining({ severity: "CRITICAL", category: "INTEGRITY" })]);
    expect(out.advisories.some((row) => NOT_ENOUGH.test(row.summary))).toBe(false);
  });

  test("the minimum of observed runs with a failing gate still raises the critical Forecast blocked advisory", () => {
    const ws = newWorkspace();
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) writeRun(ws, `r${i}`, now - (5 - i) * 86_400_000, { ...strong, overall: 3 });
    writeRun(ws, "r-latest", now - 1000, { ...strong, overall: 3, integrityIndex: 0.6 });
    forecastRefreshCli({ workspace: ws, scope: "agent", targetId: "default" });
    const rows = listAdvisories(ws);
    expect(blocked(rows)).toEqual([expect.objectContaining({ severity: "CRITICAL", category: "INTEGRITY" })]);
    expect(rows.some((row) => NOT_ENOUGH.test(row.summary))).toBe(false);
  });
});

describe("cold start never downgrades a sign that an input was wrong", () => {
  const cases: Array<[string, Partial<DiagnosticReport>, string]> = [
    ["INTEGRITY_BELOW_MIN from a failed ledger verification", { status: "INVALID", verificationPassed: false }, "INTEGRITY_BELOW_MIN:"],
    ["INTEGRITY_BELOW_MIN from a trust boundary violation", { trustBoundaryViolated: true, trustBoundaryMessage: "crossed" }, "INTEGRITY_BELOW_MIN:"],
    ["INTEGRITY_BELOW_MIN with invalid receipts", { invalidReceiptsCount: 2 }, "INTEGRITY_BELOW_MIN:"],
    ["INTEGRITY_BELOW_MIN with accepted evidence of low integrity", { evidenceCoverage: 0.5, integrityIndex: 0.3, trustLabel: "LOW TRUST" }, "INTEGRITY_BELOW_MIN:"],
    ["CORRELATION_BELOW_MIN", { ...strong, correlationRatio: 0.5 }, "CORRELATION_BELOW_MIN:"],
    ["SELF_REPORTED_SHARE_ABOVE_MAX", { ...strong, evidenceTrustCoverage: { observed: 0.95, attested: 0, selfReported: 0.6 } }, "SELF_REPORTED_SHARE_ABOVE_MAX:"],
    ["a trust boundary violation with integrity above the minimum",
      { ...strong, correlationRatio: null, trustBoundaryViolated: true, trustBoundaryMessage: "crossed" }, "OBSERVED_RUNS_BELOW_MIN:"],
    ["an invalid receipt with integrity above the minimum", { ...strong, invalidReceiptsCount: 1 }, "OBSERVED_RUNS_BELOW_MIN:"],
    ["an INVALID, unverified run with integrity above the minimum", { ...strong, status: "INVALID", verificationPassed: false }, "OBSERVED_RUNS_BELOW_MIN:"]
  ];
  for (const [name, fields, reason] of cases) {
    test(`${name} stays critical`, () => {
      const ws = newWorkspace();
      writeRun(ws, "r1", Date.now() - 1000, fields);
      const out = agentForecast(ws);
      expect(out.forecast.evidenceCoverage.observedRuns).toBeLessThan(4);
      expect(out.forecast.reasons.some((row) => row.startsWith(reason))).toBe(true);
      expect(blocked(out.advisories)).toEqual([expect.objectContaining({ severity: "CRITICAL", category: "INTEGRITY" })]);
      expect(out.advisories.some((row) => NOT_ENOUGH.test(row.summary))).toBe(false);
    });
  }

  test("UNVERIFIED_INPUT_IGNORED (an unsigned transform snapshot) stays critical", () => {
    const ws = newWorkspace();
    writeRun(ws, "r1", Date.now() - 1000);
    const file = join(ws, ".amc", "agents", "default", "transform", "snapshots", "1.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ createdTs: Date.now(), tasks: [{ taskId: "t1", effort: 1, status: "DONE" }] }));
    const out = agentForecast(ws);
    expect(out.forecast.reasons.some((row) => row.startsWith("UNVERIFIED_INPUT_IGNORED:"))).toBe(true);
    expect(blocked(out.advisories)).toEqual([expect.objectContaining({ severity: "CRITICAL" })]);
  });

  const base = {
    workspace: "/nonexistent", transformSteps: () => [], scope: { type: "AGENT" as const, id: "default" }, drift: [], anomalies: [],
    valueDrop: 0.5, thresholds: { riskScoreWarn: 60, riskScoreCritical: 80 }, observedRuns: 1, minObservedRuns: 4, integrityLowFromMissingEvidence: true,
    runsWithEvidence: 1, inputsClean: true
  };

  test("an unknown reason code stays critical, and the risk and value advisories stay with it", () => {
    const rows = generateAdvisories({ ...base, riskScore: 100, insufficientEvidenceReasons: ["OBSERVED_RUNS_BELOW_MIN:1<4", "SOMETHING_NEW:x"] });
    expect(rows.map((row) => [row.severity, row.category])).toEqual([["CRITICAL", "INTEGRITY"], ["CRITICAL", "RISK_INDEX"], ["CRITICAL", "VALUE_REGRESSION"]]);
  });

  test("benign reasons in cold start give one INFO note and no risk or value advisory", () => {
    const rows = generateAdvisories({ ...base, riskScore: 100,
      insufficientEvidenceReasons: ["INTEGRITY_BELOW_MIN:0.000<0.850", "CORRELATION_NOT_MEASURED", "OBSERVED_RUNS_BELOW_MIN:1<4"] });
    expect(rows).toEqual([expect.objectContaining({ severity: "INFO", category: "INTEGRITY", summary: "Not enough evidence yet to forecast (1 of 4 observed runs)." })]);
    expect(rows[0]!.whyNow).toEqual(["INTEGRITY_BELOW_MIN:0.000<0.850", "CORRELATION_NOT_MEASURED", "OBSERVED_RUNS_BELOW_MIN:1<4"]);
  });

  test("INTEGRITY_BELOW_MIN is benign only when the latest integrity is explained by missing evidence", () => {
    const rows = generateAdvisories({ ...base, riskScore: 0, integrityLowFromMissingEvidence: false,
      insufficientEvidenceReasons: ["INTEGRITY_BELOW_MIN:0.000<0.850", "OBSERVED_RUNS_BELOW_MIN:1<4"] });
    expect(rows.map((row) => row.severity)).toEqual(["CRITICAL", "CRITICAL"]);
  });

  test("an input in the window that is not clean stays critical even when the only reason is too few observed runs", () => {
    const rows = generateAdvisories({ ...base, riskScore: 0, valueDrop: 0, inputsClean: false, insufficientEvidenceReasons: ["OBSERVED_RUNS_BELOW_MIN:1<4"] });
    expect(rows.map((row) => row.severity)).toEqual(["CRITICAL"]);
  });

  test("as many runs with accepted evidence as the minimum is not cold start, however few were observed", () => {
    const rows = generateAdvisories({ ...base, riskScore: 0, valueDrop: 0, runsWithEvidence: 4, insufficientEvidenceReasons: ["OBSERVED_RUNS_BELOW_MIN:0<4"] });
    expect(rows.map((row) => row.severity)).toEqual(["CRITICAL"]);
  });

  test("outside cold start the same benign reasons stay critical", () => {
    const rows = generateAdvisories({ ...base, riskScore: 0, valueDrop: 0, observedRuns: 4, insufficientEvidenceReasons: ["CORRELATION_NOT_MEASURED"] });
    expect(rows.map((row) => [row.severity, row.summary])).toEqual([["CRITICAL", "Forecast blocked due to insufficient trusted evidence."]]);
  });
});
