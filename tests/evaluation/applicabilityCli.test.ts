import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { setQuestionApplicability } from "../../src/diagnostic/questionApplicability.js";
import { AMC_PUBLIC_METHODOLOGY_VERSION } from "../../src/methodology/publicMethodology.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

test("a partial assessment cannot pass even the lowest grade or issue a survey score through the built CLI", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-incomplete-cli-"));
  const home = mkdtempSync(join(tmpdir(), "amc-incomplete-home-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-grade-test-only");
  vi.stubEnv("HOME", home);
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const layer = getQuestionSet().questions.filter(q => q.layerName === "Strategic Agent Operations");
    for (const question of layer) setQuestionApplicability({ workspace, agentId: "default", question, reason: "Out of scope" });
    const execute = (args: string[], expected: number) => {
      const res = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args, "--json"], { cwd: workspace,
        encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 64 * 1024 * 1024, timeout: 90_000 });
      expect(res.status, res.stderr).toBe(expected);
      const parsed = JSON.parse(res.stdout.slice(res.stdout.indexOf("{")));
      expect(parsed).toMatchObject({ incomplete: true, incompleteReason: expect.stringMatching(/19.*layer/i),
        excludedCount: 0, methodologyVersion: AMC_PUBLIC_METHODOLOGY_VERSION });
      return parsed;
    };
    expect(execute(["ci", "check", "--min-score", "0", "--min-level", "L0"], 1)).toMatchObject({ passed: false, score: null, level: null });
    expect(execute(["run", "--fail-below", "F", "--fix"], 1)).toMatchObject({ overallGrade: null, overallScore: null });
    expect(execute(["run", "--score-only", "--fail-below", "F"], 1).score).toBeNull();
    expect(execute(["quickscore", "--rapid", "--answers", '{"AMC-1.1":5}'], 0).preliminaryLevel).toBeUndefined();
    expect(execute(["quickscore", "--auto"], 0).statusDimensions.result).toBe("not_evaluated");
    expect(execute([], 0)).toMatchObject({ level: null, score: null, overallLevel: null, claimEligible: false });
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect(execute(["quickscore", "--auto"], 0).statusDimensions.result).toBe("not_evaluated");
  } finally { vi.unstubAllEnvs(); }
}, 240_000);
