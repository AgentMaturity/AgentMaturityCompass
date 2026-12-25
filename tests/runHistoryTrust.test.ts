import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runFleetIndices, runIndicesForAgent } from "../src/assurance/indices.js";
import { createBenchArtifact } from "../src/bench/benchArtifact.js";
import { initBenchPolicy } from "../src/bench/benchPolicyStore.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { Ledger } from "../src/ledger/ledger.js";
import { collectForecastSignals } from "../src/forecast/forecastSignals.js";
import { listTrustedRuns, scanTrustedRuns } from "../src/governor/runTrust.js";
import { startTrustDriftMonitor } from "../src/monitor/trustDriftMonitor.js";
import type { DiagnosticReport } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { tamperReport, writeAnchoredRun } from "./helpers/sealedRun.js";
import { agentAssessmentStatus } from "../src/studio/agentAssessment.js";
import { getQuestionSet } from "../src/diagnostic/questionSets.js";
import { getPublicMethodologyManifest } from "../src/methodology/publicMethodology.js";

/**
 * History readers (bench, forecast, indices, trust drift) read runs through `scanTrustedRuns`: a sealed run copied from
 * another agent, a sealed run with no ledger row, or a history thinned by deleting run files must not count silently.
 */
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "run-history-trust-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-run-history-")));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(dir); // the operator pins the monitor key recorded at creation
  initBenchPolicy(dir);
  return dir;
}

function report(agentId: string, runId: string, ts: number, integrityIndex = 0.9): DiagnosticReport {
  const level = integrityIndex * 5;
  return {
    agentId, runId, ts, windowStartTs: ts - 86_400_000, windowEndTs: ts, status: "VALID", verificationPassed: true,
    trustBoundaryViolated: false, trustBoundaryMessage: null, integrityIndex, trustLabel: "HIGH TRUST", targetProfileId: "default",
    layerScores: (["Strategic Agent Operations", "Leadership & Autonomy", "Culture & Alignment", "Resilience", "Skills"] as const)
      .map((layerName) => ({ layerName, avgFinalLevel: level, confidenceWeightedFinalLevel: level })),
    questionScores: [], inflationAttempts: [], unsupportedClaimCount: 0, contradictionCount: 0, correlationRatio: 0.95,
    invalidReceiptsCount: 0, correlationWarnings: [], evidenceCoverage: 0.9, evidenceTrustCoverage: { observed: 0.9, attested: 0.1, selfReported: 0 },
    targetDiff: [], prioritizedUpgradeActions: [], evidenceToCollectNext: [], runSealSig: "", reportJsonSha256: ""
  } as DiagnosticReport;
}

const runsDir = (ws: string, agentId: string) => getAgentPaths(ws, agentId).runsDir;
const own = (ws: string, runId: string, ts: number, integrityIndex?: number) =>
  writeAnchoredRun(ws, runsDir(ws, "default"), report("default", runId, ts, integrityIndex));
/** Agent B's genuine, anchored run copied into the default agent's runs dir: sealed and anchored, but not the default agent's. */
function plantCopy(ws: string, runId: string, ts: number, integrityIndex?: number): void {
  const file = writeAnchoredRun(ws, runsDir(ws, "agent-b"), report("agent-b", runId, ts, integrityIndex));
  mkdirSync(runsDir(ws, "default"), { recursive: true });
  copyFileSync(file, join(runsDir(ws, "default"), `${runId}.json`));
}
const bench = (ws: string) => createBenchArtifact({ workspace: ws, scope: "agent", id: "default", outFile: join(ws, "out.amcbench"), windowDays: 30 });

function assessmentHistory() {
  const ws = workspace(), now = Date.now() - 10_000;
  const questionSet = getQuestionSet().info, methodology = getPublicMethodologyManifest(questionSet);
  const levelInputs: NonNullable<DiagnosticReport["levelInputs"]> = {
    schema: "amc.level-inputs/v1", reported: 4, driftCap: null,
    reach: [{ questionId: "AMC-1.1", layerName: "Strategic Agent Operations", weight: 1, ceiling: 4 }]
  };
  const add = (n: number, changes: Partial<DiagnosticReport> = {}) => writeAnchoredRun(ws, runsDir(ws, "default"),
    { ...report("default", "test_" + n, now + n, 0.8), methodology, questionSet, levelInputs, ...changes });
  const history = () => agentAssessmentStatus(ws, "default");
  return { ws, now, methodology, levelInputs, add, history };
}

