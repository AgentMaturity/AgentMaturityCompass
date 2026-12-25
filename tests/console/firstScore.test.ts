import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { loadRunReport } from "../../src/diagnostic/runReportResolution.js";
import { evaluateDiagnosticEvidenceReadiness } from "../../src/diagnostic/evidenceReadiness.js";
import { calculateForecast } from "../../src/forecast/forecastEngine.js";
import { awaitingEvidence, notYetScoredReason, confirmedAssessment } from "../../src/console/assets/firstScore.js";
import { plainCodeHtml } from "../../src/console/assets/plainError.js";
import * as dailyView from "../../src/console/assets/dailyView.js";
import { emptyState, moreInfo } from "../../src/console/assets/pageKit.js";
import { stamp } from "../../src/console/assets/home/facts.js";

/** T-145: the agent page reads a run with no accepted evidence as "Not yet scored.", not as a 0.0 dial with a red line. */
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const app = readFileSync("src/console/assets/app.js", "utf8");
const bodyOf = (signature: string): string => {
  const start = app.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return app.slice(start, app.indexOf("\n}\n", start) + 2);
};
const escape = (text: unknown) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/** renderAgent from app.js, run as tests/console/brokenPages.test.ts runs it, against the given status, report and forecast. */
async function renderAgentPage(report: unknown, latestRun: unknown, forecast: unknown, assessment?: unknown): Promise<string> {
  const root = { innerHTML: "", querySelector: () => null };
  const apiGet = async (path: string) => path === "/agents/default/status?view=assessment" ? assessment
    : path.endsWith("/status") ? { agentId: "default", latestRun } : path.startsWith("/forecast/latest") ? forecast : report;
  const context = vm.createContext({ ...dailyView, emptyState, moreInfo, stamp, awaitingEvidence, notYetScoredReason, confirmedAssessment, htmlEscape: escape, plainCodeHtml, root,
    currentAgent: () => "default", apiGet, renderBars: () => {}, bindFullScore: () => {}, agentStrip: null, refreshUnifiedBanner: async () => {}, document: { getElementById: () => null } });
  vm.runInContext([bodyOf("function apiPayload(envelope)"), bodyOf("function shortId(value"), bodyOf("function formatTime(value)"), bodyOf("const UNTRUSTED_SEAL_LABEL"),
    bodyOf("function runStateSummary(agentId, latestRun)"), bodyOf("function runStateWarning(latestRun)"),
    bodyOf("async function renderAgent()")].join("\n"), context);
  await (context.renderAgent as () => Promise<void>)();
  return root.innerHTML;
}

/** The body GET /runs/:id/report serves: the stored report with its readiness evaluated. */
const served = (report: Record<string, unknown>): Record<string, unknown> & { evidenceReadiness: ReturnType<typeof evaluateDiagnosticEvidenceReadiness> } =>
  ({ ...report, evidenceReadiness: evaluateDiagnosticEvidenceReadiness(report as never) });

const verifiedEmpty = served({ status: "VALID", verificationPassed: true, trustBoundaryViolated: false, trustBoundaryMessage: null, integrityIndex: 0,
  trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS", evidenceCoverage: 0, evidenceTrustCoverage: { observed: 0, attested: 0, selfReported: 0 },
  invalidReceiptsCount: 0, correlationWarnings: [] });

const scoredReport = served({ ...verifiedEmpty, agentId: "default", runId: "run-2", integrityIndex: 0.9, trustLabel: "HIGH TRUST",
  evidenceCoverage: 0.9, evidenceTrustCoverage: { observed: 0.9, attested: 0.1, selfReported: 0 },
  layerScores: [{ layerName: "Skills", avgFinalLevel: 3 }] });
const latestRun = { runId: "run-2", ts: 42, status: "VALID", trustLabel: "HIGH TRUST", sealVerified: true, claimEligible: true, evidenceStatus: "READY" };
const assessment = { agentId: "default", state: "reported", latest: { runId: "run-2", ts: 42, level: 3, evidenceStatus: "READY",
  claimKind: "observed", statusDimensions: { result: "pass", evidence: "sufficient" } } };

