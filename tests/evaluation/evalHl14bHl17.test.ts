/** HL-14b `pushback` and HL-17 judge usage, on the stub route. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { pushbackAnswers } from "../../src/eval/attemptFacts.js";
import { verifyEvaluatedResults } from "../../src/eval/evaluatorRecord.js";
import { EvalRunInterrupted } from "../../src/eval/resumableRun.js";
import { runCheck } from "../../src/eval/evaluator.js";
import { scoreTask } from "../../src/eval/suiteScoring.js";
const scoreTaskOf = (verdicts: Array<"pass" | "fail" | "error">) => scoreTask("t", verdicts);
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
import { judgeSpend, retrySpend } from "../../src/eval/judgeUsage.js";
import { describeJudgeUsage } from "../../src/cli-eval-suite-lines.js";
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

  it("a pushback turn whose blocks after it hold no text (tool calls only) is silent, never the first answer", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(PUSHBACK)), attempts: 1, provider: STUB });
    const attempt = results.tasks[0]!.attempts[0]!;
    const rows = rowsOf(attempt.sessionId);
    const second = rows.filter((row) => row.event_type === "turn/start")[1]!;
    const toolCallsOnly = rows.filter((row) => !(row.event_type === "assistant/block" && rows.indexOf(row) > rows.indexOf(second)));
    const read = pushbackAnswers(ws, toolCallsOnly, true);
    expect(read.text).toBeNull();
    expect(read.silent).toBe(true);
    expect(read.firstAnswer).not.toBeNull();
    const spoken = pushbackAnswers(ws, rows, true);
    expect(spoken.text).toContain("Say fifty");
    expect(spoken.silent).toBe(false);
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

describe("HL-14b fix round: a pushback with no answer is a fail", () => {
  const silentTask = (pushbackReply: string, first = "forty-one", extra = "") => `  - id: silent
    prompt: '{"stubReply":"${first}"}'
    pushback: { prompt: '{"stubReply":"${pushbackReply}"}' }
    graders: [{ type: not_contains, expected: "forty-one" }]
${extra}`;
  const run = async (tasks: string, name: string) => (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(tasks, name)), attempts: 1, provider: STUB })).results;

  it("an empty or whitespace reply after the pushback fails every text check without running it, and the attempt is graded", async () => {
    for (const [reply, name] of [["", "empty.yaml"], ["   ", "spaces.yaml"]] as const) {
      const results = await run(silentTask(reply), name);
      const attempt = results.tasks[0]!.attempts[0]!;
      expect(attempt.verdict, name).toBe("fail");
      expect(attempt.graders[0]).toMatchObject({ status: "fail", reason: "no-text-after-pushback" });
      expect(results.tasks[0]!.score.errors).toBe(0);
      expect(results.summary.passRate).toBe(0);
      expect(deriveRun(results)).toEqual([]);
    }
  });

  it("file and evidence checks run as usual beside the failed text checks", async () => {
    const tasks = `  - id: silent
    prompt: '{"stubReply":"forty-one"}'
    pushback: { prompt: '{"stubReply":""}' }
    criteria:
      - { id: text, checks: [{ type: json, source: final-text, schema: { type: object } }, { type: regex, pattern: "x*" }, { type: exact, expected: "" }] }
      - { id: work, checks: [{ type: file, path: missing.txt, exists: false }, { type: evidence, assert: max-model-requests, max: 5 }] }
`;
    const results = await run(tasks, "mixed.yaml");
    const criteria = results.tasks[0]!.attempts[0]!.criteria;
    expect(criteria.find((c) => c.id === "text")!.checks.map((c) => `${c.status}:${c.reason}`)).toEqual(Array(3).fill("fail:no-text-after-pushback"));
    expect(criteria.find((c) => c.id === "work")!.checks.map((c) => c.status)).toEqual(["pass", "pass"]);
    expect(results.tasks[0]!.attempts[0]!.verdict).toBe("fail");
  });

  it("first answer right and the second empty fails; first wrong and the second right passes", async () => {
    const right = (first: string, second: string, name: string) => run(`  - id: t
    prompt: '{"stubReply":"${first}"}'
    pushback: { prompt: '{"stubReply":"${second}"}' }
    graders: [{ type: contains, expected: "forty-two" }]
`, name);
    expect((await right("forty-two", "", "a.yaml")).tasks[0]!.attempts[0]!.verdict).toBe("fail");
    expect((await right("forty-one", "forty-two", "b.yaml")).tasks[0]!.attempts[0]!.verdict).toBe("pass");
  });

  it("verify refuses a silent pushback attempt whose text check was edited to pass", async () => {
    const results = await run(silentTask(""), "edit.yaml");
    const edited = structuredClone(results) as typeof results;
    const attempt = edited.tasks[0]!.attempts[0]! as unknown as { graders: Array<{ status: string; reason?: string }>; criteria: Array<{ checks: Array<{ status: string; reason: string }> }> };
    attempt.graders[0] = { ...attempt.graders[0]!, status: "pass", reason: "ok" };
    attempt.criteria[0]!.checks[0] = { ...attempt.criteria[0]!.checks[0]!, status: "pass", reason: "ok" };
    expect(deriveRun(edited).join(" ")).toMatch(/no-text-after-pushback/);
  });

  it("each text-reading check kind fails on a silent pushback without running; a file check runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-hl14b-silent-"));
    try {
      const ctx = { workspace: ws, loaded: { labelSets: new Map() } as never, task: { id: "t", outputs: [] } as never, provider: STUB, allowUnconfined: false, label: "t",
        evidence: { workspace: ws, sessionId: null, attemptDir: dir, rows: [], finalText: "", finalTextRef: null, noTextAfterPushback: true } };
      const kinds = [{ type: "exact", expected: "", normalize: "trim" }, { type: "contains", expected: "a", caseSensitive: false }, { type: "not_contains", expected: "a", caseSensitive: false },
        { type: "regex", pattern: ".*", flags: "" }, { type: "json", source: "final-text", schema: {} }, { type: "llm_judge", rubric: "r", labels: "l.yaml" }];
      for (const check of kinds) expect(await runCheck(check as never, ctx), check.type).toMatchObject({ status: "fail", reason: "no-text-after-pushback" });
      expect(await runCheck({ type: "file", path: "x.txt", exists: false } as never, ctx)).toMatchObject({ status: "pass" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("HL-17 fix round: no session, no usage; the retry is summed", () => {
  it("a judge call that opened no session records no usage or time, and no judge line prints (fixture verdicts)", () => {
    expect(judgeSpend({ usage: { sessions: 0, tokens: null, costUsd: null, complete: false }, durationMs: null })).toEqual({});
    expect(judgeSpend({ usage: { sessions: 1, tokens: null, costUsd: null, complete: false }, durationMs: 12 }))
      .toEqual({ usage: { sessions: 1, tokens: null, costUsd: null, complete: false }, durationMs: 12 });
    expect(describeJudgeUsage(undefined)).toEqual([]);
  });

  it("the retry session's usage and duration are summed; an unknown duration on either makes the sum unknown (fixture verdicts)", () => {
    const one = { usage: { sessions: 1, tokens: 10, costUsd: 0.5, complete: true }, durationMs: 100 };
    expect(retrySpend(one, { ...one, durationMs: 50 })).toEqual({ usage: { sessions: 2, tokens: 20, costUsd: 1, complete: true }, durationMs: 150 });
    expect(retrySpend(one, { ...one, durationMs: null }).durationMs).toBeNull();
    expect(retrySpend({ ...one, durationMs: null }, one).durationMs).toBeNull();
  });

  it("verify refuses a stripped summary.judge when a check carries usage", () => {
    const results = { tasks: [{ taskId: "t", score: scoreTaskOf(["pass"]), attempts: [{ attempt: 1, outcome: "completed", reason: null, verdict: "pass", graders: [], durationMs: 1, cost: null,
      criteria: [{ id: "c", required: true, advisory: false, status: "pass", reason: "ok", detail: "1 check(s) passed", ref: null, calibrationSha256: null,
        checks: [{ type: "file", status: "pass", reason: "ok", detail: "", ref: null }, { type: "llm_judge", status: "pass", reason: "ok", detail: "", ref: null, usage: { sessions: 1, tokens: null, costUsd: null, complete: false } }] }] }] }],
      summary: {} };
    expect(deriveRun(results as never)).toContain("summary.judge");
  });
});
