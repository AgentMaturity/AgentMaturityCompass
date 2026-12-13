import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { writeProvenancedAssuranceReport } from "../helpers/provenancedAssurance.js";
import { loadAssuranceSummary } from "../../src/diagnostic/assuranceSummary.js";
import { latestTrustedRun } from "../../src/governor/runTrust.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { closeLedgerDataKeys } from "../../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../../src/ledger/encryption/encryptMigration.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { budgetsPath } from "../../src/budgets/budgets.js";
import { toolsConfigPath } from "../../src/toolhub/toolhubValidators.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { runDiagnostic, runDiagnosticAtWindowEnd } from "../../src/diagnostic/runner.js";
import * as targets from "../../src/targets/targetProfile.js";
import type { DiagnosticReport } from "../../src/types.js";

const questionIds = getQuestionSet().questions.map(q => q.id);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) closeLedgerDataKeys(root);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function workspace() {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-diagnostic-accounting");
  const root = mkdtempSync(join(tmpdir(), "amc-diagnostic-accounting-"));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(root);
  return root;
}
function setRisk(root: string, riskTier: "med" | "high", id = "default") {
  const file = getAgentPaths(root, id).contextGraph;
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), riskTier }, null, 2));
}
async function protect(root: string) {
  const policy = loadOpsPolicy(root);
  policy.opsPolicy.encryption.protectedLedger = true;
  writeFileSync(opsPolicyPath(root), YAML.stringify(policy));
  signOpsPolicy(root);
  await encryptExistingLedger(root);
}
function seed(root: string, id?: string, ts = Date.now() - 1000) {
  const ledger = openLedger(root), sessionId = id ?? "coverage";
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    // Test arithmetic only. The two registered, tagged L1 shapes cover every question. No L2 ownership is claimed.
    for (const eventType of ["stdout", "artifact"] as const) ledger.appendEvidence({
      sessionId, runtime: "unknown", eventType, payload: "Two items", inline: true, ts,
      meta: { questionIds, trustTier: "OBSERVED", ...(id ? { agentId: id } : {}) }
    });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
}
function audit(root: string, sessionId: string, meta: Record<string, unknown>, ts = Date.now()) {
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", ts, payload: JSON.stringify(meta), inline: true, meta });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
}
function projection(r: DiagnosticReport) {
  return { integrity: r.integrityIndex, label: r.trustLabel, coverage: r.evidenceCoverage, trust: r.evidenceTrustCoverage,
    unsupported: r.unsupportedClaimCount, contradictions: r.contradictionCount, layers: r.layerScores,
    scores: r.questionScores.map(row => [row.questionId, row.finalLevel, row.supportedMaxLevel, row.flags, row.evidenceEventIds]) };
}
const run = (workspace: string, agentId = "default") => runDiagnostic({ workspace, window: "14d", agentId, claimMode: "auto" });

test("one broken configuration triggers the current run's penalty and limits the label, including a non-persisting preview", async () => {
  const root = workspace();
  seed(root);
  const base = await run(root);
  // Coverage 1. No LLM rows, so the configured gateway costs 0.05. No other penalty or change to a question gate.
  expect.soft(base).toMatchObject({ verificationPassed: true, evidenceCoverage: 1, integrityIndex: 0.95, trustLabel: "HIGH TRUST" });
  const file = budgetsPath(root);
  writeFileSync(file, readFileSync(file, "utf8") + "\n# changed after signing\n");
  // The broken budget signature incurs the 0.20 configuration minimum. The label sees at most 0.59.
  const expected = { verificationPassed: true, evidenceCoverage: 1, integrityIndex: 0.75, trustLabel: "LOW TRUST" };
  expect.soft(await runDiagnostic({ workspace: root, window: "14d", noSign: true })).toMatchObject(expected);
  expect.soft(await run(root)).toMatchObject(expected);
  expect.soft(await run(root)).toMatchObject(expected);
});

