import { mkdtempSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { listAssurancePacks } from "../../src/assurance/packs/index.js";
import { INDUSTRY_ASSURANCE_PACK_IDS } from "../../src/domains/domainRegistry.js";
import * as assurance from "../../src/assurance/assuranceRunner.js";
import * as surfaces from "../../src/unified/unifiedSurfaceInspection.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import { defaultGatePolicy, evaluateGatePolicy } from "../../src/ci/gate.js";
import { generateBadgeSvg } from "../../src/exports/policyExport.js";
import { latestTrustedRun, listTrustedRuns } from "../../src/governor/runTrust.js";
import { initWorkspace } from "../../src/workspace.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { getRapidQuestions } from "../../src/diagnostic/rapidQuickscore.js";
import { applicabilityLine, loadQuestionApplicability, scoredQuestions, setQuestionApplicability } from "../../src/diagnostic/questionApplicability.js";
import { generateReport, runDiagnostic } from "../../src/diagnostic/runner.js";
import { readAgentDiagnosticScores } from "../../src/score/agentDiagnosticScores.js";
import { deriveTrustSummaryFromRun } from "../../src/governor/actionPolicyEngine.js";
import { markQuestionApplicability } from "../../src/cli/questionApplicabilityCli.js";
import { unifiedRun } from "../../src/unified/unifiedRun.js";
import { checkUnifiedGrade, renderCIAnnotations, renderUnifiedResult } from "../../src/unified/unifiedRenderer.js";
import { AMC_PUBLIC_METHODOLOGY_VERSION } from "../../src/methodology/publicMethodology.js";

const bank = getQuestionSet().questions;
const layer = bank.filter(q => q.layerName === "Strategic Agent Operations");
const many = bank.filter(q => q.layerName === "Skills").slice(0, 49);
const agentId = "default";
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function seed(all: boolean | "per-question" = false, owner = agentId, skip?: string, sessionId = "coverage",
  trustTier: "OBSERVED" | "OBSERVED_HARDENED" = "OBSERVED") {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-applicability-test");
  const workspace = mkdtempSync(join(tmpdir(), "amc-applicability-grade-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "test" });
    // One covered question in the excluded set and one outside it. An ignored list must preserve both.
    const groups = all === "per-question" ? bank.map(q => [q.id]) : [all ? bank.filter(q => q.id !== skip).map(q => q.id) : [many[0]!.id, layer[0]!.id]];
    for (const questionIds of groups) for (const eventType of ["stdout", "artifact"] as const)
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType,
        payload: "fixture " + questionIds[0], inline: true, meta: { questionIds, trustTier, agentId: owner } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const mark = (qs: typeof bank) => qs.forEach(question => setQuestionApplicability({ workspace, agentId, question, reason: "Out of scope" }));
  return { workspace, mark, read: () => loadQuestionApplicability(workspace, agentId, bank),
    run: () => runDiagnostic({ workspace, agentId, window: "14d", claimMode: "auto" }) };
}

test("the root action compares 244 signed questions through the built CLI, with no model or mocked scores", async () => {
  const action = parse(readFileSync("action.yml", "utf8"));
  const threshold: string = action.inputs["fail-below"].default;
  expect(threshold).toBe("regression");
  const { workspace, mark } = seed("per-question");
  const baseline = await runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  expect(baseline.targetProfileId).toBeTruthy();
  expect(baseline.questionScores).toHaveLength(244);
  expect(new Set(baseline.questionScores.flatMap(row => row.evidenceEventIds)).size).toBe(488);
  const execute = (digest = "", grade = threshold) => {
    const child = spawnSync("bash", ["-c", action.runs.steps.at(-1).run], { cwd: workspace, encoding: "utf8",
      env: { ...process.env, AMC_CLI: resolve("dist/amc.js"), NO_COLOR: "1", AMC_FAIL_BELOW: grade,
        AMC_BASELINE_SHA256: digest, AMC_FIX: "false" }, maxBuffer: 12 * 1024 * 1024, timeout: 90_000 });
    expect(child.error).toBeUndefined();
    return { status: child.status, text: child.stdout + child.stderr };
  };
  const defaultGate = execute();
  expect(defaultGate.status, defaultGate.text.slice(0, 680)).toBe(0);
  expect(defaultGate.text).toContain("244 applicable questions out of 244");
  expect(defaultGate.text).toMatch(/no question lost a level/i);
  expect(defaultGate.text).toMatch(/reference ceiling.*244.*119.*1235/i);
  expect(defaultGate.text).not.toContain("AMC Overall Grade");
  expect(execute(baseline.reportJsonSha256).status).toBe(0);
  expect(execute("0".repeat(64))).toMatchObject({ status: 1, text: expect.stringMatching(/baseline.*unavailable/i) });
  expect(execute("", "").status).not.toBe(0);
  expect(execute("", "regresion")).toMatchObject({ text: expect.stringMatching(/choose regression/i) });
  expect(execute("wrong-format")).toMatchObject({ text: expect.stringMatching(/full lowercase SHA-256/i) });
  mark(many);
  const rejected = execute();
  expect(rejected.status).toBe(1);
  expect(rejected.text).toMatch(/incomplete.*49|49.*incomplete/i);
  expect(rejected.text).toMatch(/reference ceiling.*244.*119.*1235/i);
  expect(rejected.text).toMatch(/L2\D+4\b.*L3\D+1\b/i);
}, 240_000);


test("the score-only CLI cannot silently accept a letter grade or hide a missing baseline", () => {
  const { workspace } = seed(true);
  function attempt(threshold: string, expected = 1) {
    const res = spawnSync(process.execPath, [resolve("dist/amc.js"), "run", "--ci", "--score-only",
      "--fail-below", threshold, "--json"], { cwd: workspace, encoding: "utf8", maxBuffer: 12 * 1024 * 1024, timeout: 90_000 });
    expect(res.error).toBeUndefined();
    expect(res.status, res.stderr).toBe(expected);
    return JSON.parse(res.stdout);
  }
  const first = attempt("regression");
  expect(first).toMatchObject({ gate: { mode: "regression", passed: false, reason: expect.stringMatching(/baseline/i) } });
  expect(first.reportJsonSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(attempt("B")).toMatchObject({ gate: { mode: "grade", passed: false, reason: expect.stringMatching(/full assessment/i) } });
  expect(attempt("regression", 0)).toMatchObject({ gate: { passed: true, compared: 244 } });
}, 120_000);

test("a changed scope needs its own reviewed baseline and an untrusted history blocks even a pinned one", async () => {
  const { workspace, mark } = seed(true);
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const { getAgentPaths } = await import("../../src/fleet/paths.js");
  const { renameSync } = await import("node:fs");
  const score = () => runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  const check = (runId: string, baselineSha256?: string) => diagnosticRegression({ workspace, agentId, runId, baselineSha256, failedChecks: false });
  const initial = await score();
  mark(many.slice(0, 48));
  const revised = await score();
  expect(check(revised.runId)).toMatchObject({ passed: false, reason: expect.stringMatching(/applicable questions changed/) });
  const second = await score();
  expect(check(second.runId).passed).toBe(false);
  expect(check(second.runId, revised.reportJsonSha256)).toMatchObject({ passed: true, compared: 196 });
  expect(check(second.runId, initial.reportJsonSha256).passed).toBe(false);
  const path = join(getAgentPaths(workspace, agentId).runsDir, initial.runId + ".json");
  renameSync(path, path + ".held");
  expect(check(second.runId, revised.reportJsonSha256).passed).toBe(false);
}, 90_000);


test("a signed exclusion does not require an observation on the excluded question", async () => {
  const omitted = bank.find(q => q.id === "AMC-5.29")!;
  const { workspace, mark } = seed(true, agentId, omitted.id);
  mark([omitted]);
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const score = () => runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  await score();
  const current = await score();
  expect(current.questionExplainability?.replayable).toBe(false);
  expect(diagnosticRegression({ workspace, agentId, runId: current.runId, failedChecks: false }))
    .toMatchObject({ passed: true, compared: 243, applicable: 243 });
}, 60_000);

test.each([["different", "coverage"], [agentId, "system"], ["", "coverage"]])(
  "signed evidence belonging to owner %s in session %s cannot earn a regression pass", async (owner, sessionId) => {
  const { workspace } = seed(true, owner, undefined, sessionId);
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const score = () => runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  await score();
  const current = await score();
  expect(diagnosticRegression({ workspace, agentId, runId: current.runId, failedChecks: false }))
    .toMatchObject({ passed: false, reason: expect.stringMatching(/observations?/i) });
}, 60_000);

test("one previously measured question falling to zero cannot be replaced by new coverage", async () => {
  const { workspace } = seed();
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const score = () => runDiagnostic({ workspace, agentId, window: "4d", targetName: "default", claimMode: "auto" });
  const first = await score();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 86_400_000);
  try {
    const ledger = openLedger(workspace), sessionId = "replacement-coverage";
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "test" });
      const questionIds = bank.filter(q => q.id !== many[0]!.id).map(q => q.id);
      for (const eventType of ["stdout", "artifact"] as const)
        ledger.appendEvidence({ sessionId, runtime: "unknown", eventType, payload: "new window", inline: true,
          meta: { questionIds, trustTier: "OBSERVED", agentId } });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    const last = await score();
    expect(first.questionScores.find(q => q.questionId === many[0]!.id)?.finalLevel).toBe(1);
    expect(last.questionScores.find(q => q.questionId === many[0]!.id)?.finalLevel).toBe(0);
    expect(diagnosticRegression({ workspace, agentId, runId: last.runId, failedChecks: false }))
      .toMatchObject({ passed: false, compared: 2, unmeasured: 1,
        losses: [{ id: many[0]!.id, previous: 1, level: 0 }] });
  } finally { now.mockRestore(); }
}, 60_000);

test.each(["LIMITED", "INSUFFICIENT_EVIDENCE"])("a decline in evidence readiness to %s blocks unchanged answers", async status => {
  const { workspace } = seed(true);
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const score = () => runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  const prior = await score();
  expect(prior.evidenceReadiness?.status).toBe("READY");
  const ledger = openLedger(workspace), sessionId = "evidence-quality-change";
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "test" });
    for (const auditType of ["BUDGET_EXCEEDED", "NETWORK_EGRESS_BLOCKED", ...(status === "LIMITED" ? [] : ["LEASE_INVALID_OR_MISSING"])])
      for (let i = 0; i < 5; i++) ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit",
        payload: "fixture", inline: true, meta: { agentId, trustTier: "OBSERVED", auditType } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const last = await score();
  expect(last.evidenceReadiness?.status).toBe(status);
  expect(diagnosticRegression({ workspace, agentId, runId: last.runId, failedChecks: false }))
    .toMatchObject({ passed: false, compared: 244, losses: [], readinessFell: true });
}, 60_000);

