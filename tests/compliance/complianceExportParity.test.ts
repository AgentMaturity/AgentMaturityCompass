import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { generateComplianceReport, initComplianceMaps } from "../../src/compliance/complianceEngine.js";
import { complianceReportToMarkdown } from "../../src/compliance/complianceReport.js";
import { getValidationCatalogue } from "../../src/compliance/validationCatalogues.js";
import { evaluateValidationControl } from "../../src/compliance/validationControlEvidence.js";
import { collectValidationEvidence } from "../../src/compliance/validationEvidenceInputs.js";
import { persistAuditFindings } from "../../src/diagnostic/audits.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

/** S-19: two findings about compliance results that were read from the code, settled by a run of both outputs. */
const AGENT = "reviewed-agent";
let workspace: string;
beforeEach(() => {
  for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-compliance-parity-fixture");
  workspace = mkdtempSync(join(tmpdir(), "amc-compliance-parity-"));
  initWorkspace({ workspacePath: workspace, agentId: AGENT, trustBoundaryMode: "isolated", witnessing: false });
  initComplianceMaps(workspace);
});
afterEach(() => {
  lockVault(workspace);
  rmSync(workspace, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function record(agentId: string, meta: Record<string, unknown> = {}, eventType: "stdout" | "audit" = "stdout"): { sessionId: string; id: string } {
  const ledger = openLedger(workspace), sessionId = `monitored-${agentId}-${eventType}`;
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    const id = ledger.appendEvidence({ sessionId, runtime: "amc", eventType, payload: "{}", inline: true, meta: { agentId, ...meta } });
    ledger.sealSession(sessionId);
    return { sessionId, id };
  } finally { ledger.close(); }
}
const privacy = (agentId: string) => {
  const report = generateComplianceReport({ workspace, framework: "SOC2", window: "14d", agentId });
  return { report, row: report.categories.find(category => category.id === "soc2_privacy")! };
};

test("a violation the export counts against an agent is one its compliance report shows, and nobody else's does", async () => {
  const source = record(AGENT);
  record("another-agent");
  expect(privacy(AGENT).row).toMatchObject({ result: "not_evaluated", evidenceRefs: [] });
  const ledger = openLedger(workspace);
  let finding: string;
  try {
    [finding] = persistAuditFindings(ledger, [{ auditType: "POLICY_VIOLATION", sessionId: source.sessionId, runtime: "amc", severity: "HIGH",
      message: "Fixture policy violation", relatedEventIds: [source.id] }], "fixture-diagnostic") as [string];
  } finally { ledger.close(); }

  const evidence = await collectValidationEvidence({ workspace, agentId: AGENT, since: Date.now() - 86_400_000, now: Date.now() });
  const exported = evaluateValidationControl(getValidationCatalogue("iq-oq-pq").find(spec => spec.mapping.id === "oq-guard")!, AGENT, evidence);
  expect(exported).toMatchObject({ state: "failed", references: [expect.objectContaining({ id: finding, outcome: "violation" })] });

  expect(privacy(AGENT).row).toMatchObject({ result: "fail", status: "MISSING", evidenceRefs: [expect.objectContaining({ eventId: finding })] });
  expect(privacy(AGENT).row.reasons.join(" ")).toContain("Found denied audit events");
  expect(privacy("another-agent").row).toMatchObject({ result: "not_evaluated", evidenceRefs: [] });
});

test("no category can pass, however good the evidence, and the report says so instead of naming something to do", () => {
  record(AGENT, { controlIds: ["soc2_security", "soc2_availability", "soc2_privacy", "soc2_confidentiality", "soc2_processing_integrity"], trustTier: "OBSERVED" }, "audit");
  const { report } = privacy(AGENT);
  expect(report.categories.some(category => category.evidence === "sufficient" || category.admitted.length > 0)).toBe(true);
  expect(report.categories.filter(category => category.result === "pass")).toEqual([]);
  expect(report.coverage.satisfied).toBe(0);
  for (const category of report.categories) expect(category.neededToSatisfy.join(" "), category.id).toContain("No category can pass in this version of AMC");
  expect(report.nonClaims.join(" ")).toContain("No category can pass in this version of AMC: this report does not read which controls apply to you.");
  const text = complianceReportToMarkdown(report);
  expect(text).toContain("so no category can be SATISFIED yet");
  expect(text).not.toContain("A compiled plan must record");
});
