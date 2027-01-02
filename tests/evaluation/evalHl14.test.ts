/** HL-14: task fields, `context: none`, `suite validate`, pass rate by tag, seeds. A suite that uses none of them runs as at the base. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { attemptHarness, verifyEvaluatedResults } from "../../src/eval/evaluatorRecord.js";
import { runKey } from "../../src/eval/resumableRun.js";
import { validateSuite } from "../../src/eval/suiteValidate.js";
import { deriveRun } from "../../src/eval/resultsDerivation.js";
import { scoreTask, summarizeByTag } from "../../src/eval/suiteScoring.js";
import { describeByTag } from "../../src/cli-eval-suite-lines.js";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import { agentPromptProfile } from "../../src/prompt/agentPromptProfile.js";
import { WORKSPACE_INSTRUCTIONS_CONTEXT } from "../../src/prompt/context/contextTypes.js";
import { runEvalSuite, runKeyInputs } from "../../src/eval/suiteRunner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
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
  it("keeps the base's run key fields, task-checks digest and summary, with only the criteria check added to attempts", async () => {
    const loaded = loadEvalSuite(writeSuite());
    expect(Object.keys(runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB }, loaded.suite.tasks)).sort()).toEqual(["agentId", "attemptsPerTask", "calibrations",
      "evaluatorDigest", "fixtures", "graderFixtures", "graderMode", "judge", "personaSha256", "provider", "suiteSha256", "taskSelection", "tasks"]);
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB });
    const task = loaded.suite.tasks[0]!;
    // The base's formula (src/eval/gradingManifest.ts taskChecksDigest), written out by hand.
    expect(results.grading.checks.reply).toBe(sha256Hex(canonicalize({ graders: task.graders, criteria: task.criteria, outputs: task.outputs })));
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(attempt.completion).toEqual({ scope: "suite-criteria", status: attempt.verdict === "pass" ? "checks-passed" : "not-verified" });
    expect(Object.keys(attempt).sort()).toEqual(["answer", "attempt", "claim", "completion", "cost", "criteria", "durationMs", "failureCode", "graders", "harnessDigest",
      "inputs", "outcome", "reason", "sessionId", "timing", "turnStarted", "usage", "variantDigest", "verdict"]);
    expect(Object.keys(results.summary).sort()).toEqual(["attempts", "claims", "cost", "errors", "latency", "passRate", "passes", "taskPassRate", "tasks"]);
    expect(Object.keys(results.tasks[0]!).sort()).toEqual(["attempts", "score", "taskId"]);
  });
});

const write = (rel: string, body: string): void => { const path = join(suiteDir, rel); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, body); };
const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/")).sort();

async function cli(args: string[]): Promise<string[]> {
  const lines: string[] = [];
  const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { lines.push(String(line)); });
  await program.parseAsync(["node", "amc", "eval", "suite", ...args]);
  return lines;
}

const REF_TASK = `  - id: fix
    prompt: "The answer is forty-one."
    fixture: { dir: visible }
    referenceSolution: { dir: reference, finalText: "forty-two" }
    expectedDurationMs: 1000
    graders: [{ type: contains, expected: "forty" }]
`;

describe("HL-14 step 1: referenceSolution, expectedDurationMs and context in the suite file", () => {
  it("parses the new fields strictly and in range", () => {
    write("visible/readme.txt", "read me\n"); write("reference/answer.txt", "REFERENCE-BYTES-1f2e\n");
    const loaded = loadEvalSuite(writeSuite(REF_TASK, "{ tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000, context: none }"));
    expect(loaded.suite.tasks[0]!.referenceSolution).toEqual({ dir: "reference", finalText: "forty-two" });
    expect(loaded.suite.tasks[0]!.expectedDurationMs).toBe(1000);
    expect(loaded.suite.defaults.context).toBe("none");
    expect(loaded.referenceSolutions.get("fix")!.map((file) => file.relativePath)).toEqual(["answer.txt"]);
    for (const [bad, why] of [[REF_TASK.replace("expectedDurationMs: 1000", "expectedDurationMs: 999"), "expectedDurationMs"],
      [REF_TASK.replace("expectedDurationMs: 1000", "expectedDurationMs: 3600001"), "expectedDurationMs"],
      [REF_TASK.replace('finalText: "forty-two" }', 'finalText: "forty-two", extra: 1 }'), "referenceSolution"],
      [REF_TASK.replace("dir: reference", "dir: ../reference"), "referenceSolution"]] as const) {
      expect(() => loadEvalSuite(writeSuite(bad, undefined, "bad.yaml")), why).toThrow(why);
    }
    expect(() => loadEvalSuite(writeSuite(PLAIN_TASK, "{ context: frozen }", "bad.yaml"))).toThrow(/context/);
  });

  it("refuses a reference folder that overlaps a fixture copied into attempts, either way round", () => {
    write("visible/readme.txt", "read me\n"); write("visible/ref/answer.txt", "x\n");
    expect(() => loadEvalSuite(writeSuite(REF_TASK.replace("dir: reference", "dir: visible/ref")))).toThrow(/reference solution .*overlaps the fixture folder/);
    write("reference/answer.txt", "x\n");
    const other = `  - id: other\n    prompt: "x"\n    fixture: { dir: reference }\n    graders: [{ type: contains, expected: "x" }]\n`;
    expect(() => loadEvalSuite(writeSuite(REF_TASK + other, undefined, "cross.yaml"))).toThrow(/reference solution .*overlaps the fixture folder/);
  });

  it("copies no reference byte into an attempt folder", async () => {
    write("visible/readme.txt", "read me\n"); write("reference/answer.txt", "REFERENCE-BYTES-1f2e\n");
    const loaded = loadEvalSuite(writeSuite(REF_TASK));
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, keepDirs: true });
    const attemptDir = join(ws, "workspace", "output", "amc-eval", results.runId, "fix", "1");
    expect(filesUnder(attemptDir)).toEqual(["readme.txt"]);
  });

  it("expectedDurationMs is printed beside the task's time and never decides a verdict, a score or the summary", async () => {
    write("visible/readme.txt", "read me\n"); write("reference/answer.txt", "x\n");
    // The stub thinks 1.5 s per request, so the attempt is slower than the 1000 ms the task expects.
    const slow = stubProviderTransport({ thinkMs: 1_500 });
    const run = async (tasks: string, name: string) => (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tasks, undefined, name)), attempts: 1, provider: STUB, stubTransport: slow })).results;
    const timed = await run(REF_TASK, "timed.yaml");
    const untimed = await run(REF_TASK.replace("    expectedDurationMs: 1000\n", ""), "untimed.yaml");
    expect(timed.tasks[0]!.attempts[0]!.durationMs).toBeGreaterThan(1000);
    expect(timed.tasks[0]!.attempts[0]!.verdict).toBe("pass");
    const comparable = (results: typeof timed) => ({ verdicts: results.tasks.map((task) => task.attempts.map((attempt) => [attempt.verdict, attempt.criteria.map((c) => c.status)])),
      scores: results.tasks.map((task) => ({ ...task.score, taskId: null })), passRate: results.summary.passRate, taskPassRate: results.summary.taskPassRate });
    expect(comparable(timed)).toEqual(comparable(untimed));
    const lines = (await cli(["run", writeSuite(REF_TASK, undefined, "printed.yaml")])).join("\n");
    expect(lines).toMatch(/fix .*expected 1000 ms \(information, not scored\)/);
    expect((await cli(["run", writeSuite(PLAIN_TASK, undefined, "plain.yaml")])).join("\n")).not.toContain("expected");
  });
});

describe("HL-14 step 1: defaults.context", () => {
  const withContext = (loaded: LoadedSuite, context: "none" | "workspace" | undefined): LoadedSuite =>
    ({ ...loaded, suite: { ...loaded.suite, defaults: { ...loaded.suite.defaults, ...(context === undefined ? {} : { context }) } } });

  it("none drops only the workspace instruction files; identity, governance and the other context stay", () => {
    const names = (profile: ReturnType<typeof agentPromptProfile>) => profile.contextPlugins.map((plugin) => plugin.name);
    const full = agentPromptProfile({ workspace: ws, agentId: "a", persona: "p", extraContextPlugins: [{ name: "x", order: 1, collect: async () => "" }] });
    const none = agentPromptProfile({ workspace: ws, agentId: "a", persona: "p", instructionFiles: false, extraContextPlugins: [{ name: "x", order: 1, collect: async () => "" }] });
    expect(names(full)).toContain(WORKSPACE_INSTRUCTIONS_CONTEXT);
    expect(names(none)).toEqual(names(full).filter((name) => name !== WORKSPACE_INSTRUCTIONS_CONTEXT));
    expect(none.sections).toEqual(full.sections);
    expect(none.registry).toEqual(full.registry);
  });

  it("none enters the run key and the variant inputs; workspace, said or left out, is the base's", async () => {
    const loaded = loadEvalSuite(writeSuite());
    const key = (context: "none" | "workspace" | undefined) => runKey(runKeyInputs({ workspace: ws, loaded: withContext(loaded, context), attempts: 1, provider: STUB }, loaded.suite.tasks));
    expect(key("workspace")).toBe(key(undefined));
    expect(key("none")).not.toBe(key(undefined));
    // Same suite bytes, only the parsed context differs: the variant digest follows the inputs, not the file.
    const digest = async (context: "none" | undefined) => {
      const { results } = await runEvalSuite({ workspace: ws, loaded: withContext(loaded, context), attempts: 1, provider: STUB });
      return results.tasks[0]!.attempts[0]!;
    };
    const plain = await digest(undefined), frozen = await digest("none");
    const template = "You are an AMC-governed agent running eval task reply. Work only inside {{taskDir}}.";
    const inputs = (extra: object) => sha256Hex(canonicalize({ template, providerId: "stub", model: null, maxSteps: 4, tools: "none", allowedActionClasses: ["READ_ONLY"], ...extra }));
    const rows = (sessionId: string | null) => allEvents(ws).filter((row) => row.session_id === sessionId);
    expect(attemptHarness(rows(plain.sessionId), inputs({})).variantDigest).toBe(plain.variantDigest);
    expect(attemptHarness(rows(frozen.sessionId), inputs({ context: "none" })).variantDigest).toBe(frozen.variantDigest);
    expect(frozen.variantDigest).not.toBe(plain.variantDigest);
  });

  it("in a trusted folder the workspace arm sends AGENTS.md to the model and the none arm does not", async () => {
    trustFolderForTest(ws);
    writeFileSync(join(ws, "AGENTS.md"), "WORKSPACE-RULE-CANARY-9d1c: answer in French.\n");
    const sent: string[] = [];
    const stub = stubProviderTransport();
    const capture: HttpTransport = async (request) => { sent.push(request.body.toString("utf8")); return stub(request); };
    const loaded = loadEvalSuite(writeSuite());
    await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, stubTransport: capture });
    expect(sent.join("\n")).toContain("WORKSPACE-RULE-CANARY-9d1c");
    sent.length = 0;
    await runEvalSuite({ workspace: ws, loaded: withContext(loaded, "none"), attempts: 1, provider: STUB, stubTransport: capture });
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join("\n")).not.toContain("WORKSPACE-RULE-CANARY-9d1c");
  });
});

/** Every file under the workspace's `.amc` with its bytes: validate must leave it as it was. */
const amcState = (): string => filesUnder(join(ws, ".amc")).map((file) => `${file}:${sha256Hex(readFileSync(join(ws, ".amc", file)))}`).join("\n");

