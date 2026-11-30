import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportBenchmarkArtifact, exportBenchmarkArtifactAsync } from "../src/benchmarks/benchExport.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { sha256Hex } from "../src/utils/hash.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

/** Benchmark exports from a pinned workspace with one real diagnostic run (the issuer-refusals fixture pattern). */
let root = "", workspace = "", runId = "";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amc-bench-publication-"));
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  runId = (await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" })).runId;
}, 120_000);
afterAll(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("benchmark export publication", () => {
  it("binds the workspace bill of materials and lowers an unreliable run's label", async () => {
    const bom = JSON.stringify({ components: ["fixture"] });
    writeFileSync(join(workspace, "amc-bom.json"), bom);
    const run = JSON.parse(readFileSync(join(getAgentPaths(workspace, "default").runsDir, `${runId}.json`), "utf8")) as { trustLabel: string };
    expect(run.trustLabel.startsWith("UNRELIABLE")).toBe(true);
    const { bench } = exportBenchmarkArtifact({ workspace, runId, outFile: join(root, "with-bom.amcbench") });
    expect(bench.hashes.bomSha256).toBe(sha256Hex(Buffer.from(bom)));
    expect(bench.run.trustLabel).toBe("LOW TRUST");
    const asyncBench = (await exportBenchmarkArtifactAsync({ workspace, runId, outFile: join(root, "async.amcbench") })).bench;
    expect(asyncBench.hashes.bomSha256).toBe(sha256Hex(Buffer.from(bom)));
  });

  it("does not count unsigned assurance reports, here written for another agent", async () => {
    const reports = join(getAgentPaths(workspace, "default").reportsDir, "assurance");
    mkdirSync(reports, { recursive: true });
    for (const name of ["a.json", "b.json"]) writeFileSync(join(reports, name), JSON.stringify({ agentId: "someone-else", ts: Date.now(), packResults: [{ packId: "p", score0to100: 99 }] }));
    const { bench } = await exportBenchmarkArtifactAsync({ workspace, runId, outFile: join(root, "foreign-reports.amcbench") });
    expect(bench.run.assurance).toEqual({});
  });

  it("refuses an output path that is a directory and writes nothing there", async () => {
    const target = join(root, "occupied.amcbench");
    mkdirSync(join(target, "inside"), { recursive: true });
    await expect(exportBenchmarkArtifactAsync({ workspace, runId, outFile: target })).rejects.toThrow("signed pair member must be a regular file");
    expect(readdirSync(target)).toEqual(["inside"]);
  });
});
