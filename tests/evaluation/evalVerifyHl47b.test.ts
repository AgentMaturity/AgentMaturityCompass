/** HL-47 (b): `amc eval suite verify` re-derives every number of a results file from what its attempts store. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { recordEvaluation, verdictsDigest, type AttemptEvaluation } from "../../src/eval/evaluatorRecord.js";
import { deriveRun, recountRuns } from "../../src/eval/resultsDerivation.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { EVAL_SUITE_RUN_AUDIT, runEvalSuite, type EvalResults } from "../../src/eval/suiteRunner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB, writeRecordSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-verify-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-verify-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-verify-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const signedRows = (results: EvalResults): AttemptEvaluation[] => allEvents(ws)
  .filter((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_VERDICT"))
  .map((row) => (JSON.parse(row.meta_json) as { evaluation: AttemptEvaluation }).evaluation);
/** Records an edited results file under a fresh run id with its own signed rows, so only the derivation can catch the edit. */
function rerecord(results: EvalResults, runId: string, edit: (file: Json) => Json): string {
  const evaluator = recordEvaluation(ws, runId, results.suiteSha256, signedRows(results));
  const file = JSON.stringify(edit(JSON.parse(JSON.stringify({ ...results, runId, evaluator })) as Json), null, 2);
  appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file),
    attempts: results.summary.attempts, passes: results.summary.passes, errors: results.summary.errors });
  return file;
}
function cli(): { run: (...args: string[]) => Promise<string> } {
  const program = new Command(); program.command("eval"); registerEvalSuiteCommands(program);
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  return { run: async (...args) => { logs.length = 0; process.exitCode = undefined; await program.parseAsync(["eval", "suite", ...args], { from: "user" }); return logs.join("\n"); } };
}
const run = () => runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 2, provider: STUB });

describe("HL-47 (b): deriveRun", () => {
  it("a run's own results re-derive with no difference", async () => {
    const { results } = await run();
    expect(deriveRun(results)).toEqual([]);
  });

  it.each([
    ["a stored check", (f: Json) => { f.tasks[0].attempts[0].criteria[0].checks[0].status = "fail"; return f; }, "tasks.write.attempts.1.criteria.wrote"],
    ["a criterion", (f: Json) => { f.tasks[0].attempts[0].criteria[1].status = "fail"; return f; }, "tasks.write.attempts.1.criteria.shape"],
    ["a verdict", (f: Json) => { f.tasks[1].attempts[1].verdict = "fail"; return f; }, "tasks.reply.attempts.2.verdict"],
    ["a claim outcome", (f: Json) => { f.tasks[1].attempts[0].claim.outcome = "claimed-pass"; return f; }, "tasks.reply.attempts.1.claim.outcome"],
    ["a task score", (f: Json) => { f.tasks[0].score.passes = 1; return f; }, "tasks.write.score"],
    ["a summary number", (f: Json) => { f.summary.passes = 3; return f; }, "summary.passes"],
    ["a summary rate", (f: Json) => { f.summary.passRate = 0.5; return f; }, "summary.passRate"],
    ["a claim count", (f: Json) => { f.summary.claims.notClaimed += 1; return f; }, "summary.claims"],
    ["the cost", (f: Json) => { f.summary.cost.unknownRequests += 1; return f; }, "summary.cost"]
  ])("an edited %s is caught and named", async (_what, edit, field) => {
    const { results } = await run();
    expect(deriveRun(edit(JSON.parse(JSON.stringify(results)) as Json) as EvalResults)).toContain(field);
  });

  it("a file from before HL-47 (no turnStarted or failureCode) re-derives through the reason prefix", async () => {
    const { results } = await run();
    const old = JSON.parse(JSON.stringify(results)) as Json;
    for (const task of old.tasks) for (const attempt of task.attempts) {
      delete attempt.turnStarted; delete attempt.failureCode; delete attempt.answer; delete attempt.inputs;
    }
    // A new result cannot keep checks-passed after its recorded inputs disappear.
    expect(deriveRun(old as EvalResults)).toContain("tasks.write.attempts.1.completion");
    for (const task of old.tasks) for (const attempt of task.attempts) delete attempt.completion;
    expect(deriveRun(old as EvalResults)).toEqual([]);
  });
});

describe("HL-47 (b): amc eval suite verify", () => {
  it("passes a recorded run, names a derived difference in a re-recorded file, and refuses an edited file by its signature", async () => {
    const { results, json } = await run();
    const good = join(ws, "good.json"); writeFileSync(good, json);
    const { run: verify } = cli();
    expect(await verify("verify", good)).toContain("re-derives");
    expect(process.exitCode).toBeUndefined();
    const derived = join(ws, "derived.json"); writeFileSync(derived, rerecord(results, "e".repeat(16), (f) => { f.summary.passes = 3; return f; }));
    const shown = await verify("verify", derived);
    expect(process.exitCode).toBe(1);
    expect(shown).toContain("summary.passes");
    expect(shown).not.toContain("results-not-recorded");
    const edited = join(ws, "edited.json"); writeFileSync(edited, json.replace('"verdict": "pass"', '"verdict": "fail"'));
    expect(await verify("verify", edited)).toContain("results-not-recorded");
    expect(process.exitCode).toBe(1);
  });

  it("--all reads stored results, lists a run with no stored file as not stored (not a failure), and recounts every sealed run from its signed rows", async () => {
    const { run: verify } = cli();
    await verify("run", writeRecordSuite(suiteDir));
    await run();
    const shown = await verify("verify", "--all");
    expect(process.exitCode, shown).toBeUndefined();
    expect(shown).toMatch(/not stored/);
    expect(shown).toMatch(/\.amc\/eval\/runs\/[0-9a-f]{64}\/results\.json: re-derives/);
    // A sealed run row whose counts its signed verdict rows do not support.
    const { results } = await run();
    const runId = "f".repeat(16);
    recordEvaluation(ws, runId, results.suiteSha256, signedRows(results));
    appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: "0".repeat(64), attempts: 4, passes: 1, errors: 0 });
    const failed = await verify("verify", "--all");
    expect(process.exitCode).toBe(1);
    expect(failed).toContain(`run ${runId}: differs: passes`);
  });

  it("exits 2 when nothing was verifiable", async () => {
    const { run: verify } = cli();
    await verify("verify", "--all");
    expect(process.exitCode).toBe(2);
  });
});