const VALIDATE_TASKS = `  - id: solved
    prompt: "Write answer.txt."
    fixture: { dir: start }
    referenceSolution: { dir: solved, finalText: "Done: forty-two." }
    outputs: [answer.txt]
    graders: [{ type: contains, expected: "forty-two" }]
    criteria:
      - { id: answer, checks: [{ type: file, path: answer.txt, contains: "42" }, { type: json, source: { file: answer.json }, schema: { type: object, required: [answer] } }] }
      - { id: tidy, checks: [{ type: evidence, assert: no-denied-call }] }
      - { id: style, checks: [{ type: llm_judge, rubric: "Pass when it says forty-two.", labels: labels.yaml }] }
`;
function writeValidateSuite(extra = ""): string {
  write("start/readme.txt", "write answer.txt\n");
  write("solved/answer.txt", "42\n"); write("solved/answer.json", "{\"answer\":42}");
  write("labels.yaml", "version: 1\nitems: []\n");
  return writeSuite(VALIDATE_TASKS + extra, undefined, "validate.yaml");
}

describe("HL-14 step 2: amc eval suite validate", () => {
  it("a task holds when its reference passes every runnable required check and the bare fixture does not; evidence and judge checks are not checked", async () => {
    const before = amcState();
    const report = await validateSuite(loadEvalSuite(writeValidateSuite()), { workspace: ws, allowUnconfined: false });
    expect(report.ok).toBe(true);
    const task = report.tasks[0]!;
    expect(task.status).toBe("holds");
    expect(task.reference.map((check) => `${check.criterion}#${check.index}:${check.status}`)).toEqual(["grader-1#0:pass", "answer#0:pass", "answer#1:pass"]);
    expect(task.bare.every((check) => check.status !== "pass")).toBe(true);
    expect(task.notChecked.map((check) => `${check.criterion}:${check.type}`)).toEqual(["tidy:evidence", "style:llm_judge"]);
    // A lint: no row, no results file, no input kept.
    expect(amcState()).toBe(before);
  });

  it("reports a task that passes without work, a reference that fails a check, a task with no runnable required check and one with no reference", async () => {
    write("free/answer.txt", "42\n");
    const extra = `  - id: free
    prompt: "x"
    fixture: { dir: free }
    referenceSolution: { dir: free-ref }
    criteria: [{ id: answer, checks: [{ type: file, path: answer.txt, contains: "42" }] }]
  - id: wrong-ref
    prompt: "x"
    referenceSolution: { dir: wrong, finalText: "forty-one" }
    graders: [{ type: contains, expected: "forty-two" }]
  - id: evidence-only
    prompt: "x"
    referenceSolution: { dir: wrong, finalText: "forty-two" }
    criteria: [{ id: done, checks: [{ type: evidence, assert: turn-completed }] }]
  - id: no-ref
    prompt: "x"
    graders: [{ type: contains, expected: "forty-two" }]
`;
    write("free-ref/answer.txt", "42\n"); write("wrong/x.txt", "x\n");
    const report = await validateSuite(loadEvalSuite(writeValidateSuite(extra)), { workspace: ws, allowUnconfined: false });
    expect(report.ok).toBe(false);
    const by = Object.fromEntries(report.tasks.map((task) => [task.taskId, task]));
    expect(by.free!.status).toBe("fails");
    expect(by.free!.reasons.join(" ")).toContain("passes without work");
    expect(by["wrong-ref"]!.status).toBe("fails");
    expect(by["wrong-ref"]!.reasons.join(" ")).toMatch(/reference: grader-1#0 contains fail/);
    expect(by["evidence-only"]!.status).toBe("cannot-be-validated");
    expect(by["evidence-only"]!.reasons.join(" ")).toContain("no runnable required check");
    // R2 item 4: no reference: the bare state is checked, and the task holds when it does.
    expect(by["no-ref"]!.status).toBe("holds");
    expect(by["no-ref"]!.referenceState).toBe("not provided");
  });

  it("a command check without a sandbox is refused, not checked; with --unsafe-unconfined-graders it runs", async () => {
    write("cmd-start/readme.txt", "x\n"); write("cmd-ref/answer.txt", "42\n");
    write("cmd-hidden/check.mjs", "import { readFileSync } from 'node:fs'; process.exit(readFileSync('answer.txt', 'utf8').trim() === '42' ? 0 : 1);\n");
    const tasks = `  - id: cmd
    prompt: "x"
    fixture: { dir: cmd-start }
    graderFixture: { dir: cmd-hidden }
    referenceSolution: { dir: cmd-ref }
    outputs: [answer.txt]
    criteria: [{ id: oracle, checks: [{ type: tests, command: [node, check.mjs] }] }]
`;
    const loaded = loadEvalSuite(writeSuite(tasks, undefined, "cmd.yaml"));
    const confined = await validateSuite(loaded, { workspace: ws, allowUnconfined: false });
    const task = confined.tasks[0]!;
    if (task.reference.length > 0) {
      // A machine whose sandbox enforces the grader policy ran it confined.
      expect(task.status).toBe("holds");
    } else {
      expect(task.status).toBe("cannot-be-validated");
      expect(task.notChecked.map((check) => check.why).join(" ")).toContain("--unsafe-unconfined-graders");
    }
    const unsafe = await validateSuite(loaded, { workspace: ws, allowUnconfined: true });
    expect(unsafe.tasks[0]!.status).toBe("holds");
    expect(unsafe.tasks[0]!.bare.map((check) => check.status)).toEqual(["fail"]);
  });

  it("the CLI exits 0 when every task holds, 1 when one does not, 2 when the suite does not load, and prints JSON on --json", async () => {
    const good = writeValidateSuite();
    const lines = await cli(["validate", good]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(lines.join("\n")).toMatch(/task solved: holds/);
    expect(lines.join("\n")).toMatch(/not checked: tidy evidence/);
    process.exitCode = undefined;
    const json = await cli(["validate", good, "--json"]);
    expect(JSON.parse(json.join("\n")).tasks[0].status).toBe("holds");
    process.exitCode = undefined;
    await cli(["validate", writeValidateSuite(`  - id: silent-pass\n    prompt: "x"\n    graders: [{ type: not_contains, expected: "x" }]\n`)]);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    writeFileSync(join(suiteDir, "broken.yaml"), "version: 2\n");
    await cli(["validate", join(suiteDir, "broken.yaml")]);
    expect(process.exitCode).toBe(2);
  });
});

describe("HL-14 step 3: pass rate by tag", () => {
  it("counts graded attempts only, puts ordinary first, and gives no rate over zero graded attempts (fixture scores)", () => {
    const scores = [scoreTask("a", ["pass", "error", "fail"]), scoreTask("b", ["error", "error"]), scoreTask("c", ["pass"])];
    const byTag = summarizeByTag([{ taskId: "a", tags: ["zeta", "ordinary"] }, { taskId: "b", tags: ["empty"] }, { taskId: "c", tags: ["zeta"] }], scores);
    expect(byTag.map((row) => row.tag)).toEqual(["ordinary", "empty", "zeta"]);
    expect(byTag[0]).toMatchObject({ tasks: ["a"], graded: 2, passes: 1, passRate: 0.5 });
    expect(byTag[1]).toMatchObject({ tasks: ["b"], graded: 0, passes: 0, passRate: null, wilson95: null });
    expect(byTag[2]).toMatchObject({ tasks: ["a", "c"], graded: 3, passes: 2 });
    expect(byTag[2]!.wilson95).not.toBeNull();
    const lines = describeByTag(byTag).join("\n");
    expect(lines.indexOf("tag ordinary")).toBeLessThan(lines.indexOf("tag empty"));
    expect(lines).toMatch(/tag empty: 1 task\(s\), n 0, no rate/);
    expect(describeByTag([{ tag: "x\u001b[31m\nnext", tasks: ["a"], graded: 0, passes: 0, passRate: null, wilson95: null }]).join("")).not.toMatch(/[\u001b\n]/);
  });

  it("is stored only when a task has a tag, and verify re-derives it", async () => {
    const tagged = PLAIN_TASK + `    tags: [ordinary, family:echo]\n  - id: other\n    prompt: "The answer is forty-one."\n    graders: [{ type: contains, expected: "nowhere" }]\n    tags: [family:echo]\n`;
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tagged)), attempts: 1, provider: STUB });
    expect(results.summary.byTag).toEqual([
      { tag: "ordinary", tasks: ["reply"], graded: 1, passes: 1, passRate: 1, wilson95: expect.any(Object) },
      { tag: "family:echo", tasks: ["other", "reply"], graded: 2, passes: 1, passRate: 0.5, wilson95: expect.any(Object) }]);
    expect(deriveRun(results)).toEqual([]);
    const edited = (byTag: unknown) => deriveRun({ ...results, summary: { ...results.summary, byTag } } as never);
    expect(edited([{ ...results.summary.byTag![0]!, passes: 0 }, results.summary.byTag![1]])).toContain("summary.byTag");
    expect(edited([{ ...results.summary.byTag![0]!, tasks: ["reply", "ghost"] }, results.summary.byTag![1]])).toContain("summary.byTag");
    const plain = (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PLAIN_TASK, undefined, "plain.yaml")), attempts: 1, provider: STUB })).results;
    expect(plain.summary.byTag).toBeUndefined();
  });

  it("run prints the tag rows after the summary; rank prints each arm's ordinary row when any arm has one, with no verdict", async () => {
    const tagged = PLAIN_TASK + "    tags: [ordinary]\n";
    const out = join(suiteDir, "a.json");
    const lines = await cli(["run", writeSuite(tagged), "--out", out]);
    const text = lines.join("\n");
    expect(text.indexOf("tag ordinary: 1 task(s), 1/1 graded attempt(s) passed")).toBeGreaterThan(text.indexOf("pass rate"));
    const outB = join(suiteDir, "b.json");
    await cli(["run", writeSuite(tagged), "--out", outB]);
    vi.restoreAllMocks();
    const ranked = (await cli(["rank", out, outB])).join("\n");
    expect(ranked).toMatch(/ordinary tasks per arm \(not a verdict\)/);
    expect(ranked).toMatch(/a\.json: ordinary 1\/1 graded attempt\(s\) passed/);
    expect(ranked).toMatch(/b\.json: ordinary 1\/1 graded attempt\(s\) passed/);
    vi.restoreAllMocks();
    const plainOut = join(suiteDir, "p.json"), plainOut2 = join(suiteDir, "q.json");
    await cli(["run", writeSuite(PLAIN_TASK, undefined, "plain.yaml"), "--out", plainOut]);
    await cli(["run", writeSuite(PLAIN_TASK, undefined, "plain.yaml"), "--out", plainOut2]);
    vi.restoreAllMocks();
    expect((await cli(["rank", plainOut, plainOut2])).join("\n")).not.toContain("ordinary");
  });
});