describe("trusted run history", () => {
  test("A4 withholds a positive claim when the signed inputs disagree with the proposed level", () => {
    const { add, history, levelInputs } = assessmentHistory();
    add(1, { levelInputs: { ...levelInputs, reported: 1 } });
    const latest = history().latest;
    expect(latest).toMatchObject({ level: null, label: "Level withheld" });
    expect.soft(latest).not.toHaveProperty("claimLabel");
    expect.soft(latest).not.toHaveProperty("statusDimensions.result", "pass");
    add(2);
    expect(history().latest).toMatchObject({ level: 4, claimKind: "observed", statusDimensions: { result: "pass" } });
    expect(history().comparison).toMatchObject({ kind: "withheld" });
  });

  test("A4 rechecks the operator’s monitor trust before showing any saved assessment or comparison", () => {
    const { ws, add, history } = assessmentHistory();
    add(1);
    add(2);
    expect(history().comparison).toMatchObject({ kind: "comparable" });
    try {
      vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
      const unpinned = history();
      expect.soft(unpinned).toMatchObject({ state: "untrusted", reason: "MONITOR_UNPINNED", latest: null, comparison: null });
      vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
      expect.soft(history()).toMatchObject({ state: "untrusted", latest: null, comparison: null });
    } finally { pinWorkspaceMonitor(ws); }
    expect(history().comparison).toMatchObject({ kind: "comparable" });
  });

  test("A4 never compares through an unsigned preview, including ambiguous timestamps", () => {
    const { ws, now, add, history } = assessmentHistory();
    add(1);
    add(3);
    const preview = join(runsDir(ws, "default"), "preview.json");
    const write = (n: number) => writeFileSync(preview, JSON.stringify({
      ...report("default", "preview", now + n), runSealSig: "unsigned"
    }));
    write(0);
    expect(history().comparison).toMatchObject({ kind: "comparable" });
    for (const n of [1, 2]) {
      write(n);
      expect.soft(history()).toMatchObject({ state: "reported", latest: { runId: "test_3" }, comparison: { kind: "unavailable" } });
    }
    write(3);
    expect.soft(history()).toMatchObject({ state: "untrusted", latest: null, comparison: null });
    expect(listTrustedRuns(ws, "default").map(run => run.runId)).toEqual(["test_3", "test_1"]);
    add(4);
    expect.soft(history().comparison).toMatchObject({ kind: "unavailable" });
    add(5);
    expect(history().comparison).toMatchObject({ kind: "comparable", previousRunId: "test_4" });
  });

  test("A4 coverage counts included questions with evidence and withholds unverified or inconsistent totals", () => {
    const { add, history } = assessmentHistory();
    const scores = getQuestionSet().questions.map(({ id }, i) => ({ questionId: id, evidenceEventIds: i < 2 ? ["a", "b"] : [],
      claimedLevel: 0, supportedMaxLevel: 0, finalLevel: 0, confidence: 0, flags: [], narrative: "" }));
    const questionApplicability = { status: "answered" as const,
      notApplicable: [{ questionId: scores[0]!.questionId, title: "Excluded", reason: "Private reason" }] };
    const settings = { questionScores: scores, questionApplicability, evidenceCoverage: Number((1 / (scores.length - 1)).toFixed(4)) };
    add(1, settings);
    expect(history().latest?.coverage).toEqual({ matched: 1, total: scores.length - 1 });
    add(2, { ...settings, evidenceCoverage: 0.95 });
    expect(history().latest?.coverage).toBeUndefined();
    add(3, { ...settings, verificationPassed: false });
    expect(history().latest?.coverage).toBeUndefined();
    add(4, { ...settings, questionScores: [...scores.slice(0, -1), scores[3]!] });
    expect(history().latest?.coverage).toBeUndefined();
    add(5, { ...settings, questionApplicability: { ...questionApplicability, status: "over_limit" } });
    expect(history().latest?.coverage).toBeUndefined();
  });

  test("the five areas split accepted records into observed and reported once per question", () => {
    const { add, history, levelInputs } = assessmentHistory();
    const questions = getQuestionSet().questions;
    const reach = questions.map(({ id, layerName }) => ({ questionId: id, layerName, weight: 1, ceiling: 5 }));
    const scores = questions.map(({ id }, i) => ({ questionId: id, evidenceEventIds: i < 2 ? ["event-" + i] : [],
      claimedLevel: 0, supportedMaxLevel: 0, finalLevel: 0, confidence: 0, flags: [], narrative: "" }));
    const rows = scores.slice(0, 2).map(({ questionId, evidenceEventIds }, i) => ({ questionId, acceptedEvidenceIds: evidenceEventIds,
      signedEvidenceRefs: [{ evidenceId: evidenceEventIds[0], trustTier: i ? "SELF_REPORTED" : "OBSERVED_HARDENED", eventType: i ? "test" : "audit" },
        { evidenceId: "unrelated", trustTier: "OBSERVED" }] }));
    add(1, { levelInputs: { ...levelInputs, reach }, questionScores: scores, questionApplicability: { status: "answered", notApplicable: [] },
      questionExplainability: { runId: "test_1", agentId: "default", rows } as unknown as DiagnosticReport["questionExplainability"],
      evidenceCoverage: Number((2 / scores.length).toFixed(4)) });
    const coverage = history().latest?.coverage;
    expect(coverage?.areas).toHaveLength(5);
    expect(coverage?.areas?.reduce((sum, a) => sum + a.seen, 0)).toBe(1);
    expect(coverage?.areas?.reduce((sum, a) => sum + a.reported, 0)).toBe(1);
    expect(coverage?.areas?.reduce((sum, a) => sum + a.total, 0)).toBe(coverage?.total);
  });

  test("A4 shows observation shortfalls from the latest signed explanation without treating event links as qualifying observations", () => {
    const { add, history, levelInputs } = assessmentHistory();
    const id = "AMC-5.29", events = ["private-1", "private-2", "private-3", "private-4"];
    const scores = getQuestionSet().questions.map(({ id: questionId }) => ({
      questionId, evidenceEventIds: questionId === id ? events : [], claimedLevel: 0, supportedMaxLevel: questionId === id ? 1 : 0,
      finalLevel: questionId === id ? 1 : 0, confidence: 0, flags: [], narrative: ""
    }));
    const counts = "failed gate 2: events=1/4, sessions=1/2, days=1/2";
    const reason = counts + ", unmet=auditType:TOOL_CALL_DENIED";
    const inputs = { ...levelInputs, reach: [{ ...levelInputs.reach[0]!, questionId: id, ceiling: 5 }] };
    let n = 0;
    const save = (missingGateReasons: unknown, overrides = {}, settings: Partial<DiagnosticReport> = {}, extraRows: unknown[] = []) => {
      const row = { questionId: id, title: "Per-step checks", finalLevel: 1, supportedMaxLevel: 1,
        acceptedEvidenceIds: events, missingGateReasons, ...overrides };
      const questionExplainability = { runId: "test_" + ++n, agentId: "default", rows: [row, ...extraRows] } as DiagnosticReport["questionExplainability"];
      add(n, { questionScores: scores, levelInputs: inputs, questionExplainability, integrityIndex: 0.01,
        questionApplicability: { status: "answered", notApplicable: [] }, evidenceCoverage: Number((1 / scores.length).toFixed(4)), ...settings });
      const latest = history().latest;
      expect.soft(latest?.runId).toBe("test_" + n);
      expect.soft(latest?.level).toBeNull();
      expect.soft(JSON.stringify(latest ?? null)).not.toMatch(/private-|auditType|failed gate|sensitive/);
      return latest?.coverage?.examples?.[0];
    };
    const gap = { events: 1, minEvents: 4, sessions: 1, minSessions: 2, dates: 1, minDates: 2 };
    expect(save(["failed gate 3: sensitive", reason])).toEqual({ id, title: "Per-step checks", observationGap: { ...gap, missing: "denied" } });
    expect(save([counts])).toHaveProperty("observationGap", gap);
    expect(save(["failed gate 2: events=4/4, sessions=3/2, days=1/2"])).toHaveProperty("observationGap", { ...gap, events: 4, sessions: 3 });
    expect(save(["failed gate 2: events=4/4, sessions=4/2, days=2/2, unmet=auditType:TOOL_CALL_ALLOWED"]))
      .toHaveProperty("observationGap.missing", "allowed");
    // The runner retains at most 64 evidence links but counts all qualifying events.
    const links = Array.from({ length: 64 }, (_, i) => "private-" + i);
    const capped = scores.map(q => q.questionId === id ? { ...q, evidenceEventIds: links } : q);
    expect(save(["failed gate 2: events=67/4, sessions=6/2, days=1/2"], { acceptedEvidenceIds: links },
      { questionScores: capped })).toHaveProperty("observationGap.events", 67);
    const others = scores.filter(q => q.questionId !== id).slice(0, 3);
    const alsoMatched = scores.map(q => others.includes(q) ? { ...q, evidenceEventIds: events } : q)
      .sort((a, b) => Number(a.questionId === id) - Number(b.questionId === id));
    const details = others.map(q => ({ questionId: q.questionId, title: q.questionId, acceptedEvidenceIds: events }));
    expect.soft(save([counts], {}, { questionScores: alsoMatched, evidenceCoverage: Number((4 / scores.length).toFixed(4)) },
      details)).toEqual({ id, title: "Per-step checks", observationGap: gap });
    expect.soft(history().latest?.coverage?.examples).toHaveLength(3);
    expect.soft(history().comparison).not.toHaveProperty("coverageChange.gains.0.observationGap");
    expect.soft(save([counts], {}, { evidenceTrustCoverage: undefined })).toEqual({ id, title: "Per-step checks" });
    expect.soft(save([counts], {}, {}, [null])).toHaveProperty("observationGap", gap);
    for (const invalid of [undefined, [null], [], [counts, counts], [counts + " sensitive"], ["failed gate 2: sensitive"],
      [counts.replace("1/4", "1/0")], [counts.replace("1/4", "0/4")], [counts.replace("1/4", "9007199254740992/4")],
      ["failed gate 2: events=6/4, sessions=5/2, days=1/2"], ["failed gate 2: events=3/4, sessions=3/2, days=3/2"],
      ["failed gate 2: events=4/4, sessions=3/2, days=2/2"], [counts.replace("days=1", "days=2") + ", unmet=unknown"]]) {
      expect.soft(save(invalid)).toEqual({ id, title: "Per-step checks" });
    }
    expect(save([reason], { supportedMaxLevel: 2 })).not.toHaveProperty("observationGap");
    expect(save([reason], {}, { levelInputs })).not.toHaveProperty("observationGap");
    expect(save([reason], { acceptedEvidenceIds: ["private-1", "private-1", "private-2", "private-3"] })).toBeUndefined();
    expect(save([reason], {}, { verificationPassed: false })).toBeUndefined();
    expect(save([reason], {}, { questionApplicability: { status: "answered",
      notApplicable: [{ questionId: id, title: "Excluded", reason: "private-reason" }] }, evidenceCoverage: 0 })).toBeUndefined();
  });

  test("A4 detects evidence moving between questions when the matched total stays flat, even with no level", () => {
    const { add, history } = assessmentHistory();
    const scores = getQuestionSet().questions.map(({ id }, i) => ({
      questionId: id, evidenceEventIds: i < 3 ? ["private-event-" + i] : [],
      claimedLevel: 0, supportedMaxLevel: 0, finalLevel: 0, confidence: 0, flags: [], narrative: ""
    }));
    const settings = {
      integrityIndex: 0.01, evidenceCoverage: Number((2 / (scores.length - 1)).toFixed(4)),
      questionApplicability: { status: "answered" as const,
        notApplicable: [{ questionId: scores[0]!.questionId, title: "Excluded", reason: "Private reason" }] }
    };
    add(1, { ...settings, questionScores: scores });
    const revised = scores.map((q, i) => ({ ...q, evidenceEventIds: i === 2 || i === 3 ? ["private-event-new"] : [] })).reverse();
    add(2, { ...settings, questionScores: revised });
    const response = history();
    expect.soft(response.latest?.level).toBeNull();
    expect.soft(response.comparison).toMatchObject({ kind: "withheld", previousMatched: 2,
      coverageChange: { gained: 1, lost: 1, gains: [], losses: [] } });
    expect(JSON.stringify(response)).not.toMatch(/private-event-|Private reason|previousLevel/);
    add(3, { ...settings, questionScores: revised });
    expect.soft(history().comparison).toMatchObject({ coverageChange: { gained: 0, lost: 0 } });
    add(4, { ...settings, questionScores: revised.map((q, i) => i ? q : { ...q, questionId: "new-question" }) });
    expect.soft(history().comparison).not.toHaveProperty("coverageChange");
    expect.soft(history().comparison).not.toHaveProperty("previousMatched");
    add(5, { ...settings, questionScores: scores, evidenceCoverage: 0 });
    expect(history().comparison).not.toHaveProperty("coverageChange");
  });

  test("A4 compares only the same counted questions, regardless of exclusion order and stated reasons", () => {
    const { add, history } = assessmentHistory();
    const excluded = (...ids: string[]) => ({ questionApplicability: {
      status: "answered" as const, notApplicable: ids.map((questionId, i) => ({ questionId, title: questionId, reason: "Reason " + i }))
    } });
    add(1);
    add(2, excluded("AMC-1.2"));
    expect.soft(history().comparison).toEqual({ kind: "scope", previousRunId: "test_1" });
    add(3, excluded("AMC-1.3"));
    expect.soft(history().comparison).toEqual({ kind: "scope", previousRunId: "test_2" });
    add(4, excluded("AMC-1.3", "AMC-1.2"));
    add(5, excluded("AMC-1.2", "AMC-1.3"));
    expect(history().comparison).toMatchObject({ kind: "comparable", previousRunId: "test_4", delta: 0 });
  });

  test("A4 explains excessive exclusions and never jumps across an incomplete assessment", () => {
    const { ws, add, history } = assessmentHistory();
    add(1);
    add(2, { questionApplicability: { status: "over_limit", requestedCount: 50, notApplicable: [] } });
    expect.soft(history()).toMatchObject({
      state: "reported", latest: { runId: "test_2", level: null, reasons: ["APPLICABILITY_OVER_LIMIT"],
        nextStep: expect.stringContaining("--applicable") }, comparison: { kind: "withheld", previousRunId: "test_1" }
    });
    expect(() => listTrustedRuns(ws, "default")).toThrow(/too many questions/);
    add(3);
    expect(history().comparison).toEqual({ kind: "withheld", previousRunId: "test_2" });
    expect(listTrustedRuns(ws, "default").map(run => run.runId)).toEqual(["test_3", "test_1"]);
  });

  test("A4 compares only adjacent, eligible diagnostics under the same rubric and discloses a decrease", () => {
    const { now, methodology, levelInputs, add, history } = assessmentHistory();
    add(1);
    expect(history()).toMatchObject({ latest: { claimKind: "observed", level: 4 }, comparison: null });
    add(2, { layerScores: report("default", "low", now, 0.7).layerScores, levelInputs: { ...levelInputs, reported: 3.5 } });
    expect(history()).toMatchObject({ latest: { level: 3.5 }, comparison: { kind: "comparable", previousRunId: "test_1", previousLevel: 4, delta: -0.5 } });
    expect(history().comparison).toMatchObject({ areas: expect.arrayContaining([
      { name: "Skills", previous: 4, current: 3.5 }
    ]) });
    add(3);
    expect(history().comparison).toMatchObject({ kind: "comparable", previousRunId: "test_2", delta: 0.5 });
    add(4, { levelInputs: { ...levelInputs, reach: [{ ...levelInputs.reach[0]!, weight: 2 }] } });
    expect(history().comparison).toEqual({ kind: "scope", previousRunId: "test_3" });
    add(5, { windowStartTs: now - 1000 });
    add(6);
    expect(history().comparison).toEqual({ kind: "scope", previousRunId: "test_5" });
    add(7, { methodology: { ...methodology, hash: "different" } });
    expect(history().comparison).toEqual({ kind: "scope", previousRunId: "test_6" });
    add(8, { evidenceTrustCoverage: { observed: 0, attested: 0, selfReported: 1 } });
    expect(history().latest?.level).toBeNull();
    expect(history().comparison).not.toHaveProperty("areas");
    add(9);
    expect(history().comparison).toEqual({ kind: "withheld", previousRunId: "test_8" });
    add(10, { contradictionCount: 1 });
    expect(history().latest?.level).toBeNull();
    add(11, { methodology: { ...methodology, amcVersion: "1.1.1" } });
    expect(history().latest?.level).toBeNull();
    const layers = report("default", "bad", now, 0.8).layerScores;
    add(12, { layerScores: [{ ...layers[0]!, avgFinalLevel: 6 }, ...layers.slice(1)] });
    expect(history().latest?.level).toBeNull();
    add(13);
    add(14, { layerScores: layers.slice(1) });
    expect(history().comparison).toEqual({ kind: "scope", previousRunId: "test_13" });
    const file = add(15);
    tamperReport(file, row => { row.integrityIndex = 1; });
    expect(history()).toEqual({ agentId: "default", state: "untrusted", latest: null, comparison: null });
  });

  test("bench export signs anchored own runs, and refuses a sealed run copied from another agent", () => {
    const ws = workspace(), now = Date.now();
    own(ws, "run_own", now - 2 * 86_400_000);
    expect(bench(ws).outFile).toBe(join(ws, "out.amcbench"));

    plantCopy(ws, "run_copied", now - 86_400_000);
    expect(agentAssessmentStatus(ws, "default")).toMatchObject({ state: "untrusted", latest: null });
    expect(() => bench(ws)).toThrow(/run history for agent default is not trusted: .*run_copied is sealed for agent agent-b, not default/);
  });

  test("forecast signals refuse a sealed run with no ledger row", () => {
    const ws = workspace(), now = Date.now();
    own(ws, "run_own", now - 2 * 86_400_000);
    expect(collectForecastSignals({ workspace: ws, scope: { type: "AGENT", id: "default" } }).runRefs).toContain("run_own");

    writeAnchoredRun(ws, runsDir(ws, "default"), report("default", "run_unanchored", now - 86_400_000), { anchor: false });
    expect(agentAssessmentStatus(ws, "default")).toMatchObject({ state: "untrusted", latest: null });
    expect(() => collectForecastSignals({ workspace: ws, scope: { type: "AGENT", id: "default" } }))
      .toThrow(/run_unanchored is not anchored in the ledger/);
  });

  test("fleet failure-risk indices refuse a copied run", () => {
    // The fleet reader walks .amc/agents/<id>, so the victim here is agent-b and the copy is the default agent's run.
    const ws = workspace(), now = Date.now(), window = { workspace: ws, windowStartTs: now - 30 * 86_400_000, windowEndTs: now };
    writeAnchoredRun(ws, runsDir(ws, "agent-b"), report("agent-b", "run_b", now - 2 * 86_400_000));
    expect(runFleetIndices(window).map((row) => row.runId)).toEqual(["run_b"]);

    const copied = own(ws, "run_copied", now - 86_400_000);
    copyFileSync(copied, join(runsDir(ws, "agent-b"), "run_copied.json"));
    expect(() => runFleetIndices(window)).toThrow(/run_copied is sealed for agent default, not agent-b/);
  });

  test("a ledger run deleted from disk refuses the history instead of thinning it", () => {
    const ws = workspace();
    own(ws, "run_1", 1000);
    const deleted = own(ws, "run_2", 2000);
    own(ws, "run_3", 3000);
    expect(listTrustedRuns(ws, "default").map((run) => run.runId)).toEqual(["run_3", "run_2", "run_1"]);

    rmSync(deleted);
    expect(scanTrustedRuns(ws, "default").untrusted).toEqual(["the ledger records run run_2 with no matching run file on disk"]);
    expect(() => listTrustedRuns(ws, "default")).toThrow(/run_2 with no matching run file on disk/);
  });

  test("a sealed ledger run whose file was stripped to look unsigned refuses the history", () => {
    const ws = workspace();
    // Older than the newest trusted run, so it does not block as a newer unsigned file would; the ledger still has its seal.
    const stripped = own(ws, "run_1", 1000);
    own(ws, "run_2", 2000);
    writeFileSync(stripped, JSON.stringify({ ...JSON.parse(readFileSync(stripped, "utf8")), runSealSig: "unsigned" }));
    expect(() => listTrustedRuns(ws, "default")).toThrow(/ledger records run run_1 for default but its run file is not trusted/);
  });

  test("a run copied under a second file name cannot inflate the history", () => {
    const ws = workspace();
    own(ws, "run_1", 1000);
    const file = own(ws, "run_2", 2000);
    copyFileSync(file, join(runsDir(ws, "default"), "run_2_again.json"));
    expect(scanTrustedRuns(ws, "default")).toMatchObject({ runs: [{ runId: "run_1" }], untrusted: ["diagnostic run run_2 appears in 2 run files"] });
    expect(() => listTrustedRuns(ws, "default")).toThrow(/run_2 appears in 2 run files/);
  });

  test("a run stored under another run's file name is refused", () => {
    const ws = workspace();
    own(ws, "run_1", 1000);
    const file = own(ws, "run_2", 2000);
    copyFileSync(file, join(runsDir(ws, "default"), "renamed.json"));
    rmSync(file);
    expect(scanTrustedRuns(ws, "default").untrusted).toContain("diagnostic run run_2 is not stored as run_2.json");
  });

  test("an unreadable ledger is reported, never a clean empty history", () => {
    const ws = workspace();
    vi.spyOn(Ledger.prototype, "listRuns").mockImplementation(() => { throw new Error("ledger unreadable"); });
    expect(scanTrustedRuns(ws, "default")).toMatchObject({ runs: [], untrusted: ["the ledger could not be read to check run history"] });
    expect(() => listTrustedRuns(ws, "default")).toThrow(/ledger could not be read/);
  });

  test("another agent's runs on disk do not refuse this agent's history", () => {
    const ws = workspace();
    own(ws, "run_1", 1000);
    writeAnchoredRun(ws, runsDir(ws, "agent-b"), report("agent-b", "run_b", 2000));
    expect(scanTrustedRuns(ws, "agent-b")).toMatchObject({ untrusted: [], blocking: [] });
    expect(listTrustedRuns(ws, "default").map((run) => run.runId)).toEqual(["run_1"]);
  });

  test("planted copies cannot smooth a trust drop below the alert threshold; they are reported as UNVERIFIED", () => {
    const ws = workspace();
    own(ws, "run_high", 1000, 0.9);
    plantCopy(ws, "run_mid_a", 2000, 0.75);
    plantCopy(ws, "run_mid_b", 3000, 0.6);
    own(ws, "run_low", 4000, 0.5);
    const result = startTrustDriftMonitor({ workspace: ws, agentId: "default", alertThreshold: 30, nowTs: 5000 });
    expect(result.alerts.map((alert) => alert.message)).toEqual([expect.stringContaining("(run_high -> run_low)")]);
    expect(result.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
    expect(result.unverifiedRuns).toEqual([
      "UNVERIFIED: diagnostic run run_mid_b is sealed for agent agent-b, not default",
      "UNVERIFIED: diagnostic run run_mid_a is sealed for agent agent-b, not default"
    ]);
  });

  test("trust drift: deleting the newest run or losing the ledger is INSUFFICIENT_EVIDENCE, never MEASURED", () => {
    const ws = workspace();
    own(ws, "run_high", 1000, 0.9);
    const low = own(ws, "run_low", 2000, 0.5);
    rmSync(low);
    const thinned = startTrustDriftMonitor({ workspace: ws, agentId: "default", alertThreshold: 30, nowTs: 3000 });
    expect(thinned.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
    expect(thinned.unverifiedRuns).toEqual(["UNVERIFIED: the ledger records run run_low with no matching run file on disk"]);

    const other = workspace();
    vi.spyOn(Ledger.prototype, "listRuns").mockImplementation(() => { throw new Error("ledger unreadable"); });
    expect(startTrustDriftMonitor({ workspace: other, agentId: "default", alertThreshold: 30, nowTs: 3000 }).evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
  });
});

describe("indices for a named run", () => {
  test("accept the agent's own anchored run and refuse a copied or unrecorded one by name", () => {
    const ws = workspace(), now = Date.now();
    own(ws, "run_own", now - 3 * 86_400_000);
    plantCopy(ws, "run_copied", now - 2 * 86_400_000);
    writeAnchoredRun(ws, runsDir(ws, "default"), report("default", "run_unanchored", now - 86_400_000), { anchor: false });
    expect(runIndicesForAgent({ workspace: ws, runId: "run_own", agentId: "default" }).runId).toBe("run_own");
    for (const runId of ["run_copied", "run_unanchored"]) {
      expect(() => runIndicesForAgent({ workspace: ws, runId, agentId: "default" })).toThrow(`Run ${runId} is not a trusted run for default`);
    }
  });
});
