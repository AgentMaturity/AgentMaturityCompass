/** HP-36 review (H7): the runner checks that the attempt session closed before ANY grader runs, legacy graders included. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { attemptOf, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

// The verified reader, minus every session/close row while DROP_CLOSE is set: an attempt whose close never landed.
vi.mock("../../src/budgets/nativeBudgetUsage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/budgets/nativeBudgetUsage.js")>();
  return { ...actual, readBudgetEvents: (...args: Parameters<typeof actual.readBudgetEvents>) =>
    actual.readBudgetEvents(...args).filter((row) => !(process.env.DROP_CLOSE === "1" && row.event_type === "session/close")) };
});

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-closure-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-closure-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-closure-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

describe("closure before grading", () => {
  it("a legacy grader never runs on an attempt whose session has no close row", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    vi.stubEnv("DROP_CLOSE", "1");
    const attempt = attemptOf((await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["control"] })).results, "control");
    expect(attempt.graders).toEqual([{ type: "contains", status: "error", reason: "session-not-sealed", detail: "the attempt session has no close row, so nothing was graded" }]);
    expect(attempt.criteria.every((c) => c.status === "error" && c.reason === "session-not-sealed")).toBe(true);
    expect(attempt.verdict).toBe("error");
    // HL-47 (a): nothing was graded, so no grader input was kept.
    expect(attempt.inputs).toBeNull();
  });
});
