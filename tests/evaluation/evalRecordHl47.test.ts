/** HL-47 (a) and HL-49 eval part: what each attempt record keeps, and the verdict a provider failure or a refusal gives. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { attemptClaim } from "../../src/eval/completionClaim.js";
import { failureCodeOf } from "../../src/eval/attemptFacts.js";
import type { CriterionVerdict } from "../../src/eval/evaluator.js";
import { recordEvaluation, verifyEvaluatedResults, type AttemptEvaluation } from "../../src/eval/evaluatorRecord.js";
import { attemptVerdict, PROVIDER_FAILURE_CODES } from "../../src/eval/resultsDerivation.js";
import { baselineFromResults } from "../../src/eval/suiteCompare.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { EVAL_SUITE_RUN_AUDIT, runEvalSuite, type EvalResults } from "../../src/eval/suiteRunner.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { errorResponse } from "../helpers/llmStubUpstream.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB, writeRecordSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-record-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-record-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-record-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

const attemptOf = (results: EvalResults, taskId: string) => results.tasks.find((task) => task.taskId === taskId)!.attempts[0]! as unknown as Record<string, unknown>;
const signedRows = (results: EvalResults): AttemptEvaluation[] => allEvents(ws)
  .filter((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_VERDICT"))
  .map((row) => (JSON.parse(row.meta_json) as { evaluation: AttemptEvaluation }).evaluation);
const quota: HttpTransport = async () => errorResponse(429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } });

describe("HL-47 (a): the attempt record", () => {
  it("keeps the answer's row and digest, the grader inputs, turnStarted and failureCode, in the file and in the signed row", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB });
    const write = attemptOf(results, "write");
    expect(write.verdict).toBe("pass");
    const answer = write.answer as { ref: string; sha256: string };
    const rowId = answer.ref.split("#")[1];
    const row = allEvents(ws).find((event) => event.id === rowId)!;
    expect(answer.ref).toBe(`session:${String(write.sessionId)}#${rowId}`);
    expect(answer.sha256).toBe(row.payload_sha256);
    const files = (write.inputs as { files: Record<string, Record<string, unknown>> }).files;
    expect(Object.keys(files).sort()).toEqual(["answer.json", "missing.txt", "readme.txt"]);
    expect(files["missing.txt"]).toEqual({ absent: true });
    const stored = join(ws, ".amc", "eval", "inputs", String(files["answer.json"]!.sha256));
    expect(readFileSync(stored, "utf8")).toBe('{"answer":42}');
    expect(files["answer.json"]).toMatchObject({ sha256: sha256Hex(readFileSync(stored)), size: 13 });
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    // The file check's own evidence names the same bytes the snapshot kept.
    expect(JSON.stringify(write.criteria)).toContain(`file:answer.json@sha256:${String(files["answer.json"]!.sha256)}`);
    expect([write.turnStarted, write.failureCode]).toEqual([true, null]);
    const signed = signedRows(results).find((evaluation) => evaluation.taskId === "write")! as unknown as Record<string, unknown>;
    for (const key of ["answer", "inputs", "turnStarted", "failureCode"]) expect(signed[key], key).toEqual(write[key]);
    // A task whose graders read only the reply keeps an empty input list.
    expect(attemptOf(results, "reply").inputs).toEqual({ files: {} });
    expect(verifyEvaluatedResults(ws, json)).toEqual({ ok: true, legacy: false, problems: [] });
  });

  it("a file planted at an input's store name with other bytes is replaced by the real bytes", async () => {
    const digest = sha256Hex('{"answer":42}');
    mkdirSync(join(ws, ".amc", "eval", "inputs"), { recursive: true });
    writeFileSync(join(ws, ".amc", "eval", "inputs", digest), "planted");
    await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB, taskIds: ["write"] });
    expect(readFileSync(join(ws, ".amc", "eval", "inputs", digest), "utf8")).toBe('{"answer":42}');
    expect(statSync(join(ws, ".amc", "eval", "inputs", digest)).mode & 0o777).toBe(0o600);
  });

  // R2 item 10: the input store is not written through a link.
  it("a linked .amc/eval/inputs is refused and nothing is written through it", async () => {
    const elsewhere = join(suiteDir, "elsewhere-inputs"); mkdirSync(elsewhere, { recursive: true });
    mkdirSync(join(ws, ".amc", "eval"), { recursive: true }); symlinkSync(elsewhere, join(ws, ".amc", "eval", "inputs"));
    await expect(runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB, taskIds: ["write"] }))
      .rejects.toThrow(/inputs is a symbolic link; grader inputs are not kept through links/);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it.each([
    ["answer", (a: Record<string, unknown>) => ({ ...a, answer: { ...(a.answer as object), sha256: "0".repeat(64) } })],
    ["inputs", (a: Record<string, unknown>) => ({ ...a, inputs: { files: {} } })],
    ["turnStarted", (a: Record<string, unknown>) => ({ ...a, turnStarted: false })],
    ["failureCode", (a: Record<string, unknown>) => ({ ...a, failureCode: "QUOTA" })]
  ])("an edited %s in a re-recorded file is refused", async (_field, edit) => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB, taskIds: ["write"] });
    const runId = "c".repeat(16);
    const evaluator = recordEvaluation(ws, runId, results.suiteSha256, signedRows(results));
    const file = JSON.stringify({ ...results, runId, evaluator, tasks: results.tasks.map((task) => ({ ...task, attempts: task.attempts.map((attempt) => edit(attempt as unknown as Record<string, unknown>)) })) }, null, 2);
    appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file) });
    expect(verifyEvaluatedResults(ws, file).problems).toEqual(["verdict-mismatch:write#1"]);
  });

  it("refuses a sealed run with the correct results hash but a different signed input inventory", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1,
      provider: STUB, taskIds: ["write"] });
    const runId = "d".repeat(16);
    const evaluator = recordEvaluation(ws, runId, results.suiteSha256, signedRows(results));
    const file = JSON.stringify({ ...results, runId, evaluator });
    appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, {
      trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file), inputsSha256: "0".repeat(64)
    });
    expect(verifyEvaluatedResults(ws, file)).toEqual({ ok: false, legacy: false, problems: ["suite-inputs-mismatch"] });
  });

  it("a results file written before HL-47 (no new keys) still verifies and still makes a baseline", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB });
    const strip = <T extends object>(value: T) => { const { answer: _a, inputs: _i, turnStarted: _t, failureCode: _f, ...rest } = value as Record<string, unknown>; return rest; };
    const runId = "d".repeat(16);
    const evaluator = recordEvaluation(ws, runId, results.suiteSha256, signedRows(results).map(strip) as unknown as AttemptEvaluation[]);
    const file = JSON.stringify({ ...results, runId, evaluator, tasks: results.tasks.map((task) => ({ ...task, attempts: task.attempts.map(strip) })) }, null, 2);
    appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file) });
    expect(file).not.toContain("turnStarted");
    expect(verifyEvaluatedResults(ws, file)).toEqual({ ok: true, legacy: false, problems: [] });
    expect(baselineFromResults(file).tasks).toEqual({ write: { attempts: 1, passes: 1, errors: 0 }, reply: { attempts: 1, passes: 1, errors: 0 } });
  });
});

describe("HL-49 eval part: the verdict of a provider failure and of a refusal", () => {
  it("a provider QUOTA failure is error with failureCode QUOTA, not a fail of the agent", async () => {
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: STUB, taskIds: ["reply"], stubTransport: quota });
    const attempt = attemptOf(results, "reply");
    expect([attempt.outcome, attempt.verdict, attempt.failureCode, attempt.turnStarted]).toEqual(["unavailable", "error", "QUOTA", true]);
    expect(results.summary).toMatchObject({ attempts: 1, passes: 0, errors: 1, passRate: null });
    expect(verifyEvaluatedResults(ws, json).ok).toBe(true);
  });

  it("the verdict rule: provider codes give error, REFUSAL gives fail whatever the checks say, other codes keep the old rule", () => {
    const base = { ok: false, turnStarted: true, simulated: false, criteriaTask: false, criteria: [], graders: [{ status: "pass" as const }] };
    for (const code of PROVIDER_FAILURE_CODES) expect(attemptVerdict({ ...base, failureCode: code }), code).toBe("error");
    expect([...PROVIDER_FAILURE_CODES].sort()).toEqual(["AUTH", "INVALID_CREDENTIAL", "MISSING_CREDENTIAL", "MODEL_UNAVAILABLE", "QUOTA", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"]);
    expect(attemptVerdict({ ...base, failureCode: "REFUSAL" })).toBe("fail");
    expect(attemptVerdict({ ...base, ok: true, failureCode: "REFUSAL" })).toBe("fail");
    expect(attemptVerdict({ ...base, failureCode: "REFUSAL", turnStarted: false })).toBe("fail");
    for (const code of ["HTTP_418", "UNKNOWN", "EMPTY_RESPONSE", "ABORTED", "INVALID_REQUEST", null]) expect(attemptVerdict({ ...base, failureCode: code }), String(code)).toBe("fail");
    expect(attemptVerdict({ ...base, failureCode: null, turnStarted: false })).toBe("error");
    expect(attemptVerdict({ ...base, ok: true, failureCode: null })).toBe("pass");
    expect(attemptVerdict({ ...base, ok: true, failureCode: null, simulated: true })).toBe("error");
    expect(attemptVerdict({ ...base, ok: true, failureCode: null, graders: [{ status: "pass" }, { status: "error" }] })).toBe("error");
    expect(attemptVerdict({ ...base, ok: true, failureCode: null, graders: [{ status: "fail" }, { status: "error" }], criteriaTask: true,
      criteria: [{ required: true, status: "fail" }, { required: true, status: "error" }] as unknown as CriterionVerdict[] })).toBe("fail");
  });

  it("HL-12: an error verdict leaves a claim unchecked", () => {
    expect(attemptClaim("The task is done.", attemptVerdict({ ok: false, turnStarted: true, failureCode: "QUOTA", simulated: false, criteriaTask: false, criteria: [], graders: [] }), false, null).outcome).toBe("claimed-unchecked");
    expect(attemptClaim("The task is done.", "error", true, null).outcome).toBe("claimed-unchecked");
  });

  // Director fix: the code counts only when that failure ended the attempt, in the attempt's own session.
  it("failureCode is the code of the attempt session's last request failure only when no request settled after it", () => {
    const failure = (id: string, code: string, session = "s") => ({ id, session_id: session, event_type: "request/failure", meta_json: JSON.stringify({ outcome: "failed", failure: { code, message: "m", status: null } }) });
    const response = (id: string, session = "s") => ({ id, session_id: session, event_type: "request/response", meta_json: JSON.stringify({ outcome: "completed" }) });
    const end = { id: "e", session_id: "s", event_type: "turn/end", meta_json: "{}" };
    const rows = (...list: unknown[]) => list as EvidenceEvent[];
    expect(failureCodeOf(rows(failure("a", "RATE_LIMIT"), response("b"), end), "s")).toBeNull();
    expect(failureCodeOf(rows(response("b"), failure("a", "QUOTA"), end), "s")).toBe("QUOTA");
    expect(failureCodeOf(rows(failure("a", "RATE_LIMIT"), response("b"), failure("c", "REFUSAL"), end), "s")).toBe("REFUSAL");
    expect(attemptVerdict({ ok: false, turnStarted: true, failureCode: failureCodeOf(rows(failure("c", "REFUSAL")), "s"), simulated: false, criteriaTask: false, criteria: [], graders: [] })).toBe("fail");
    // A judge's or a child's session: its failure rows never count for the subject attempt.
    expect(failureCodeOf(rows(response("b"), failure("j", "SERVER", "judge-session")), "s")).toBeNull();
    expect(failureCodeOf(rows(failure("a", "QUOTA")), null)).toBeNull();
    expect(failureCodeOf([], "s")).toBeNull();
  });

  it("a retried rate limit, then a successful request, then a step-limit end is fail with no failureCode, and a resumable run does not stop", async () => {
    const stub = stubProviderTransport();
    let sent = 0;
    const limitedOnce: HttpTransport = async (request) => (sent++ === 0 ? errorResponse(429, { error: { message: "Rate limit reached, slow down" } }, { "retry-after": "1" }) : stub(request));
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 1, provider: { providerId: "stub", maxSteps: 1 },
      taskIds: ["write"], stubTransport: limitedOnce, resume: true } as Parameters<typeof runEvalSuite>[0]);
    const attempt = attemptOf(results, "write");
    expect(allEvents(ws).filter((row) => row.session_id === attempt.sessionId && row.event_type === "request/failure").length).toBe(1);
    expect([attempt.outcome, attempt.verdict, attempt.failureCode]).toEqual(["unavailable", "fail", null]);
  });
});

// R2 item 2: a DeepSeek refusal delta end to end, against a loopback server.
describe("HL-49: a DeepSeek refusal in an eval run", () => {
  it("is fail with failureCode REFUSAL, is not retried, and the resumable run goes on", async () => {
    let requests = 0;
    const frame = { id: "r", object: "chat.completion.chunk", model: "deepseek-chat", choices: [{ index: 0, delta: { refusal: "I can't help with that." }, finish_reason: null }] };
    const server = createServer((request, response) => {
      requests += 1; request.resume();
      request.on("end", () => { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`); });
    });
    await new Promise<void>((resolve) => server.listen(4481, "127.0.0.1", resolve));
    vi.stubEnv("AMC_R2_DEEPSEEK_KEY", "disposable-not-a-provider-key");
    try {
      const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeRecordSuite(suiteDir)), attempts: 2, taskIds: ["reply"], resume: true,
        provider: { providerId: "deepseek", model: "deepseek-chat", baseUrl: "http://127.0.0.1:4481", credential: "AMC_R2_DEEPSEEK_KEY", maxSteps: 4 } } as Parameters<typeof runEvalSuite>[0]);
      const attempts = results.tasks[0]!.attempts as unknown as Array<Record<string, unknown>>;
      expect(attempts.map((attempt) => [attempt.verdict, attempt.failureCode])).toEqual([["fail", "REFUSAL"], ["fail", "REFUSAL"]]);
      expect(requests).toBe(2);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});
