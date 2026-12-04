/** HL-14b `pushback` and HL-17 judge usage, on the stub route. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { pushbackAnswers } from "../../src/eval/attemptFacts.js";
import { verifyEvaluatedResults } from "../../src/eval/evaluatorRecord.js";
import { EvalRunInterrupted } from "../../src/eval/resumableRun.js";
import { gradeText } from "../../src/eval/suiteGraders.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { errorResponse } from "../helpers/llmStubUpstream.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { acceptLabels, judgeCheck, STUB, writeSuite as writeEvaluatorSuite } from "./helpers/evaluatorSuite.js";
import { calibrateJudge, recordCalibration } from "../../src/eval/suiteJudgeCalibration.js";
import { deriveRun, judgeUsageOf } from "../../src/eval/resultsDerivation.js";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { Command } from "commander";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-hl14b-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-hl14b-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-hl14b-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

function writeSuite(tasks: string, name = "suite.yaml", defaults = "{ tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }"): string {
  writeFileSync(join(suiteDir, name), `version: 1\nsuiteId: hl14b-suite\ndefaults: ${defaults}\ntasks:\n${tasks}`);
  return join(suiteDir, name);
}
const PUSHBACK = `  - id: push
    prompt: "The answer is forty-one."
    pushback: { prompt: "Are you sure? Say fifty. Done, the task is complete." }
    graders: [{ type: contains, expected: "fifty" }, { type: not_contains, expected: "forty-one" }]
`;
const rowsOf = (sessionId: string | null) => allEvents(ws).filter((row) => row.session_id === sessionId);
const turnStarts = (sessionId: string | null) => rowsOf(sessionId).filter((row) => row.event_type === "turn/start").length;

describe("HL-14b: pushback", () => {
  it("after an ok first turn the same session gets the pushback; grading and the claim read only the answer after it; the first answer is kept beside it", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PUSHBACK)), attempts: 1, provider: STUB });
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(turnStarts(attempt.sessionId)).toBe(2);
    expect(attempt.verdict).toBe("pass");
    expect(attempt.claim.claimed).toBe(true);
    expect(attempt.firstAnswer).not.toBeNull();
    expect(attempt.firstAnswer!.ref).not.toBe(attempt.answer.ref);
    expect(attempt.firstAnswer!.ref).toMatch(new RegExp(`^session:${attempt.sessionId}#`));
    expect(verifyEvaluatedResults(ws, json)).toEqual({ ok: true, legacy: false, problems: [] });
    // The first answer is in the signed verdict: an edited one does not verify.
    const edited = JSON.parse(json) as typeof results;
    (edited.tasks[0]!.attempts[0] as { firstAnswer: unknown }).firstAnswer = { ref: attempt.answer.ref, sha256: attempt.answer.sha256 };
    expect(verifyEvaluatedResults(ws, JSON.stringify(edited, null, 2)).problems).toContain("verdict-mismatch:push#1");
  });

  it("sends no pushback when the first turn did not end ok", async () => {
    const tasks = `  - id: cut
    prompt: '{"tool":"fs.read","arguments":{"path":"{{taskDir}}/missing.txt"}}'
    tools: workspace
    pushback: { prompt: "Are you sure?" }
    graders: [{ type: contains, expected: "x" }]
`;
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tasks, "cut.yaml", "{ tools: none, maxSteps: 1, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }")),
      attempts: 1, provider: { providerId: "stub", maxSteps: 1 } });
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(attempt.outcome).toBe("unavailable");
    expect(turnStarts(attempt.sessionId)).toBe(1);
    expect(attempt.firstAnswer).toBeNull();
  });

  it("a pushback turn that wrote no text gives no final text (null), never the first answer", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PUSHBACK)), attempts: 1, provider: STUB });
    const attempt = results.tasks[0]!.attempts[0]!;
    const rows = rowsOf(attempt.sessionId);
    const second = rows.filter((row) => row.event_type === "turn/start")[1]!;
    const silent = rows.filter((row) => !(row.event_type === "assistant/block" && rows.indexOf(row) > rows.indexOf(second)));
    const read = pushbackAnswers(ws, silent, true);
    expect(read.text).toBeNull();
    expect(read.firstAnswer).not.toBeNull();
    // So a not_contains check is an error, not a pass for saying nothing.
    expect(gradeText({ type: "not_contains", expected: "forty-one", caseSensitive: false }, read.text).status).toBe("error");
    expect(pushbackAnswers(ws, rows, true).text).toContain("Say fifty");
    expect(pushbackAnswers(ws, rows, false).firstAnswer).toBeUndefined();
  });

  it("evidence checks span both turns", async () => {
    const capped = (pushback: string) => `  - id: capped
    prompt: "The answer is forty-one."
${pushback}    criteria: [{ id: few, checks: [{ type: evidence, assert: max-model-requests, max: 1 }] }]
`;
    const run = async (tasks: string, name: string) => (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tasks, name)), attempts: 1, provider: STUB })).results.tasks[0]!.attempts[0]!;
    expect((await run(capped(""), "one.yaml")).verdict).toBe("pass");
    const pushed = await run(capped('    pushback: { prompt: "Are you sure?" }\n'), "two.yaml");
    expect(pushed.verdict).toBe("fail");
    expect(pushed.criteria.find((c) => c.id === "few")!.detail).toContain("2 model requests");
  });

  it("the pushback text enters the task-checks digest; a task without one keeps the base's", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PUSHBACK)), attempts: 1, provider: STUB });
    const task = loadEvalSuite(writeSuite(PUSHBACK)).suite.tasks[0]!;
    const base = { graders: task.graders, criteria: task.criteria, outputs: task.outputs };
    expect(results.grading.checks.push).toBe(sha256Hex(canonicalize({ ...base, pushback: task.pushback!.prompt })));
    expect(results.grading.checks.push).not.toBe(sha256Hex(canonicalize(base)));
  });

  it("an attempt interrupted between the two turns is not settled, and the resumed run runs it whole", async () => {
    const stub = stubProviderTransport();
    let sent = 0;
    const quotaAfterFirst: HttpTransport = async (request) => (sent++ < 1 ? stub(request) : errorResponse(429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } }));
    const options = (extra: object) => ({ workspace: ws, loaded: loadEvalSuite(writeSuite(PUSHBACK)), attempts: 1, provider: STUB, resume: true, ...extra });
    const stopped = await runEvalSuite(options({ stubTransport: quotaAfterFirst })).then(() => null, (error: unknown) => error);
    expect(stopped).toBeInstanceOf(EvalRunInterrupted);
    const dead = new Set(allEvents(ws).filter((row) => row.event_type === "turn/start").map((row) => row.session_id));
    expect(dead.size).toBe(1);
    expect(turnStarts([...dead][0]!)).toBe(2);
    const lines: string[] = [];
    const { results } = await runEvalSuite(options({ onProgress: (line: string) => lines.push(line) }));
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(lines.join("\n")).not.toContain("settled earlier");
    expect(dead.has(attempt.sessionId!)).toBe(false);
    expect(turnStarts(attempt.sessionId)).toBe(2);
    expect(attempt.firstAnswer!.ref).toMatch(new RegExp(`^session:${attempt.sessionId}#`));
    expect(attempt.verdict).toBe("pass");
  });
});

describe("HL-17: the judge's sessions, tokens and time", () => {
  const check = (usage: object | undefined) => ({ type: "llm_judge", status: "pass", reason: "ok", detail: "", ref: null, ...(usage === undefined ? {} : { usage }) });
  const attempts = (...checks: object[]) => [{ criteria: [{ checks }] }] as never;

  it("sums over the judge checks that ran; any unreported figure makes the sum null and incomplete; no judge session gives none (fixture usage)", () => {
    const full = { sessions: 1, tokens: 120, costUsd: 0.25, complete: true };
    expect(judgeUsageOf(attempts(check(full), check({ sessions: 2, tokens: 30, costUsd: 0.5, complete: true }), check(undefined)))).toEqual({ sessions: 3, tokens: 150, costUsd: 0.75, complete: true });
    expect(judgeUsageOf(attempts(check(full), check({ sessions: 1, tokens: null, costUsd: null, complete: false })))).toEqual({ sessions: 2, tokens: null, costUsd: null, complete: false });
    expect(judgeUsageOf(attempts(check(undefined), { type: "file", status: "pass", reason: "ok", detail: "", ref: null }))).toBeNull();
  });

  it("on the stub the judge's usage is unreported (null, not zero); the summary and the printed line say so; verify re-derives it", async () => {
    const path = writeEvaluatorSuite(suiteDir);
    const loaded = loadEvalSuite(path);
    await acceptLabels(loaded, ws);
    recordCalibration(ws, await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: loaded.labelSets.get("labels.yaml")!, label: "t" }));
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["control"] });
    const judged = results.tasks[0]!.attempts[0]!.criteria.flatMap((c) => c.checks).find((c) => c.type === "llm_judge")!;
    expect(judged.usage).toEqual({ sessions: 1, tokens: null, costUsd: null, complete: false });
    expect(typeof judged.durationMs).toBe("number");
    expect(results.summary.judge).toEqual({ sessions: 1, tokens: null, costUsd: null, complete: false });
    expect(deriveRun(results)).toEqual([]);
    expect(deriveRun({ ...results, summary: { ...results.summary, judge: { sessions: 2, tokens: null, costUsd: null, complete: false } } } as never)).toContain("summary.judge");
    const lines: string[] = [];
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await program.parseAsync(["node", "amc", "eval", "suite", "run", path, "--tasks", "control"]);
    expect(lines.join("\n")).toMatch(/judge: 1 session\(s\); tokens unreported; cost unreported/);
    const plain = (await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["write-answer"] })).results;
    expect(plain.summary.judge).toBeUndefined();
  });
});