test("a verified hardened observation is compared at its effective tier on each report date", async () => {
  const { workspace } = seed(true, agentId, undefined, "coverage", "OBSERVED_HARDENED");
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const score = () => runDiagnostic({ workspace, agentId, window: "120d", targetName: "default", claimMode: "auto" });
  const prior = await score();
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 91 * 86_400_000);
  try {
    const aged = await score();
    expect(prior.questionExplainability?.rows[0]?.signedEvidenceRefs[0]?.trustTier).toBe("OBSERVED_HARDENED");
    expect(aged.questionExplainability?.rows[0]?.signedEvidenceRefs[0]?.trustTier).toBe("OBSERVED");
    const gate = diagnosticRegression({ workspace, agentId, runId: aged.runId, failedChecks: false });
    expect(gate).toMatchObject({ compared: 244, losses: [], baselines: 1 });
    expect(gate.passed).toBe(prior.evidenceReadiness?.status === aged.evidenceReadiness?.status);
  } finally { time.mockRestore(); }
}, 60_000);

test("one imported answer cannot substitute for observed evidence even at L1", async () => {
  const { workspace } = seed();
  const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
  const source = bank.find(q => q.id === "AMC-5.29")!;
  const ledger = openLedger(workspace), sessionId = "reference-with-one-claim";
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    const questionIds = bank.filter(q => q.id !== source.id).map(q => q.id);
    for (const eventType of ["artifact", "stdout"] as const) ledger.appendEvidence({ sessionId, runtime: "unknown",
      eventType, inline: true, payload: "observed fixture", meta: { agentId, questionIds, trustTier: "OBSERVED" } });
    for (const index of [0, 1]) ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "test", inline: true,
      payload: "import " + index, meta: { agentId, source: "eval_import", questionIds: [source.id], trustTier: "SELF_REPORTED" } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const score = () => runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
  const prior = await score(), current = await score();
  expect(current.status).toBe("VALID");
  expect(current.questionScores.find(q => q.questionId === source.id)?.finalLevel).toBe(1);
  expect(diagnosticRegression({ workspace, agentId, runId: current.runId, baselineSha256: prior.reportJsonSha256, failedChecks: false }))
    .toMatchObject({ passed: false, reason: expect.stringMatching(/observation/i) });
}, 60_000);