test("a failed ledger issuance verdict still overrides all penalties", async () => {
  const root = workspace();
  seed(root);
  const file = toolsConfigPath(root);
  writeFileSync(file, readFileSync(file, "utf8") + "\n# changed after signing\n");
  expect(await run(root)).toMatchObject({ verificationPassed: false, integrityIndex: 0, trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS" });
});

test("inflated owner answers cost 0.08 each when claimed and zero on the next automatic run", async () => {
  const root = workspace();
  seed(root);
  const answers = vi.spyOn(targets, "promptMaturityLevel").mockImplementation(async message =>
    /^Claimed level for AMC-1\.[12] /.test(message) ? 5 : 1);
  const claimed = await runDiagnostic({ workspace: root, window: "14d", claimMode: "owner" });
  expect(answers).toHaveBeenCalledTimes(questionIds.length);
  expect(claimed.inflationAttempts.map(row => row.questionId)).toEqual(["AMC-1.1", "AMC-1.2"]);
  // Coverage 1 minus 0.05 for no LLM, minus 2 * 0.08. Both claims stay at the supported level.
  expect.soft(claimed).toMatchObject({ unsupportedClaimCount: 2, integrityIndex: 0.79, trustLabel: "HIGH TRUST" });
  expect(claimed.questionScores.filter(row => row.flags.includes("FLAG_UNSUPPORTED_CLAIM")).map(row => row.finalLevel)).toEqual([1, 1]);
  expect(await run(root)).toMatchObject({ integrityIndex: 0.95, unsupportedClaimCount: 0 });
});

test("a gateway refusal and its derived finding represent one blocked request", async () => {
  const root = workspace();
  seed(root);
  audit(root, "gateway", { auditType: "NETWORK_EGRESS_BLOCKED" });
  // Coverage 1 minus 0.05 and 0.03. The per-question evidence map does not change.
  expect(await run(root)).toMatchObject({ integrityIndex: 0.92, trustLabel: "HIGH TRUST" });
});

test("an unsigned preview can compute penalties without writing diagnostic events into the signed ledger", async () => {
  const root = workspace();
  setRisk(root, "high");
  seed(root);
  const events = () => {
    const ledger = openLedger(root, { readonly: true });
    try { return ledger.getAllEvents().map(e => e.event_hash); } finally { ledger.close(); }
  };
  const before = events();
  vi.spyOn(targets, "promptMaturityLevel").mockImplementation(async m => m.startsWith("Claimed level for AMC-1.1 ") ? 5 : 1);
  const preview = await runDiagnostic({ workspace: root, window: "14d", noSign: true, claimMode: "owner" });
  // The same high-risk 0.60 base less one unsupported claim. No mutation or run signature is needed.
  expect(preview).toMatchObject({ unsupportedClaimCount: 1, integrityIndex: 0.52, trustLabel: "LOW TRUST" });
  expect(events()).toEqual(before);
});

test("a similar session name without a signed run marker cannot hide a real negative finding", async () => {
  const root = workspace();
  seed(root);
  audit(root, "audit-fictional-correlation", { source: "correlation", auditType: "TRACE_RECEIPT_INVALID" });
  await protect(root);
  // 1 minus 0.05 for no LLM and 0.05 for the invalid receipt.
  expect(await run(root)).toMatchObject({ evidenceCoverage: 1, integrityIndex: 0.9 });
});

test.each([false, true])("current high-risk findings count once and legacy scoring records never become activity (protected %s)", async encrypted => {
  const root = workspace();
  setRisk(root, "high");
  seed(root);
  audit(root, "old-missing", { auditType: "ASSURANCE_EVIDENCE_MISSING", questionId: "AMC-1.8", runId: "old" });
  audit(root, "audit-old-abc", { source: "derived", runId: "old", auditType: "UNSUPPORTED_HIGH_CLAIM" });
  audit(root, "audit-old-correlation", { source: "correlation", runId: "old", auditType: "TRACE_RECEIPT_INVALID" });
  if (encrypted) await protect(root);
  const a = await run(root), b = await run(root), c = await run(root);
  // At least five missing questions cap their combined penalty at 0.35. 1 - 0.35 - 0.05 = 0.60.
  expect(a).toMatchObject({ evidenceCoverage: 1, integrityIndex: 0.6, trustLabel: "HIGH TRUST", unsupportedClaimCount: 0 });
  expect(projection(b)).toEqual(projection(a));
  expect(projection(c)).toEqual(projection(a));
  const ledger = openLedger(root, { readonly: true });
  try {
    const written = ledger.getAllEvents().filter(e => e.session_id === a.runId).map(e => JSON.parse(e.meta_json));
    expect(written.length).toBeGreaterThanOrEqual(5);
    for (const meta of written) {
      expect(meta.source).toBe("derived");
      expect(meta.agentId).toBeUndefined();
    }
  } finally { ledger.close(); }
});

test("a high-risk agent's scoring records cannot penalize the next agent in the same workspace", async () => {
  const root = workspace();
  for (const agentId of ["alpha", "bravo"]) {
    scaffoldAgent(root, buildAgentConfig({ agentId, agentName: agentId, role: "assistant", domain: "general",
      primaryTasks: ["support"], stakeholders: ["owner"], riskTier: agentId === "alpha" ? "high" : "med",
      templateId: "openai", baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } }));
    setRisk(root, agentId === "alpha" ? "high" : "med", agentId);
    seed(root, agentId);
  }
  const before = await run(root, "bravo");
  const high = await run(root, "alpha");
  const after = await run(root, "bravo");
  expect.soft(before.integrityIndex).toBe(0.95);
  expect.soft(high.integrityIndex).toBe(0.6);
  expect(projection(after)).toEqual(projection(before));
  const ledger = openLedger(root, { readonly: true });
  try {
    const marked = ledger.getAllEvents().filter(e => e.session_id === high.runId).map(e => JSON.parse(e.meta_json));
    expect(marked.length).toBeGreaterThan(0);
    for (const row of marked) expect(row).toMatchObject({ runId: high.runId, source: "derived" });
  } finally { ledger.close(); }
});

test("a fixed scoring window includes the boundary, excludes later findings and ages evidence at that boundary", async () => {
  const root = workspace(), day = 86_400_000;
  const end = Date.now() - 7 * day;
  // The tagged evidence is 89 days old at the cutoff and 96 days old today. The coverage counts tags even when their observations lose weight.
  seed(root, undefined, end - 89 * day);
  audit(root, "boundary", { auditType: "NETWORK_EGRESS_BLOCKED" }, end);
  audit(root, "outside", { auditType: "UNSUPPORTED_HIGH_CLAIM" }, end + 1);
  const input = { workspace: root, window: "100d", claimMode: "auto" as const };
  const a = await runDiagnosticAtWindowEnd(input, end), b = await runDiagnosticAtWindowEnd(input, end);
  // Full coverage less one 0.03 refusal and the 0.05 missing-model penalty. The next millisecond cannot cost 0.08.
  expect(a).toMatchObject({ windowEndTs: end, windowStartTs: end - 100 * day, evidenceCoverage: 1,
    unsupportedClaimCount: 0, integrityIndex: 0.92, trustLabel: "HIGH TRUST" });
  expect(a.ts).toBeGreaterThan(end);
  expect(a.status).toBe("UNSIGNED");
  expect(a.runId).not.toBe(b.runId);
  expect(projection(a)).toEqual(projection(b));
  const present = await runDiagnostic(input);
  expect(present.unsupportedClaimCount).toBe(1);
  expect(present.evidenceCoverage).toBe(1);
  expect(a.evidenceTrustCoverage.observed).toBeGreaterThan(present.evidenceTrustCoverage.observed);
  expect(present.evidenceTrustCoverage.selfReported).toBeGreaterThanOrEqual(0.5);
});

test("an impossible window end is refused before a write", async () => {
  const root = workspace();
  const state = () => {
    const ledger = openLedger(root, { readonly: true });
    try { return [ledger.listRuns().length, ledger.getAllEvents().length]; } finally { ledger.close(); }
  };
  const before = state();
  for (const end of [-1, 0, 59_999, 60_000.1, NaN, Infinity, Date.now() + 100_000, Number.MAX_SAFE_INTEGER + 1])
    await expect(runDiagnosticAtWindowEnd({ workspace: root, window: "1m" }, end)).rejects.toThrow(/window end/i);
  expect(state()).toEqual(before);
});

test.each([false, true])("assurance uses authenticated exchange metadata under encryption (migrated %s)", async migrated => {
  const root = workspace();
  if (!migrated) await protect(root);
  writeProvenancedAssuranceReport(root, { name: "protected-a", packs: [{ packId: "injection", scenarios: [{ scenarioId: "one", pass: true }] }] });
  if (migrated) await protect(root);
  const summary = loadAssuranceSummary(root, "default", 0, Date.now());
  expect.soft(summary.packScores.get("injection")).toBe(100);
  expect(summary.unverifiableReports).toEqual([]);
});

test.each([false, true])("a historical assessment never publishes a run or changes the current gate (unsigned store %s)", async unsigned => {
  const root = workspace(), paths = getAgentPaths(root, "default");
  seed(root);
  const current = await run(root);
  const state = () => {
    const ledger = openLedger(root, { readonly: true });
    try { return [readdirSync(paths.runsDir), readdirSync(paths.reportsDir), ledger.listRuns().length, ledger.getAllEvents().length]; }
    finally { ledger.close(); }
  };
  const before = state();
  if (unsigned) vi.stubEnv("AMC_NO_SIGN", "1");
  const comparison = await runDiagnosticAtWindowEnd({ workspace: root, window: "14d" }, Date.now());
  expect(comparison.runSealSig).toBe("unsigned");
  if (unsigned) {
    const preview = openLedger(root, { store: "unsigned" });
    try {
      expect.soft(preview.listRuns()).toHaveLength(0);
      expect.soft(preview.getAllEvents()).toHaveLength(0);
    } finally { preview.close(); }
    vi.stubEnv("AMC_NO_SIGN", "0");
  }
  expect.soft(state()).toEqual(before);
  expect(latestTrustedRun(root, "default").run?.runId).toBe(current.runId);
});

test("a drift cap cannot use a run published after the historical cutoff", async () => {
  const root = workspace(), previous = await run(root);
  const ledger = openLedger(root, { readonly: true });
  let published: number;
  try { published = ledger.getRun(previous.runId)!.ts; } finally { ledger.close(); }
  expect(published).toBeGreaterThan(previous.ts);
  seed(root, undefined, previous.ts - 5);
  audit(root, "regression", { auditType: "DRIFT_REGRESSION_DETECTED" }, previous.ts - 1);
  const compare = (end: number) => runDiagnosticAtWindowEnd({ workspace: root, window: "14d", claimMode: "auto" }, end);
  const before = await compare(published - 1), after = await compare(published);
  expect(before.layerScores.some(row => row.avgFinalLevel > 0)).toBe(true);
  expect(after.layerScores.every(row => row.avgFinalLevel === 0)).toBe(true);
});

test("an unreadable protected payload cannot silently become a clean empty answer", async () => {
  const root = workspace();
  await protect(root);
  seed(root);
  const policy = loadOpsPolicy(root);
  policy.opsPolicy.retention.maxBlobBytes = 1;
  writeFileSync(opsPolicyPath(root), YAML.stringify(policy));
  signOpsPolicy(root);
  await expect(run(root)).rejects.toThrow(/payload-too-large/);
});
