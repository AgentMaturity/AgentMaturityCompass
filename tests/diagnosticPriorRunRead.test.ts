import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import * as audits from "../src/diagnostic/audits.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import * as metrics from "../src/score/metricValidity.js";
import * as files from "../src/utils/fs.js";
import { initWorkspace } from "../src/workspace.js";
import { writeSealedReport } from "./helpers/sealedRun.js";

test("diagnostic trends retain a sealed prior run without an unbounded path read", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-diagnostic-prior-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "diagnostic-prior-fixture");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const agentId = "default";
    const runs = getAgentPaths(workspace, agentId).runsDir;
    const prior = { agentId, runId: "prior", ts: 1, layerScores: [] };
    const file = writeSealedReport(workspace, runs, prior.runId, prior);
    writeSealedReport(workspace, runs, "next", { ...prior, runId: "next" });
    const expected = readdirSync(runs).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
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
