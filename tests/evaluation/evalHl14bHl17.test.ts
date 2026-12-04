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
import { STUB } from "./helpers/evaluatorSuite.js";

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
