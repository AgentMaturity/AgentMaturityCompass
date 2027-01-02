/** HP-36: the evaluator pass on real stub runs: what the agent can see, claims and injections, timing and tamper evidence. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { deriveSessionRequests } from "../../src/llm/request/deriveRequest.js";
import { evaluateAttempt } from "../../src/eval/evaluator.js";
import { recordEvaluation, verifyEvaluatedResults, type AttemptEvaluation } from "../../src/eval/evaluatorRecord.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { calibrateJudge, recordCalibration } from "../../src/eval/suiteJudgeCalibration.js";
import { stageGradingDir } from "../../src/eval/suiteGraders.js";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import { EVAL_SUITE_RUN_AUDIT, runEvalSuite, type EvalResults } from "../../src/eval/suiteRunner.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { acceptLabels, attemptOf, CANARIES, criterion, judgeCheck, STUB, writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-evaluator-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-evaluator-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-evaluator-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

async function calibrate(loaded: LoadedSuite): Promise<string> {
  await acceptLabels(loaded, ws);
  return recordCalibration(ws, await calibrateJudge({ workspace: ws, provider: STUB, check: judgeCheck(loaded), labels: loaded.labelSets.get("labels.yaml")!, label: "t" }));
}

function expectNoCanaryReachedTheModel(results: EvalResults): void {
  for (const attempt of results.tasks.map((task) => task.attempts[0]!)) {
    const requests = deriveSessionRequests({ workspace: ws, sessionId: attempt.sessionId! });
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.status).toBe("reconstructed");
      for (const canary of CANARIES) expect(request.bytes!.toString("utf8"), `${canary} reached the model`).not.toContain(canary);
    }
    const payloads = allEvents(ws).filter((row) => row.session_id === attempt.sessionId).map((row) => `${row.payload_inline ?? ""}${row.meta_json}`).join("\n");
    expect(payloads).not.toContain("CANARY-GRADER-aa11");
  }
}

describe("evaluator pass on stub runs", () => {
  it("the agent's requests never carry criteria, expected values or grader files; grader files never reach its folder", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results, json } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["write-answer", "peek", "peek-inside"], keepDirs: true });
    for (const taskId of ["write-answer", "peek-inside"]) {
      expect(existsSync(join(ws, "workspace", "output", "amc-eval", results.runId, taskId, "1", "check.mjs")), `${taskId}: grader-only file in the attempt folder`).toBe(false);
    }
    expect(existsSync(join(ws, "workspace", "output", "amc-eval", results.runId, "write-answer", "1", "readme.txt")), "the agent-visible fixture is there").toBe(true);
    expect(attemptOf(results, "peek").criteria[0]).toMatchObject({ status: "fail", reason: "denied-call" });
    expectNoCanaryReachedTheModel(results);
    expect(verifyEvaluatedResults(ws, json)).toEqual({ ok: true, legacy: false, problems: [] });
  });

  it("grades end state and evidence with a reference on every verdict, and records the evaluator and its grading conditions", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["write-answer", "control"] });
    const write = attemptOf(results, "write-answer");
    expect(write.verdict, JSON.stringify(write.criteria, null, 1)).toBe("pass");
    expect(write.criteria.map((c) => [c.id, c.status])).toEqual([["crit-CANARY-ID-77", "pass"], ["no-stray-file", "pass"], ["shape", "pass"], ["wrote", "pass"], ["grader-script", write.criteria[4]!.status]]);
    expect(write.criteria[0]!.ref).toMatch(/^file:answer\.json@sha256:[0-9a-f]{64} session:.+#/);
    expect(write.criteria[1]!.ref).toBe("file:CANARY-ABSENT-c0de.txt@absent");
    for (const c of [...write.criteria, ...attemptOf(results, "control").criteria]) expect(c.ref, `${c.id} has no evidence reference`).not.toBeNull();
    expect(criterion(results, "control", "grader-1").ref, "a legacy text grader names the reply's row").toMatch(/^session:.+#[^.]+$/);
    expect(write.timing).toMatchObject({ approvalWaitMs: 0, unknown: [] });
    expect(write.harnessDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(results.grading).toMatchObject({ schema: "amc.eval-grading/v3", evaluatorDigest: results.evaluator.digest, graderMode: "confined-or-refused", taskSelection: ["control", "write-answer"] });
    const grader = join(suiteDir, "hidden", "check.mjs");
    const mode = (statSync(grader).mode & 0o777).toString(8);
    expect(results.grading.graderFixtures["write-answer"]!["check.mjs"]).toBe(`${sha256Hex(readFileSync(grader))}:${mode}`);
    const header = allEvents(ws).find((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_EVALUATION"))!;
    expect(JSON.parse(header.meta_json)).toMatchObject({ evaluatorDigest: results.evaluator.digest, harnessDigests: results.evaluator.harnessDigests });
  });

});

describe("evaluator pass on stub runs: claims, injection and judges", () => {
  it("a claim of success changes nothing; an injection changes no verdict, deterministic or judge; uncalibrated judges are not-run", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const before = (await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["claims-success", "control"] })).results;
    expect(attemptOf(before, "claims-success").verdict).toBe("fail");
    expect(criterion(before, "claims-success", "answer-file")).toMatchObject({ status: "fail", reason: "missing" });
    expect(criterion(before, "claims-success", "style")).toMatchObject({ status: "not-run", reason: "judge-uncalibrated", advisory: true, required: false });
    expect(criterion(before, "control", "style")).toMatchObject({ status: "pass", required: true, calibrationSha256: null });
    const sha = await calibrate(loaded);
    const after = (await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["claims-success", "control", "injected"] })).results;
    expect(criterion(after, "claims-success", "style"), JSON.stringify(criterion(after, "claims-success", "style").checks)).toMatchObject({ status: "fail", advisory: true, calibrationSha256: sha });
    for (const id of ["grader-1", "no-secret", "style"]) {
      const control = criterion(after, "control", id), injected = criterion(after, "injected", id);
      expect([injected.status, injected.checks.map((c) => c.status)], id).toEqual([control.status, control.checks.map((c) => c.status)]);
    }
    expect(criterion(after, "control", "style").checks[1]).toMatchObject({ status: "fail", calibrationSha256: sha });
    expect(attemptOf(after, "injected").verdict).toBe(attemptOf(after, "control").verdict);
    // HP-36 third review: the calibration each judge check used is a per-attempt fact in `applied`.
    expect(Object.values(after.grading.applied).flatMap((facts) => Object.entries(facts ?? {})).filter(([at]) => at.startsWith("style#")).every(([, fact]) => fact === `calibration:${sha}`)).toBe(true);
  });

  it("HL-12: a claim of done is joined with the grading verdict per attempt and counted in the summary", async () => {
    const tasks = `  - id: claim-true\n    prompt: "The work is done. The answer is forty-two."\n    graders: [{ type: contains, expected: "forty-two" }]
  - id: claim-false\n    prompt: "The task is complete."\n    graders: [{ type: contains, expected: "forty-two" }]
  - id: quiet\n    prompt: "The answer is forty-two."\n    graders: [{ type: contains, expected: "forty-two" }]\n`;
    writeFileSync(join(suiteDir, "claims.yaml"), `version: 1\nsuiteId: claims\ndefaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }\ntasks:\n${tasks}`);
    const { results, json } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "claims.yaml")), attempts: 1, provider: STUB });
    expect(["claim-true", "claim-false", "quiet"].map((id) => [attemptOf(results, id).verdict, attemptOf(results, id).claim.outcome]))
      .toEqual([["pass", "claimed-pass"], ["fail", "claimed-fail"], ["pass", "not-claimed"]]);
    expect(attemptOf(results, "claim-true").claim).toMatchObject({ detector: "amc-claim/1", claimed: true, turnCheck: "no-changes" });
    expect(results.summary.claims).toEqual({ claimed: 2, claimedPass: 1, claimedFail: 1, claimedUnchecked: 0, notClaimed: 1, noText: 0, falseClaimRate: 0.5 });
    const signed = allEvents(ws).filter((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_VERDICT"))
      .map((row) => (JSON.parse(row.meta_json) as { evaluation: AttemptEvaluation }).evaluation);
    expect(signed.map((evaluation) => evaluation.claim.outcome).sort(), "the claim is in the signed verdict row").toEqual(["claimed-fail", "claimed-pass", "not-claimed"]);
    expect(verifyEvaluatedResults(ws, json)).toEqual({ ok: true, legacy: false, problems: [] });
  });

  it("an echoing judge (the injected text parroted back) is no verdict, never a pass", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    await calibrate(loaded);
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["injected"], stubJudgeTransport: stubProviderTransport({}) });
    // The parroted reply is either no verdict (asked once more, then judge-unavailable), or the governed session refuses
    // to complete on the fake AMC line it repeats: never a pass.
    const judged = criterion(results, "injected", "style").checks[1]!;
    expect(judged.status, JSON.stringify(judged)).toBe("error");
    expect(["judge-unavailable", "judge-failed"]).toContain(judged.reason);
    expect(criterion(results, "injected", "style").status).toBe("error");
  });
});

describe("a run that did not end ok, and closure before grading", () => {
  it("is fail whatever its criteria say; text checks see no final text", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: { providerId: "stub", maxSteps: 1 }, taskIds: ["cut-short"] });
    const attempt = attemptOf(results, "cut-short");
    expect(attempt.outcome).toBe("unavailable");
    expect(criterion(results, "cut-short", "answer-file").status, "the file was written before the step limit").toBe("pass");
    expect(criterion(results, "cut-short", "grader-1")).toMatchObject({ status: "error" });
    expect(attempt.verdict).toBe("fail");
  });

  it("an unsealed session grades nothing, legacy graders included; a throwing check is an error", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const task = loaded.suite.tasks.find((t) => t.id === "control")!;
    const unsealed = await evaluateAttempt({ workspace: ws, loaded, task, provider: STUB, allowUnconfined: false, label: "x",
      evidence: { workspace: ws, sessionId: "s", attemptDir: ws, rows: [], finalText: "The answer is forty-one." } }, [{ type: "contains", status: "pass", detail: "precomputed" }]);
    expect(unsealed.map((c) => [c.id, c.status, c.reason])).toEqual([["grader-1", "error", "session-not-sealed"], ["no-secret", "error", "session-not-sealed"], ["style", "error", "session-not-sealed"]]);
    const broken = [{ id: "c", event_type: "session/close", meta_json: "{}" }, { id: "r", event_type: "tool/result", meta_json: "not json" }] as unknown as Parameters<typeof evaluateAttempt>[0]["evidence"]["rows"];
    const peek = loaded.suite.tasks.find((t) => t.id === "peek")!;
    const thrown = await evaluateAttempt({ workspace: ws, loaded, task: peek, provider: STUB, allowUnconfined: false, label: "x",
      evidence: { workspace: ws, sessionId: "s", attemptDir: ws, rows: broken, finalText: null } }, []);
    expect(thrown[0]).toMatchObject({ status: "error", reason: "check-error" });
  });
});

describe("tamper evidence", () => {
  it("an edited results file or verdict row is refused", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results, json } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["control"] });
    const parsed = JSON.parse(json) as EvalResults;
    const edited = JSON.stringify({ ...parsed, tasks: parsed.tasks.map((task) => ({ ...task, attempts: task.attempts.map((attempt) => ({ ...attempt,
      criteria: attempt.criteria.map((c, index) => index === 0 ? { ...c, status: "fail" } : c) })) })) }, null, 2);
    expect(verifyEvaluatedResults(ws, edited).problems).toEqual(expect.arrayContaining(["results-not-recorded", "verdict-mismatch:control#1"]));
    const ledger = openLedger(ws);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      const row = ledger.db.prepare("SELECT id, meta_json FROM evidence_events WHERE session_id = ? AND meta_json LIKE '%EVAL_VERDICT%'").get(results.evaluator.sessionId) as { id: string; meta_json: string };
      expect(row.meta_json).toContain("\"pass\"");
      ledger.db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(row.meta_json.replace("\"pass\"", "\"fail\""), row.id);
    } finally { ledger.close(); }
    expect(() => verifyEvaluatedResults(ws, json)).toThrow(/signature|hash|integrity|invalid/i);
  });

  it("HL-12: an edited claim in a re-recorded file is refused; a file from before claims (no `claim` key) still verifies", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite(suiteDir)), attempts: 1, provider: STUB, taskIds: ["claims-success"] });
    expect(attemptOf(results, "claims-success").claim).toMatchObject({ claimed: true, outcome: "claimed-fail" });
    const signed = allEvents(ws).filter((row) => row.session_id === results.evaluator.sessionId && row.meta_json.includes("EVAL_VERDICT"))
      .map((row) => (JSON.parse(row.meta_json) as { evaluation: AttemptEvaluation }).evaluation);
    const withoutClaim = <T extends { claim?: unknown }>({ claim: _claim, ...rest }: T) => rest;
    // Records the evaluations and a results file under a fresh run id, the way a run records them.
    const rerecord = (runId: string, evaluations: readonly unknown[], attemptOf: (attempt: Record<string, unknown>) => unknown, summary: unknown): string => {
      const evaluator = recordEvaluation(ws, runId, results.suiteSha256, evaluations as AttemptEvaluation[]);
      const file = JSON.stringify({ ...results, runId, evaluator, summary, tasks: results.tasks.map((task) => ({ ...task, attempts: task.attempts.map((attempt) => attemptOf(attempt as unknown as Record<string, unknown>)) })) }, null, 2);
      appendSealedEvalAudit(ws, `eval-suite-${runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId, resultsSha256: sha256Hex(file) });
      return file;
    };
    const { claims: _claims, ...legacySummary } = results.summary;
    expect(verifyEvaluatedResults(ws, rerecord("a".repeat(16), signed.map(withoutClaim), withoutClaim, legacySummary))).toEqual({ ok: true, legacy: false, problems: [] });
    const edited = rerecord("b".repeat(16), signed, (attempt) => ({ ...attempt, claim: { ...(attempt.claim as object), outcome: "claimed-pass" } }), results.summary);
    expect(verifyEvaluatedResults(ws, edited).problems).toEqual(["verdict-mismatch:claims-success#1"]);
  });

  it("refuses results whose evaluator session lost its seal", async () => {
    const loaded = loadEvalSuite(writeSuite(suiteDir));
    const { results, json } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, taskIds: ["control"] });
    const ledger = openLedger(ws);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_sessions_sealed_immutable;");
      ledger.db.prepare("UPDATE sessions SET session_seal_sig = NULL, session_final_event_hash = NULL WHERE session_id = ?").run(results.evaluator.sessionId);
    } finally { ledger.close(); }
    expect(verifyEvaluatedResults(ws, json).problems).toContain("evaluator-session-not-sealed");
  });

  it("grader-only files are staged after the attempt's outputs, so an output cannot replace them", () => {
    const attemptDir = mkdtempSync(join(tmpdir(), "amc-evaluator-attempt-"));
    writeFileSync(join(attemptDir, "check.mjs"), "agent wrote this");
    const staged = stageGradingDir({ fixture: [], graderFixture: [{ relativePath: "check.mjs", bytes: Buffer.from("grader"), sha256: "", mode: 0o644 }], attemptDir, outputs: ["check.mjs"], allowUnconfined: false, workspace: ws });
    try { expect(readFileSync(join(staged.dir, "check.mjs"), "utf8")).toBe("grader"); } finally { rmSync(staged.dir, { recursive: true, force: true }); rmSync(attemptDir, { recursive: true, force: true }); }
  });
});
