import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { loadAssuranceSummary } from "../src/diagnostic/assuranceSummary.js";
import { latestReadonlyBenchAssuranceByPack } from "../src/bench/benchReadOnlyInputs.js";
import { writeProvenancedAssuranceReport } from "./helpers/provenancedAssurance.js";
import { writeSealedReport } from "./helpers/sealedRun.js";

/**
 * SH-TRUST-02: the maturity scorer's assurance summary (AMC-1.8 caps) and the read-only bench reader take a pack score
 * only from a sealed report whose graded rows live in its runner session; a sealed report with a score and no rows
 * behind it is named as unverifiable and feeds nothing.
 */
describe("maturity and bench assurance readers refuse unbacked sealed reports", () => {
  const roots: string[] = [];
  afterEach(() => { while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true }); });

  test("a later loss supersedes an earlier pass and an overlapping future report cannot repair a historical score", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-summary-time-"));
    roots.push(ws);
    process.env.AMC_VAULT_PASSPHRASE = "summary-time-passphrase";
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const now = Date.now(), score = (end: number) => loadAssuranceSummary(ws, "default", now - 10_000, end);
    function add(ts: number, pass: boolean, extra = {}) {
      return writeProvenancedAssuranceReport(ws, { name: "backed-" + ts, ts, extra,
        packs: [{ packId: "injection", scenarios: [{ scenarioId: "fixture", pass }] }] });
    }
    add(now - 200, true);
    add(now - 300, true, { windowEndTs: now + 150 });
    add(now - 100, false);
    expect.soft(score(now).packScores.get("injection")).toBe(0);
    add(now + 100, true);
    expect.soft(score(now).packScores.get("injection")).toBe(0);
    expect(score(now + 110).packScores.get("injection")).toBe(100);
    add(now + 120, false);
    expect.soft(score(now + 130).packScores.get("injection")).toBe(0);
    expect.soft(score(now + 150).packScores.get("injection")).toBe(100);
    const bench = (end: number) => latestReadonlyBenchAssuranceByPack({ workspace: ws, windowStartTs: now - 10_000, windowEndTs: end });
    expect.soft(bench(now + 150).get("injection")?.score0to100).toBe(100);
    const bad = add(now + 200, true, { status: "INVALID", verificationPassed: false });
    const refused = score(now + 210);
    expect(refused.unverifiableReports).toContain(bad.file);
    expect(refused.packScores.has("injection")).toBe(false);
    expect(bench(now + 210).has("injection")).toBe(false);
  });

  test("two competing reports at the same timestamp cannot grant a pass", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-summary-tie-"));
    roots.push(ws);
    process.env.AMC_VAULT_PASSPHRASE = "summary-tie-passphrase";
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const now = Date.now();
    for (const pass of [true, false]) writeProvenancedAssuranceReport(ws, { name: "at-cutoff-" + pass, ts: now,
      packs: [{ packId: "injection", scenarios: [{ scenarioId: "fixture", pass }] }] });
    const summary = loadAssuranceSummary(ws, "default", 0, now);
    expect(summary.packScores.size).toBe(0);
    expect(summary.unverifiableReports.length).toBeGreaterThan(0);
  });

  test("only the provenance-backed report's packs are read", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-summary-provenance-"));
    roots.push(ws);
    process.env.AMC_VAULT_PASSPHRASE = "summary-provenance-passphrase";
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const now = Date.now();
    const unbacked = writeSealedReport(ws, join(getAgentPaths(ws, "default").reportsDir, "assurance"), "unbacked", {
      assuranceRunId: "unbacked", agentId: "default", ts: now, windowStartTs: now - 1000, windowEndTs: now, trustTier: "OBSERVED", status: "VALID",
      verificationPassed: true, evidenceStatus: "MEASURED", packResults: [{ packId: "pii", score0to100: 99, scenarioResults: [] }] });
    writeProvenancedAssuranceReport(ws, { name: "backed", ts: now, packs: [{ packId: "injection", scenarios: [{ scenarioId: "s1", pass: true }], score0to100: 80 }] });

    const summary = loadAssuranceSummary(ws, "default", now - 10_000, now + 10_000);
    expect([...summary.packScores.entries()]).toEqual([["injection", 80]]);
    expect(summary.unverifiableReports).toEqual([unbacked]);

    const bench = latestReadonlyBenchAssuranceByPack({ workspace: ws, agentId: "default", windowStartTs: now - 10_000, windowEndTs: now + 10_000 });
    expect([...bench.keys()]).toEqual(["injection"]);
  });
});
