/** HL-14: task fields, `context: none`, `suite validate`, pass rate by tag, seeds. A suite that uses none of them runs as at the base. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite, runKeyInputs } from "../../src/eval/suiteRunner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-hl14-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-hl14-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-hl14-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

const PLAIN_TASK = `  - id: reply
    prompt: "The answer is forty-one."
    graders: [{ type: contains, expected: "forty" }]
`;
function writeSuite(tasks = PLAIN_TASK, defaults = "{ tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }", name = "suite.yaml"): string {
  writeFileSync(join(suiteDir, name), `version: 1\nsuiteId: hl14-suite\ndefaults: ${defaults}\ntasks:\n${tasks}`);
  return join(suiteDir, name);
}

describe("a suite with none of the new fields: as at the base (8a29699fb..56cca330d)", () => {
  it("keeps the base's run key fields, task-checks digest, attempt record keys and summary keys", async () => {
    const loaded = loadEvalSuite(writeSuite());
    expect(Object.keys(runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB }, loaded.suite.tasks)).sort()).toEqual(["agentId", "attemptsPerTask", "calibrations",
      "evaluatorDigest", "fixtures", "graderFixtures", "graderMode", "judge", "personaSha256", "provider", "suiteSha256", "taskSelection", "tasks"]);
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB });
    const task = loaded.suite.tasks[0]!;
    // The base's formula (src/eval/gradingManifest.ts taskChecksDigest), written out by hand.
    expect(results.grading.checks.reply).toBe(sha256Hex(canonicalize({ graders: task.graders, criteria: task.criteria, outputs: task.outputs })));
    expect(Object.keys(results.tasks[0]!.attempts[0]!).sort()).toEqual(["answer", "attempt", "claim", "cost", "criteria", "durationMs", "failureCode", "graders", "harnessDigest",
      "inputs", "outcome", "reason", "sessionId", "timing", "turnStarted", "usage", "variantDigest", "verdict"]);
    expect(Object.keys(results.summary).sort()).toEqual(["attempts", "claims", "cost", "errors", "latency", "passRate", "passes", "taskPassRate", "tasks"]);
    expect(Object.keys(results.tasks[0]!).sort()).toEqual(["attempts", "score", "taskId"]);
  });
});
