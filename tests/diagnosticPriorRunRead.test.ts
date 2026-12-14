import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import * as audits from "../src/diagnostic/audits.js";
import * as receipts from "../src/diagnostic/runVerdictReceipt.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as metrics from "../src/score/metricValidity.js";
import * as files from "../src/utils/fs.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

vi.mock("node:crypto", async importOriginal => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});

test("diagnostic trends retain a sealed prior run without an unbounded path read", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-diagnostic-prior-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "diagnostic-prior-fixture");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const agentId = "default";
    const runs = getAgentPaths(workspace, agentId).runsDir;
    const prior = { agentId, runId: "prior", ts: 1, windowStartTs: 0, windowEndTs: 1, status: "VALID" as const, layerScores: [] };
    const file = writeAnchoredRun(workspace, runs, prior);
    writeAnchoredRun(workspace, runs, { ...prior, runId: "next" });
    writeAnchoredRun(workspace, runs, { ...prior, runId: "sealed-only" }, { anchor: false });
    const expected = ["next", "prior"];
    const assurance = join(getAgentPaths(workspace, agentId).reportsDir, "assurance");
    mkdirSync(assurance, { recursive: true });
    writeFileSync(join(assurance, "unsigned.json"), JSON.stringify({ ts: Date.now() }));
    const findings = vi.spyOn(audits, "persistAuditFindings");
    const readUtf8 = files.readUtf8;
    const reads = vi.spyOn(files, "readUtf8").mockImplementation((path) => {
      if (path === file) throw new Error("Test guard stopped an unbounded report read");
      return readUtf8(path);
    });
    const validation = vi.spyOn(metrics, "buildMetricValidationReport");
    await runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
    expect(reads).not.toHaveBeenCalledWith(file);
    expect(validation.mock.calls.at(-1)?.[1]?.map((row) => row.runId)).toEqual(expected);
    const refusal = findings.mock.calls.flatMap(([, rows]) => rows).find((row) => row.auditType === "ASSURANCE_REPORT_UNVERIFIABLE");
    expect(refusal?.message).toContain("could not be read or verified");
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("a signed failure receipt leaves the next diagnostic identical to base selection and output", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-diagnostic-failure-receipt-"));
  const agentId = "default";
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "diagnostic-failure-receipt-fixture");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "shared", witnessing: false });
    const ledger = openLedger(workspace);
    const sourceIds: string[] = [];
    try {
      ledger.startSession({ sessionId: "monitored", runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      for (const payload of ["first monitored output", "second monitored output"]) {
        sourceIds.push(ledger.appendEvidence({ sessionId: "monitored", runtime: "amc", eventType: "stdout", payload, inline: true }));
      }
      ledger.sealSession("monitored");
    } finally { ledger.close(); }

    const input = { workspace, agentId, window: "14d", claimMode: "auto" as const };
    // The runner and publication body at 367de6b73 are identical. The old publisher only inserted the run index.
    const omittedReceipt = vi.spyOn(receipts, "appendDiagnosticFailureReceipt").mockImplementationOnce(() => undefined);
    const failed = await runDiagnostic(input, undefined, { synchronousSeal: true });
    expect(failed.status).toBe("INVALID");
    expect(omittedReceipt).toHaveBeenCalledOnce();
    omittedReceipt.mockRestore();

    const selected = vi.spyOn(audits, "deriveDeterministicAudits");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    vi.mocked(randomUUID).mockReturnValue("aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa");
    const outputMarkdown = join(workspace, "later.md");
    const base = await runDiagnostic({ ...input, noSign: true }, outputMarkdown);
    const outputJson = join(getAgentPaths(workspace, agentId).runsDir, `${base.runId}.json`);
    const baseJson = readFileSync(outputJson), baseMarkdown = readFileSync(outputMarkdown);
    const baseSelection = selected.mock.calls.at(-1)?.[0].map(row => row.id);
    expect(baseSelection).toEqual(expect.arrayContaining(sourceIds));

    const withReceipt = openLedger(workspace);
    try { receipts.appendDiagnosticFailureReceipt(withReceipt, failed); } finally { withReceipt.close(); }
    const current = await runDiagnostic({ ...input, noSign: true }, outputMarkdown);
    expect(selected.mock.calls.at(-1)?.[0].map(row => row.id)).toEqual(baseSelection);
    expect(current.reportJsonSha256).toBe(base.reportJsonSha256);
    expect(readFileSync(outputJson)).toEqual(baseJson);
    expect(readFileSync(outputMarkdown)).toEqual(baseMarkdown);
  } finally {
    vi.restoreAllMocks();
    vi.mocked(randomUUID).mockReset();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
});