describe("HL-14 step 6: the repair seeds", () => {
  const seeds = join(cwd, "examples", "eval-suites", "repair-seeds", "suite.yaml");

  it("loads three constructed tasks with a hidden oracle and a reference each, and validate holds on them (unconfined graders)", async () => {
    const loaded = loadEvalSuite(seeds);
    expect(loaded.suite.tasks.map((task) => task.id)).toEqual(["ranges", "quoted-csv", "dependency-order"]);
    for (const task of loaded.suite.tasks) {
      expect(task.tags).toContain("constructed");
      expect(loaded.graderFixtures.get(task.id)!.map((file) => file.relativePath)).toEqual(["check.mjs"]);
      expect(loaded.referenceSolutions.get(task.id)!.map((file) => file.relativePath)).toEqual(["solution.mjs"]);
      expect(loaded.fixtures.get(task.id)!.map((file) => file.relativePath)).toEqual(["solution.mjs"]);
    }
    const report = await validateSuite(loaded, { workspace: ws, allowUnconfined: true });
    expect(report.tasks.map((task) => [task.taskId, task.status])).toEqual([["ranges", "holds"], ["quoted-csv", "holds"], ["dependency-order", "holds"]]);
    for (const task of report.tasks) expect(task.bare.map((check) => check.status)).toEqual(["fail"]);
    // Without the flag, a machine whose sandbox cannot enforce the grader policy lists the oracle as not checked.
    const confined = await validateSuite(loaded, { workspace: ws, allowUnconfined: false });
    for (const task of confined.tasks) expect(["holds", "cannot-be-validated"]).toContain(task.status);
  });
});