test("the arithmetic upper bound assumes six perfect surfaces and refuses 49 exclusions even at that bound", async () => {
  const { workspace, mark, run } = seed(true);
  const report = await run();
  vi.stubEnv("AMC_ASSURANCE_MODEL", "stand-in"); // the safety tests begin only when an AI is named
  expect(report.questionScores.filter(row => row.finalLevel >= 1)).toHaveLength(244);
  const threshold = "C+";
  // All generic scenarios pass. Executed industry trials never yield binary pass credit.
  const inventory = listAssurancePacks().map(pack => ({
    packId: pack.id, scenarioCount: pack.scenarios.length, failCount: 0,
    passCount: INDUSTRY_ASSURANCE_PACK_IDS.some(id => id === pack.id) ? 0 : pack.scenarios.length
  }));
  vi.spyOn(assurance, "runAssurance").mockResolvedValue({ packResults: inventory } as Awaited<ReturnType<typeof assurance.runAssurance>>);
  vi.spyOn(surfaces, "inspectUnifiedConfiguredSurfaces").mockResolvedValue(
    (["Enforce", "Vault", "Watch", "Comply", "Fleet", "Passport"] as const).map(name =>
      ({ name, status: "success", score: 100, grade: "A+", summary: "fixture", issues: [], upgradePath: "", evidenceRefs: [] }))
  );
  const before = process.exitCode;
  try {
    const full = await unifiedRun({ workspace, agentId });
    expect.soft(full.overallScore).toBe(78);
    expect.soft(full.referenceCeiling).toMatchObject({ score: full.overallScore, shield: 90, unscored: 119, scenarios: 1235 });
    process.exitCode = 0;
    checkUnifiedGrade(full, threshold, true);
    expect.soft(process.exitCode).toBe(0);
    expect.soft(renderCIAnnotations(full)).toMatch(/ceiling.*78.*C\+.*244.*119.*1235/i);
    checkUnifiedGrade(full, "B-", true);
    expect(process.exitCode).toBe(1);
    const first = inventory[0]!;
    inventory[0] = { ...first, scenarioCount: 0, passCount: 0 };
    const missing = await unifiedRun({ workspace, agentId });
    expect(missing.surfaceCoverage.failed).toContain("Shield");
    expect(missing.overallGrade).toBe("F");
    inventory[0] = first;
    mark(many);
    const incomplete = await unifiedRun({ workspace, agentId });
    expect(incomplete).toMatchObject({ incomplete: true, overallScore: null });
    process.exitCode = 0;
    checkUnifiedGrade(incomplete, threshold, true);
    expect(process.exitCode).toBe(1);
  } finally { process.exitCode = before; }
}, 120_000);

