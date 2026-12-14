import { mkdtempSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { listAssurancePacks } from "../../src/assurance/packs/index.js";
import { INDUSTRY_ASSURANCE_PACK_IDS } from "../../src/domains/domainRegistry.js";
import * as assurance from "../../src/assurance/assuranceRunner.js";
import * as surfaces from "../../src/unified/unifiedSurfaceInspection.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function seed(all = false) {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-applicability-test");
  const workspace = mkdtempSync(join(tmpdir(), "amc-applicability-grade-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  const ledger = openLedger(workspace), sessionId = "coverage";
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "test" });
    // One covered question in the excluded set and one outside it. An ignored list must preserve both.
    for (const eventType of ["stdout", "artifact"] as const) ledger.appendEvidence({ sessionId,
      runtime: "unknown", eventType, payload: "fixture", inline: true,
      meta: { questionIds: all ? bank.map(q => q.id) : [many[0]!.id, layer[0]!.id], trustTier: "OBSERVED", agentId } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const mark = (qs: typeof bank) => qs.forEach(question => setQuestionApplicability({ workspace, agentId, question, reason: "Out of scope" }));
  return { workspace, mark, read: () => loadQuestionApplicability(workspace, agentId, bank),
    run: () => runDiagnostic({ workspace, agentId, window: "14d", claimMode: "auto" }) };
}

test("the action can pass with evidence on all 244 questions and refuses 49 exclusions even at the same surface maximum", async () => {
  const { workspace, mark, run } = seed(true);
  const report = await run();
  expect(report.questionScores.filter(row => row.finalLevel >= 1)).toHaveLength(244);
  const action = parse(readFileSync("action.yml", "utf8"));
  const threshold = action.inputs["fail-below"].default;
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