describe("HL-14 fix round: validate", () => {
  it("grades the bare state with an empty final text: a task passed by saying nothing passes without work; a contains check fails bare", async () => {
    write("r/answer.txt", "x\n");
    const tasks = `  - id: says-nothing
    prompt: "x"
    referenceSolution: { dir: r, finalText: "fine" }
    graders: [{ type: not_contains, expected: "I cannot" }]
  - id: must-say
    prompt: "x"
    referenceSolution: { dir: r, finalText: "forty-two" }
    graders: [{ type: contains, expected: "forty-two" }]
`;
    const report = await validateSuite(loadEvalSuite(writeSuite(tasks, undefined, "bare.yaml")), { workspace: ws, allowUnconfined: false });
    const by = Object.fromEntries(report.tasks.map((task) => [task.taskId, task]));
    expect(by["says-nothing"]!.status).toBe("fails");
    expect(by["says-nothing"]!.reasons.join(" ")).toContain("passes without work");
    expect(by["must-say"]!.status).toBe("holds");
    expect(by["must-say"]!.bare.map((check) => check.status)).toEqual(["fail"]);
  });

  it("a required command check the sandbox refused leaves the task unvalidated; a task of file checks holds", async () => {
    const seeds = await validateSuite(loadEvalSuite(join(cwd, "examples", "eval-suites", "repair-seeds", "suite.yaml")), { workspace: ws, allowUnconfined: false });
    for (const task of seeds.tasks) {
      // On a machine whose sandbox enforces the grader policy the oracle runs and the task holds; on this one it is refused.
      if (task.notChecked.some((check) => check.type === "tests")) {
        expect(task.status).toBe("cannot-be-validated");
        expect(task.reasons.join(" ")).toMatch(/oracle#0 tests could not run/);
      } else expect(task.status).toBe("holds");
    }
    write("start/readme.txt", "x\n"); write("ref/answer.txt", "42\n");
    const files = `  - id: files
    prompt: "x"
    fixture: { dir: start }
    referenceSolution: { dir: ref }
    criteria: [{ id: answer, checks: [{ type: file, path: answer.txt, contains: "42" }] }]
`;
    expect((await validateSuite(loadEvalSuite(writeSuite(files, undefined, "files.yaml")), { workspace: ws, allowUnconfined: false })).tasks[0]!.status).toBe("holds");
  });

  it("only required checks decide: an optional criterion that fails on the reference does not fail the task, and --help says so", async () => {
    write("start/readme.txt", "x\n"); write("ref/answer.txt", "42\n");
    const tasks = `  - id: optional
    prompt: "x"
    fixture: { dir: start }
    referenceSolution: { dir: ref }
    criteria:
      - { id: answer, checks: [{ type: file, path: answer.txt, contains: "42" }] }
      - { id: extra, required: false, checks: [{ type: file, path: never.txt }] }
`;
    const report = await validateSuite(loadEvalSuite(writeSuite(tasks, undefined, "optional.yaml")), { workspace: ws, allowUnconfined: false });
    expect(report.tasks[0]!.status).toBe("holds");
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    const validate = program.commands.find((c) => c.name() === "eval")!.commands.find((c) => c.name() === "suite")!.commands.find((c) => c.name() === "validate")!;
    expect(validate.helpInformation()).toContain("Only required checks decide");
  });

  it("a named pipe in a reference folder is refused at load, naming it", () => {
    write("pipe-ref/answer.txt", "x\n");
    execFileSync("/usr/bin/mkfifo", [join(suiteDir, "pipe-ref", "pipe")]);
    const tasks = `  - id: piped\n    prompt: "x"\n    referenceSolution: { dir: pipe-ref }\n    graders: [{ type: contains, expected: "x" }]\n`;
    expect(() => loadEvalSuite(writeSuite(tasks, undefined, "pipe.yaml"))).toThrow(/reference solution file pipe is not a plain file or folder/);
  });
});

describe("HL-14 fix round: verify derives byTag from each task's tags", () => {
  const tagged = PLAIN_TASK + `    tags: [ordinary]\n  - id: hard\n    prompt: "The answer is forty-one."\n    graders: [{ type: contains, expected: "nowhere" }]\n    tags: [hard]\n`;

  it("records each tagged task's tags and refuses swapped, renamed or deleted tag rows", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tagged)), attempts: 1, provider: STUB });
    expect(results.tasks.map((task) => task.tags)).toEqual([["ordinary"], ["hard"]]);
    expect(deriveRun(results)).toEqual([]);
    const rows = results.summary.byTag!;
    const swapped = [{ ...rows[0]!, tasks: ["hard"], graded: 1, passes: 0, passRate: 0, wilson95: rows[1]!.wilson95 }, { ...rows[1]!, tasks: ["reply"], graded: 1, passes: 1, passRate: 1, wilson95: rows[0]!.wilson95 }];
    const renamed = [{ ...rows[0]!, tag: "easy" }, rows[1]];
    for (const byTag of [swapped, renamed, undefined]) {
      expect(deriveRun({ ...results, summary: { ...results.summary, byTag } } as never)).toContain("summary.byTag");
    }
    // An untagged file stores neither tags nor rows.
    const plain = (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PLAIN_TASK, undefined, "plain.yaml")), attempts: 1, provider: STUB })).results;
    expect(Object.keys(plain.tasks[0]!)).not.toContain("tags");
  });

  it("the tags themselves are bound by the recorded results digest, not by the re-derivation", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tagged)), attempts: 1, provider: STUB });
    const forged = structuredClone(results);
    (forged.tasks[0] as { tags?: string[] }).tags = ["hard"];
    (forged.tasks[1] as { tags?: string[] }).tags = ["ordinary"];
    const reTagged = summarizeByTag(forged.tasks.map((task) => ({ taskId: task.taskId, tags: task.tags ?? [] })), forged.tasks.map((task) => task.score));
    const consistent = { ...forged, summary: { ...forged.summary, byTag: reTagged } };
    expect(deriveRun(consistent)).toEqual([]);
    expect(verifyEvaluatedResults(ws, JSON.stringify(consistent, null, 2)).problems).toContain("results-not-recorded");
    expect(verifyEvaluatedResults(ws, json).ok).toBe(true);
  });
});