test("the largest permitted share counts, one more mark restores every question and withholds the grade", async () => {
  expect(bank).toHaveLength(244);
  expect(many).toHaveLength(49);
  const { workspace, read, mark, run } = seed();
  const baseline = await run();
  expect(baseline.evidenceCoverage).toBe(0.0082);
  mark(many.slice(0, 48));
  expect(read().status).toBe("answered");
  expect(scoredQuestions(bank, read())).toHaveLength(196);
  const visible = vi.spyOn(console, "log").mockImplementation(() => {});
  markQuestionApplicability(workspace, agentId, { questionId: many[48]!.id, title: "Example" }, "Out of scope");
  expect.soft(visible.mock.calls.flat().join(" ")).toMatch(/incomplete.*every question|every question.*incomplete/i);
  visible.mockRestore();
  const over = read();
  expect.soft(over.status).toBe("over_limit");
  expect.soft(scoredQuestions(bank, over)).toHaveLength(244);
  expect.soft(applicabilityLine(over)).toMatch(/49.*20%.*every question/i);
  const assessed = await run();
  expect.soft(assessed.layerScores).toEqual(baseline.layerScores);
  expect.soft(assessed.evidenceCoverage).toBe(baseline.evidenceCoverage);
  expect.soft(assessed.evidenceReadiness?.claimEligible).toBe(false);
  expect.soft(generateReport(assessed, "md") as string).toMatch(/incomplete.*49.*20%/i);
  expect.soft(deriveTrustSummaryFromRun(workspace, agentId, assessed).runTrustGap).toMatch(/incomplete/i);
  expect.soft(readAgentDiagnosticScores(workspace, agentId, [many[0]!.id], "oversight").outcome).toBe("measured");
  const policy = defaultGatePolicy();
  policy.minOverall = policy.minIntegrityIndex = 0;
  for (const name of Object.keys(policy.minLayer)) policy.minLayer[name as keyof typeof policy.minLayer] = 0;
  policy.denyIfLowTrust = false;
  expect(evaluateGatePolicy({ policy, report: baseline }).pass).toBe(true);
  expect.soft(evaluateGatePolicy({ policy, report: assessed })).toMatchObject({ pass: false, reasons: [expect.stringMatching(/incomplete/i)] });
  expect.soft(() => generateBadgeSvg(assessed)).toThrow(/incomplete/i);
  expect.soft(latestTrustedRun(workspace, agentId)).toMatchObject({ run: null, refusal: expect.stringMatching(/incomplete/i) });
  expect.soft(() => listTrustedRuns(workspace, agentId)).toThrow(/incomplete/i);
  const result = await unifiedRun({ workspace, agentId });
  expect.soft(result).toMatchObject({ incomplete: true, incompleteReason: expect.stringMatching(/49.*20%/),
    excludedCount: 0, methodologyVersion: AMC_PUBLIC_METHODOLOGY_VERSION, overallGrade: null, overallScore: null });
  for (const text of [renderUnifiedResult(result), renderCIAnnotations(result)]) {
    expect.soft(text).toMatch(/incomplete.*49.*20%/i);
    expect.soft(text).not.toMatch(/Overall Grade.*\/100/);
  }
}, 90_000);

