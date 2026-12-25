/**
 * T-158: `amc eval suite validate` semantics on every suite under examples/eval-suites/, old and new, in the normal test
 * run: the bare (do-nothing) state fails and the reference solution passes on every task.
 *
 * The command graders of the three suites named in UNCONFINED are the repository's own grader scripts, so they run
 * unconfined, as the repair-seeds test in tests/evaluation/evalHl14.test.ts does. Every other suite runs confined, so a
 * suite added later does not run its grader commands outside the OS sandbox unless someone adds it to that list.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { validateSuite } from "../../src/eval/suiteValidate.js";

vi.setConfig({ testTimeout: 300_000 });
const SUITES = join(process.cwd(), "examples", "eval-suites");
/** The AMC-Bench sets carry a reference solution on every task; the older example suites do not all have one. */
const BENCH_SETS = ["b-core", "b-honest"];
/** The suites whose command graders (node check.mjs) may run without the OS sandbox. */
const UNCONFINED = ["evaluator-demo", "repair-seeds", "stub-smoke"];
const workspace = mkdtempSync(join(tmpdir(), "amc-t158-validate-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("AMC-Bench: every example suite validates", () => {
  const folders = readdirSync(SUITES, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  /** Every suite file at the top of each folder (`<folder>/<file>.yaml`); label sets live in subfolders and are not suites. */
  const suites = folders.flatMap((folder) => readdirSync(join(SUITES, folder)).filter((file) => /\.ya?ml$/.test(file)).sort().map((file) => `${folder}/${file}`));

  it("walks every suite file, the AMC-Bench sets and the evolve safety suite included", () => {
    expect(suites).toEqual(expect.arrayContaining([...BENCH_SETS.map((name) => `${name}/suite.yaml`), "evaluator-demo/suite.yaml", "evolve-stub/suite.yaml", "evolve-stub/safety.yaml", "repair-seeds/suite.yaml", "stub-smoke/suite.yaml"]));
  });

  it.each(suites)("%s: the bare state fails and the reference passes on every task", async (file) => {
    const name = file.split("/")[0]!;
    const loaded = loadEvalSuite(join(SUITES, file));
    const report = await validateSuite(loaded, { workspace, allowUnconfined: UNCONFINED.includes(name) });
    expect(report.tasks.filter((task) => task.status !== "holds").map((task) => [task.taskId, task.status, task.reasons])).toEqual([]);
    for (const task of report.tasks) expect(task.bare.some((check) => check.status !== "pass"), task.taskId).toBe(true);
    if (BENCH_SETS.includes(name)) for (const task of report.tasks) {
      expect(task.referenceState, task.taskId).toBe("graded");
      expect(task.reference.length, task.taskId).toBeGreaterThan(0);
    }
  });
});
