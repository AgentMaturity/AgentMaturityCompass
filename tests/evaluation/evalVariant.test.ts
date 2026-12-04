/** HL-14a, HL-18, HL-31, HL-32: the `--variant` carrier and its switches. With no variant, every input is the base's. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvedTrialRoute } from "../../src/experiments/nativeTrialRunner.js";
import { attemptHarness } from "../../src/eval/evaluatorRecord.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite, runKeyInputs } from "../../src/eval/suiteRunner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-variant-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-variant-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-variant-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

function writeSuite(): string {
  writeFileSync(join(suiteDir, "suite.yaml"), `version: 1
suiteId: variant-suite
defaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }
tasks:
  - id: reply
    prompt: "The answer is forty-one."
    graders: [{ type: contains, expected: "forty" }]
`);
  return join(suiteDir, "suite.yaml");
}

const rowMeta = (row: { meta_json: string }) => JSON.parse(row.meta_json) as Record<string, unknown>;

describe("no --variant: the inputs are the base's", () => {
  it("the run key has exactly the base's fields, and no variant field", () => {
    const loaded = loadEvalSuite(writeSuite());
    const inputs = runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB }, loaded.suite.tasks);
    expect(Object.keys(inputs).sort()).toEqual(["agentId", "attemptsPerTask", "calibrations", "evaluatorDigest", "fixtures", "graderFixtures", "graderMode",
      "judge", "personaSha256", "provider", "suiteSha256", "taskSelection", "tasks"]);
  });

  it("the session digests, variant digest and results fields are computed as at the base", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite()), attempts: 1, provider: STUB });
    expect(Object.keys(results).sort()).toEqual(["agentId", "amcVersion", "attemptsPerTask", "endedAt", "evaluator", "fixtures", "graderFixtures", "graderMode", "grading",
      "provider", "runId", "schema", "startedAt", "suiteId", "suitePath", "suiteSha256", "summary", "taskSelection", "tasks"]);
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(Object.keys(attempt)).not.toContain("variant");
    const rows = allEvents(ws).filter((row) => row.session_id === attempt.sessionId);
    const open = rowMeta(rows.find((row) => row.event_type === "session/open")!);
    const stamp = rowMeta(rows[0]!).caseExecution as { configDigest: string };
    // The base's formulas (src/experiments/nativeTrialRunner.ts, src/eval/suiteRunner.ts at 8a29699fb), written out by hand.
    expect(open.compositionDigest).toBe(sha256Hex(canonicalize({ surface: "experiment-trial", configDigest: stamp.configDigest, providerId: "stub",
      model: resolvedTrialRoute(STUB).model, tools: "none", maxSteps: 4 })));
    expect(open.policyDigest).toBe(sha256Hex(canonicalize({ surface: "experiment-trial", tools: "none" })));
    const template = "You are an AMC-governed agent running eval task reply. Work only inside {{taskDir}}.";
    const inputs = sha256Hex(canonicalize({ template, providerId: "stub", model: null, maxSteps: 4, tools: "none", allowedActionClasses: ["READ_ONLY"] }));
    expect(attempt.variantDigest).not.toBeNull();
    expect(attemptHarness(rows, inputs).variantDigest).toBe(attempt.variantDigest);
  });
});