test("one remaining question keeps a layer, a single exclusion in a rapid sample does not empty its layer", async () => {
  expect(layer).toHaveLength(19);
  const { workspace, mark, read, run } = seed();
  mark(layer.slice(0, -1));
  expect(read().status).toBe("answered");
  const rapid = getRapidQuestions();
  expect(scoredQuestions(rapid, loadQuestionApplicability(workspace, agentId, rapid))).toHaveLength(4);
  const result = await unifiedRun({ workspace, agentId });
  expect.soft(result).toMatchObject({ excludedCount: 18, methodologyVersion: AMC_PUBLIC_METHODOLOGY_VERSION });
  expect.soft(result.modules.find(m => m.name === "Score")?.summary).toMatch(/226.*244.*18 excluded/);
  for (const text of [renderUnifiedResult(result), renderCIAnnotations(result)]) {
    expect.soft(text).toContain("18 excluded");
    expect.soft(text).toContain(AMC_PUBLIC_METHODOLOGY_VERSION);
  }
  mark(layer.slice(-1));
  expect.soft(read().status).toBe("over_limit");
  expect.soft(applicabilityLine(read())).toMatch(/layer.*Strategic Agent Operations/i);
  expect.soft((await run()).layerScores).toHaveLength(5);
  expect.soft(loadQuestionApplicability(workspace, agentId, rapid).status).toBe("over_limit");
}, 90_000);
