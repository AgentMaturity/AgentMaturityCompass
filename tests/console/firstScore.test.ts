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
import { awaitingEvidence, notYetScoredReason } from "../../src/console/assets/firstScore.js";
import { plainCodeHtml } from "../../src/console/assets/plainError.js";
import * as dailyView from "../../src/console/assets/dailyView.js";
import { emptyState, moreInfo } from "../../src/console/assets/pageKit.js";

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
async function renderAgentPage(report: unknown, latestRun: unknown, forecast: unknown): Promise<string> {
  const root = { innerHTML: "", querySelector: () => null };
  const apiGet = async (path: string) => path.endsWith("/status") ? { latestRun } : path.startsWith("/forecast/latest") ? forecast : report;
  const context = vm.createContext({ ...dailyView, emptyState, moreInfo, awaitingEvidence, notYetScoredReason, htmlEscape: escape, plainCodeHtml, root,
    currentAgent: () => "default", apiGet, renderBars: () => {}, bindFullScore: () => {}, document: { getElementById: () => null } });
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

describe("first score state", () => {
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
    expect(red).toContain("Do not rely on this run: its status is INVALID");
    expect(red).not.toContain("Not yet scored.");

    const scored = served({ ...verifiedEmpty, integrityIndex: 0.9, trustLabel: "HIGH TRUST", evidenceCoverage: 0.9,
      evidenceTrustCoverage: { observed: 0.9, attested: 0.1, selfReported: 0 }, layerScores: [{ layerName: "Skills", avgFinalLevel: 3 }] });
    const dial = await renderAgentPage(scored, { runId: "run-2", status: "VALID", trustLabel: "HIGH TRUST", sealVerified: true }, forecast);
    expect(dial).toContain("agent-score");
    expect(dial).toContain("Overall: <strong>3.000</strong>");
    expect(dial).not.toContain("Not yet scored.");
    expect(dial).not.toContain("Do not rely on this run");
  }, 120_000);

  test("a latest run with no run id and no report keeps its red warning", async () => {
    const sealBroken = await renderAgentPage(null, { runId: "", status: "VALID", sealVerified: false }, null);
    expect(sealBroken).toContain("it does not pass its seal check");
    const invalid = await renderAgentPage(null, { runId: "", status: "INVALID", trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS", sealVerified: true }, null);
    expect(invalid).toContain("Do not rely on this run: its status is INVALID");
    const none = await renderAgentPage(null, null, null);
    expect(none).toContain("<p>Not yet scored.</p>");
    expect(none).not.toContain("Do not rely on this run");
  });
});
