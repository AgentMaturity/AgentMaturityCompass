/** HP-36 review: the baseline gate's grading check, the not-confined reason, terminal escaping and the persona in the variant digest. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeCriteria, describeEvaluation } from "../../src/cli-eval-suite-evaluator-commands.js";
import { combineChecks } from "../../src/eval/evaluator.js";
import { checkResult } from "../../src/eval/evaluatorChecks.js";
import { attemptHarness } from "../../src/eval/evaluatorRecord.js";
import { baselineFromResults, compareResults, gateSchema } from "../../src/eval/suiteCompare.js";
import { gradeCommand } from "../../src/eval/suiteGraders.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { SandboxRunner } from "../../src/sandbox/sandboxRunner.js";
import type { SandboxBackend } from "../../src/sandbox/sandboxTypes.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });

const resultsJson = (grading: Record<string, unknown> | undefined): string => JSON.stringify({ schema: "amc.eval-results/v1", runId: "r", suiteId: "s", suiteSha256: "s1", fixtures: {},
  ...(grading === undefined ? {} : { grading }), tasks: [{ taskId: "t", score: { attempts: 4, passes: 4, errors: 0, passRate: 1 } }],
  summary: { attempts: 4, passes: 4, errors: 0, passRate: 1, cost: { attributedUsd: null, complete: false } } }, null, 2);

describe("the baseline gate", () => {
  it("is inconclusive, naming the fields, when the grading conditions differ; old files are marked unknown", () => {
    const grading = { schema: "amc.eval-grading/v3", evaluatorDigest: "e", graderMode: "confined-or-refused", fixtures: {}, graderFixtures: { t: { "check.mjs": "a:644" } }, checks: {}, judges: [], applied: {}, taskSelection: null };
    const baselineSource = resultsJson(grading);
    const baseline = JSON.stringify(baselineFromResults(baselineSource));
    const changed = resultsJson({ ...grading, graderFixtures: { t: { "check.mjs": "b:644" } } });
    const recorded = { runs: new Set([sha256Hex(baselineSource), sha256Hex(changed)]), baselines: new Set([sha256Hex(baseline)]) };
    const verdict = compareResults({ baselineJson: baseline, resultsJson: changed, gate: gateSchema.parse({}), recorded });
    expect(verdict).toMatchObject({ status: "inconclusive", gradingEquivalence: "different" });
    expect(verdict.reasons.join("\n")).toContain("grading conditions differ between the baseline run and this run (graderFixtures)");
    const same = compareResults({ baselineJson: baseline, resultsJson: baselineSource, gate: gateSchema.parse({}), recorded });
    expect(same.gradingEquivalence).toBe("same");
    const oldSource = resultsJson(undefined), oldBaseline = JSON.stringify(baselineFromResults(oldSource));
    const old = compareResults({ baselineJson: oldBaseline, resultsJson: oldSource, gate: gateSchema.parse({}), recorded: { runs: new Set([sha256Hex(oldSource)]), baselines: new Set([sha256Hex(oldBaseline)]) } });
    expect([old.gradingEquivalence, old.status], "two old files: unknown and inconclusive, never a pass").toEqual(["unknown", "inconclusive"]);
    const mixed = compareResults({ baselineJson: oldBaseline, resultsJson: baselineSource, gate: gateSchema.parse({}), recorded: { runs: new Set([sha256Hex(oldSource), sha256Hex(baselineSource)]), baselines: new Set([sha256Hex(oldBaseline)]) } });
    expect(mixed.reasons.join("\n")).toContain("grading conditions are unknown");
  });
});

describe("command graders and terminal output", () => {
  it("a command no sandbox can confine is an error with reason grader-not-confined, and nothing runs", async () => {
    const refusing: SandboxBackend = { kind: "seatbelt", available: () => ({ ok: true }), run: async (_command, _cwd, policy) => ({ confined: false, backend: "seatbelt", exitCode: null, timedOut: false, stdout: "", stderr: "",
      writableRoots: policy.writableRoots, failure: { kind: "unavailable", reason: "the backend cannot enforce readDeny; nothing was run" } }) };
    const dir = mkdtempSync(join(tmpdir(), "amc-evaluator-confine-"));
    try {
      const graded = await gradeCommand({ type: "tests", command: ["node", "check.mjs"], timeoutMs: 60_000 }, { fixture: [], attemptDir: dir, outputs: [], allowUnconfined: false, workspace: dir, runner: new SandboxRunner({ backends: [refusing] }) });
      expect(graded).toMatchObject({ status: "error", reason: "grader-not-confined", confined: false, exitCode: null });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("escapes control characters from details and references before printing", () => {
    const criterion = combineChecks("c", undefined, [checkResult("contains", "fail", "mismatch", "agent said \u001b[2J\u001b]0;owned\u0007")]);
    const lines = describeCriteria([{ attempt: 1, criteria: [criterion] }]).join("\n");
    expect(lines).not.toContain("\u001b");
    expect(lines).toContain("\\u001b");
  });

  it("prints a judge's evidence as one escaped line, and counts judge evidence errors only when there are some (HL-44)", () => {
    const judged = { ...checkResult("llm_judge", "pass", "ok", "judge said pass"), evidence: { quote: "forty-two\n\u001b[2J", offset: 7 } };
    const lines = describeCriteria([{ attempt: 1, criteria: [combineChecks("style", undefined, [judged])] }]);
    expect(lines).toContain("    #1 style judge evidence at 7: \"forty-two\\n\\u001b[2J\"");
    const results = (checks: unknown[]) => ({ tasks: [{ attempts: [{ attempt: 1, timing: { modelMs: 1, toolMs: 1, approvalWaitMs: 1 }, criteria: [{ checks }] }] }],
      evaluator: { sessionId: "e", version: "v", digest: "d".repeat(64), harnessDigests: [] }, provider: { providerId: "openai" }, grading: { judges: [] } }) as never;
    const loaded = { path: "suite.yaml", suite: { tasks: [] }, fixtures: new Map(), graderFixtures: new Map() } as never;
    const errors = [checkResult("llm_judge", "error", "judge-evidence-not-found", "x"), checkResult("llm_judge", "error", "judge-evidence-none-on-pass", "x"), checkResult("llm_judge", "error", "judge-unavailable", "x")];
    expect(describeEvaluation(results(errors), loaded).filter((line) => line.includes("judge check(s) are errors"))).toEqual(
      [expect.stringContaining("2 judge check(s) are errors: the judge said NONE for a pass, or quoted text that is not in the answer it was shown.")]);
    expect(describeEvaluation(results([judged]), loaded).join("\n")).not.toContain("are errors");
  });
});

describe("variant identity", () => {
  let ws: string, suiteDir: string, amcHome: string;
  const cwd = process.cwd();
  beforeEach(() => { amcHome = mkdtempSync(join(tmpdir(), "amc-variant-home-")); vi.stubEnv("AMC_HOME", amcHome); ws = stubWorkspace("amc-variant-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-variant-suite-")); process.chdir(ws); });
  afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

  it("two attempts of one persona share a variant digest; another persona gives another one; the full digest stays per attempt", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 2, provider: STUB, taskIds: ["control"] });
    const [a, b] = results.tasks[0]!.attempts;
    expect(a!.variantDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(a!.variantDigest).toBe(b!.variantDigest);
    expect(a!.harnessDigest).not.toBe(b!.harnessDigest);
    const rows = allEvents(ws).filter((row) => row.session_id === a!.sessionId);
    expect(attemptHarness(rows, sha256Hex("You are a terse persona working in {{taskDir}}.")).variantDigest).not.toBe(a!.variantDigest);
  });
});