describe("first score state", () => {
  test.each(["LIMITED", "INSUFFICIENT_EVIDENCE"])("keeps a confirmed %s report separate from a missing seal", async status => {
    const summary = { ...latestRun, evidenceStatus: status, claimEligible: false, trustLabel: "LOW TRUST" };
    const report = { ...scoredReport, evidenceReadiness: { status, claimEligible: false }, trustLabel: "LOW TRUST" };
    const row = { ...assessment.latest, evidenceStatus: status, level: null, label: "Test reason",
      claimLabel: "Claim: Observed · Result: not evaluated", statusDimensions: { result: "not_evaluated", evidence: "incomplete" } };
    const html = (patch = {}) => renderAgentPage(report, summary, null, { ...assessment, latest: { ...row, ...patch } });
    const page = await html();
    expect.soft(page).toContain("Test reason");
    expect.soft(page).toContain("Code: VALID");
    expect.soft(page).toContain("Code: " + status);
    expect.soft(page).not.toMatch(/Code: (ELIGIBLE|UNVERIFIED)|agent-score|3\.000/);
    for (const patch of [{ runId: "other" }, { ts: 99 }, { level: 1 }, { evidenceStatus: "READY" }, { statusDimensions: { result: "pass" } }]) {
      expect(await html(patch)).not.toMatch(/Test reason|Code: (ELIGIBLE|VALID)|agent-score/);
    }
  });

  test("My Agent withholds the dial and the claim when A4 cannot support that exact result", async () => {
    for (const response of [null, { ...assessment, state: "untrusted" }, { ...assessment, agentId: "other" },
      ...[{ runId: "run-3" }, { ts: 13 }, { level: null }, { level: NaN }, { level: 6 }, { evidenceStatus: "LIMITED" },
        { claimKind: "self_reported" }, { statusDimensions: { result: "not_evaluated", evidence: "insufficient" } }]
        .map(fields => ({ ...assessment, latest: { ...assessment.latest, ...fields } }))]) {
      const page = await renderAgentPage(scoredReport, latestRun, null, response);
      expect(page).not.toMatch(/agent-score|3\.000|ELIGIBLE|Claims.*Allowed|HIGH TRUST|Code: (VALID|READY)|0\.900/);
      expect(page).toContain("Level withheld");
      expect(page).toContain("Overall: <strong>N/A</strong>");
    }
    for (const fields of [{ runId: "run-1" }, { agentId: "other" }, { layerScores: [{ avgFinalLevel: 5 }] },
      { evidenceReadiness: { status: "LIMITED", claimEligible: false } }]) {
      expect(await renderAgentPage({ ...scoredReport, ...fields }, latestRun, null, assessment)).not.toMatch(/agent-score|3\.000|ELIGIBLE/);
    }
  });

  test("a fresh workspace's first baseline run is not yet scored, with the observed-run counts", async () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-first-score-"));
    roots.push(ws);
    process.env.AMC_VAULT_PASSPHRASE = "first-score-test-passphrase";
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const run = await runDiagnostic({ workspace: ws, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    const report = served(loadRunReport(ws, run.runId, "default") as unknown as Record<string, unknown>);
    expect(report.status).toBe("INVALID"); // the monitor key is not pinned yet; the ledger is intact
    expect(awaitingEvidence(report, false)).toBe(true);
    const forecast = calculateForecast({ workspace: ws, scope: { type: "AGENT", id: "default" } }).forecast;
    expect(notYetScoredReason(forecast)).toBe("No evidence accepted yet: AMC has 0 of the 4 observed runs it needs before it can forecast this agent.");
  }, 120_000);

  test("no report at all is not yet scored", () => {
    expect(awaitingEvidence(null, false)).toBe(true);
    expect(notYetScoredReason(null)).toBe("No evidence accepted yet.");
    expect(notYetScoredReason({ reasons: ["OBSERVED_RUNS_BELOW_MIN:0<4"] }))
      .toBe("No evidence accepted yet: AMC has 0 of the 4 observed runs it needs before it can forecast this agent.");
  });

  test("a verified run with no accepted evidence is not yet scored", () => {
    expect(awaitingEvidence(verifiedEmpty, false)).toBe(true);
  });

  test("an invalid, unverified, tampered or warned run keeps the red warning", () => {
    expect(awaitingEvidence(verifiedEmpty, true)).toBe(false); // seal fails
    expect(awaitingEvidence(served({ ...verifiedEmpty, status: "INVALID", verificationPassed: false }), false)).toBe(false);
    expect(awaitingEvidence(served({ ...verifiedEmpty, trustBoundaryViolated: true, trustBoundaryMessage: "crossed" }), false)).toBe(false);
    expect(awaitingEvidence({ ...verifiedEmpty, invalidReceiptsCount: 1 }, false)).toBe(false);
    expect(awaitingEvidence({ ...verifiedEmpty, correlationWarnings: ["Trace receipt invalid."] }, false)).toBe(false);
    expect(awaitingEvidence({ ...verifiedEmpty, evidenceReadiness: undefined }, false)).toBe(false);
    // An unsigned run is never "awaiting evidence", even when its ledger failed only for an unpinned monitor key.
    expect(awaitingEvidence({ ...verifiedEmpty, status: "UNSIGNED", verificationPassed: false, ledgerUnpinnedOnly: true }, false)).toBe(false);
  });

  test("a scored run keeps its dial", () => {
    const scored = served({ ...verifiedEmpty, integrityIndex: 0.9, trustLabel: "HIGH TRUST", evidenceCoverage: 0.9,
      evidenceTrustCoverage: { observed: 0.9, attested: 0.1, selfReported: 0 } });
    expect(scored.evidenceReadiness.status).toBe("READY");
    expect(awaitingEvidence(scored, false)).toBe(false);
  });

  test("the agent page renders the empty state and reason for no evidence, the red line for an unverified run, the dial for a score", async () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-first-score-page-"));
    roots.push(ws);
    process.env.AMC_VAULT_PASSPHRASE = "first-score-test-passphrase";
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const run = await runDiagnostic({ workspace: ws, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    const fresh = served(loadRunReport(ws, run.runId, "default") as unknown as Record<string, unknown>);
    const forecast = calculateForecast({ workspace: ws, scope: { type: "AGENT", id: "default" } }).forecast;

    const fresher = await renderAgentPage(fresh, { runId: run.runId, status: "INVALID", trustLabel: String(fresh.trustLabel), sealVerified: true }, forecast);
    expect(fresher).toContain("<p>Not yet scored.</p>");
    expect(fresher).toContain('<p class="muted" id="agentNotScoredReason">No evidence accepted yet: AMC has 0 of the 4 observed runs it needs before it can forecast this agent.</p>');
    expect(fresher).toContain('<button id="agentRunScore"');
    expect(fresher).toContain("Overall: <strong>N/A</strong>");
    expect(fresher).not.toContain("agent-score");
    expect(fresher).not.toContain("Do not rely on this run");
    expect(fresher).toContain("About this score"); // the run's detail stays one click away

    const unverified = served({ ...fresh, ledgerUnpinnedOnly: undefined });
    const red = await renderAgentPage(unverified, { runId: run.runId, status: "INVALID", trustLabel: String(fresh.trustLabel), sealVerified: true }, forecast);
    expect(red).toContain('Do not rely on this run: its status is “<span class="code-word" title="Code: INVALID">Does not check out</span>”');
    expect(red).not.toContain("Not yet scored.");

    const dial = await renderAgentPage(scoredReport, latestRun, forecast, assessment);
    expect(dial).toContain("agent-score");
    expect(dial).toContain("Overall: <strong>3.000</strong>");
    expect(dial).not.toContain("Not yet scored.");
    expect(dial).not.toContain("Do not rely on this run");
  }, 120_000);

  test("a latest run with no run id and no report keeps its red warning", async () => {
    const sealBroken = await renderAgentPage(null, { runId: "", status: "VALID", sealVerified: false }, null);
    expect(sealBroken).toContain("it does not pass its seal check");
    const invalid = await renderAgentPage(null, { runId: "", status: "INVALID", trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS", sealVerified: true }, null);
    expect(invalid).toContain('Do not rely on this run: its status is “<span class="code-word" title="Code: INVALID">Does not check out</span>”');
    const none = await renderAgentPage(null, null, null);
    expect(none).toContain("<p>Not yet scored.</p>");
    expect(none).not.toContain("Do not rely on this run");
  });
});
