/** HL-14: task fields, `context: none`, `suite validate`, pass rate by tag, seeds. A suite that uses none of them runs as at the base. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { attemptHarness } from "../../src/eval/evaluatorRecord.js";
import { runKey } from "../../src/eval/resumableRun.js";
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