describe("HL-47 (b): the ledger recount", () => {
  it("is ok for a recorded run, legacy without an evaluator session, and a mismatch for an unsealed evaluator or wrong counts", () => {
    const audits = (meta: Record<string, unknown>[]) => meta.map((row) => ({ sessionId: String(row.session), meta: row }));
    const evaluation = { verdict: "pass" };
    const rows = audits([
      { session: "eval-suite-a", auditType: "EVAL_SUITE_RUN", runId: "a", attempts: 1, passes: 1, errors: 0 },
      { session: "eval-evaluator-a", auditType: "EVAL_EVALUATION", verdictsSha256: verdictsDigest([evaluation]) },
      { session: "eval-evaluator-a", auditType: "EVAL_VERDICT", evaluation },
      { session: "eval-suite-b", auditType: "EVAL_SUITE_RUN", runId: "b", attempts: 1, passes: 0, errors: 0 },
      { session: "eval-suite-c", auditType: "EVAL_SUITE_RUN", runId: "a", attempts: 1, passes: 1, errors: 0 }
    ]);
    const sealed = new Set(["eval-suite-a", "eval-evaluator-a", "eval-suite-b", "eval-suite-c"]);
    expect(recountRuns(rows, sealed, verdictsDigest).map((r) => [r.runId, r.status])).toEqual([["a", "ok"], ["b", "legacy"]]);
    expect(recountRuns(rows, new Set(["eval-suite-a"]), verdictsDigest)[0]!.status).toBe("mismatch");
    const wrong = rows.map((row) => row.meta.session === "eval-suite-a" ? { ...row, meta: { ...row.meta, errors: 1 } } : row);
    expect(recountRuns(wrong, sealed, verdictsDigest)[0]).toMatchObject({ status: "mismatch", detail: "differs: errors" });
    const forged = rows.map((row) => row.meta.auditType === "EVAL_EVALUATION" ? { ...row, meta: { ...row.meta, verdictsSha256: "0" } } : row);
    expect(recountRuns(forged, sealed, verdictsDigest)[0]).toMatchObject({ status: "mismatch", detail: "differs: verdictsSha256" });
  });
});

describe("HL-47 (b): a results file from before the evaluator (no criteria key)", () => {
  it("re-derives its verdicts from the graders alone", async () => {
    const { results } = await run();
    const old = JSON.parse(JSON.stringify(results)) as Json;
    old.tasks = old.tasks.filter((task: Json) => task.taskId === "reply");
    for (const attempt of old.tasks[0].attempts) { delete attempt.criteria; delete attempt.claim; }
    const differences = deriveRun(old as EvalResults);
    expect(differences.filter((field) => field.startsWith("tasks."))).toEqual([]);
  });
});

// R2 item 8: links are skipped by --all at every level and refused as arguments.
describe("HL-47 (b): verify and symbolic links", () => {
  it("--all skips and names a linked run folder, results file, evolve folder and validation file", async () => {
    const { json } = await run();
    const elsewhere = join(suiteDir, "elsewhere"); mkdirSync(join(elsewhere, "k"), { recursive: true });
    writeFileSync(join(elsewhere, "k", "results.json"), json); writeFileSync(join(elsewhere, "r.json"), json);
    const runs = join(ws, ".amc", "eval", "runs"); mkdirSync(join(runs, "b".repeat(64)), { recursive: true });
    symlinkSync(join(elsewhere, "k"), join(runs, "a".repeat(64)));
    symlinkSync(join(elsewhere, "r.json"), join(runs, "b".repeat(64), "results.json"));
    mkdirSync(join(ws, ".amc", "evolve", "loop1"), { recursive: true }); symlinkSync(elsewhere, join(ws, ".amc", "evolve", "loop1", "runs"));
    mkdirSync(join(ws, ".amc", "validation", "suite-results"), { recursive: true }); symlinkSync(join(elsewhere, "r.json"), join(ws, ".amc", "validation", "suite-results", "v.json"));
    const { run: verify } = cli();
    const shown = await verify("verify", "--all");
    for (const name of [`.amc/eval/runs/${"a".repeat(64)}`, `.amc/eval/runs/${"b".repeat(64)}/results.json`, ".amc/evolve/loop1/runs", ".amc/validation/suite-results/v.json"]) {
      expect(shown).toContain(`${name}: skipped, a symbolic link`);
    }
    expect(shown).not.toMatch(/elsewhere|re-derives/);
  });

  it("an explicit argument that is a symbolic link is refused with exit 2", async () => {
    const { json } = await run();
    writeFileSync(join(suiteDir, "real.json"), json); symlinkSync(join(suiteDir, "real.json"), join(ws, "linked.json"));
    const { run: verify } = cli();
    const shown = await verify("verify", join(ws, "linked.json"));
    expect(process.exitCode).toBe(2);
    expect(shown).toContain("linked.json is a symbolic link; verify reads results files only directly");
    expect(shown).not.toContain("ELOOP");
  });
});
