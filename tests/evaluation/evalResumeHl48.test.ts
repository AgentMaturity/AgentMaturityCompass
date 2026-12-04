/** HL-48: a run that can be resumed. Interruptions are driven by a stub transport's quota reply and by a thrown progress callback. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { verifyEvaluatedResults } from "../../src/eval/evaluatorRecord.js";
import { EvalRunInterrupted, runKey, settleSessionId } from "../../src/eval/resumableRun.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite, runKeyInputs } from "../../src/eval/suiteRunner.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { errorResponse } from "../helpers/llmStubUpstream.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-resume-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-resume-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-resume-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

function writeSuite(): string {
  writeFileSync(join(suiteDir, "suite.yaml"), `version: 1
suiteId: resume-suite
defaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }
tasks:
  - id: reply
    prompt: "The answer is forty-one."
    graders: [{ type: contains, expected: "forty" }]
`);
  return join(suiteDir, "suite.yaml");
}

const quotaReply = () => errorResponse(429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } });
/** The stub's echo for the first `ok` requests, then a quota reply for every later one. */
function quotaAfter(ok: number): HttpTransport {
  const stub = stubProviderTransport();
  let sent = 0;
  return async (request) => (sent++ < ok ? stub(request) : quotaReply());
}
const runsDir = () => join(ws, ".amc", "eval", "runs");
const auditTypes = () => allEvents(ws).filter((row) => row.event_type === "audit").map((row) => String((JSON.parse(row.meta_json) as { auditType?: unknown }).auditType));
const options = (extra: Record<string, unknown> = {}) => ({ workspace: ws, loaded: loadEvalSuite(writeSuite()), attempts: 3, provider: STUB, resume: true, ...extra });

describe("HL-48: the run key", () => {
  it("changes with each input that decides the attempts, and not with the order of the task selection", () => {
    const loaded = loadEvalSuite(writeSuite());
    const base = { workspace: ws, loaded, attempts: 2, provider: { providerId: "stub", model: "m", maxSteps: 4 } };
    const key = (extra: Record<string, unknown>) => runKey(runKeyInputs({ ...base, ...extra } as Parameters<typeof runKeyInputs>[0], loaded.suite.tasks));
    const first = key({});
    expect(key({})).toBe(first);
    const variants: Array<Record<string, unknown>> = [
      { provider: { providerId: "openai", model: "m", maxSteps: 4 } }, { provider: { providerId: "stub", model: "n", maxSteps: 4 } },
      { provider: { providerId: "stub", model: "m", maxSteps: 5 } }, { provider: { providerId: "stub", model: "m", maxSteps: 4, baseUrl: "http://127.0.0.1:4401" } },
      { attempts: 3 }, { agentId: "other" }, { allowUnconfinedGraders: true }, { taskIds: ["reply"] }, { persona: "Be terse." },
      { judgeProvider: { providerId: "anthropic", model: "j" } }
    ];
    const keys = variants.map(key);
    expect(new Set([first, ...keys]).size).toBe(variants.length + 1);
    const inputs = runKeyInputs(base as Parameters<typeof runKeyInputs>[0], loaded.suite.tasks);
    for (const field of ["suiteSha256", "fixtures", "graderFixtures", "evaluatorDigest"]) {
      expect(runKey({ ...inputs, [field]: "changed" }), field).not.toBe(first);
    }
    expect(runKey(runKeyInputs({ ...base, taskIds: ["a", "b"] } as never, loaded.suite.tasks))).toBe(runKey(runKeyInputs({ ...base, taskIds: ["b", "a"] } as never, loaded.suite.tasks)));
  });
});

describe("HL-48: interruption and resume", () => {
  it("stops on the first provider-side failure with no results, evaluator session or run row, and a rerun finishes reusing the settled attempt", async () => {
    const stopped = await runEvalSuite(options({ stubTransport: quotaAfter(1) })).then(() => null, (error: unknown) => error);
    expect(stopped).toBeInstanceOf(EvalRunInterrupted);
    const interrupted = stopped as EvalRunInterrupted;
    expect([interrupted.failureCode, interrupted.taskId, interrupted.attempt]).toEqual(["QUOTA", "reply", 2]);
    expect(auditTypes()).not.toContain("EVAL_SUITE_RUN");
    expect(auditTypes()).not.toContain("EVAL_EVALUATION");
    const keyDir = join(runsDir(), interrupted.key);
    expect(existsSync(join(keyDir, "results.json"))).toBe(false);
    expect(readdirSync(join(keyDir, "attempts"))).toHaveLength(1);
    const deadSessions = new Set(allEvents(ws).filter((row) => row.event_type === "request/failure").map((row) => row.session_id));
    expect(deadSessions.size).toBe(1);

    const { results, json } = await runEvalSuite(options());
    expect(results.runId).toBe(interrupted.runId);
    const attempts = results.tasks[0]!.attempts;
    expect(attempts.map((attempt) => attempt.verdict)).toEqual(["pass", "pass", "pass"]);
    // Attempt 2 ran again under the same stamp; its rows are its own session's, not the dead one's.
    expect(deadSessions.has(attempts[1]!.sessionId!)).toBe(false);
    expect(attempts[1]!.failureCode).toBeNull();
    // Its harness record is read from its own session's rows alone (two sessions' harness rows give null digests).
    expect(attempts[1]!.harnessDigest).not.toBeNull();
    expect(attempts[1]!.variantDigest).toBe(attempts[0]!.variantDigest);
    expect(verifyEvaluatedResults(ws, json)).toEqual({ ok: true, legacy: false, problems: [] });
    expect(readFileSync(join(keyDir, "results.json"), "utf8")).toBe(json);
    // Attempt 1 was not run again: one agent session per attempt beside the dead one.
    const agentSessions = new Set(allEvents(ws).filter((row) => row.event_type === "turn/start").map((row) => row.session_id));
    expect(agentSessions.size).toBe(4);
  });

  it("a thrown progress callback interrupts; the rerun reuses what settled", async () => {
    const stop = (line: string) => { if (line.endsWith("#2 running")) throw new Error("progress callback stopped the run"); };
    await expect(runEvalSuite(options({ onProgress: stop }))).rejects.toThrow("progress callback stopped the run");
    const first = allEvents(ws).filter((row) => row.event_type === "turn/start").map((row) => row.session_id);
    expect(first).toHaveLength(1);
    const { results } = await runEvalSuite(options());
    expect(results.tasks[0]!.attempts[0]!.sessionId).toBe(first[0]);
  });

  it("a completed key is refused and names --fresh; --fresh keeps the old folder under the old run id and starts a new run", async () => {
    const { results } = await runEvalSuite(options({ attempts: 1 }));
    await expect(runEvalSuite(options({ attempts: 1 }))).rejects.toThrow(/already completed; add --fresh/);
    const again = await runEvalSuite(options({ attempts: 1, fresh: true }));
    expect(again.results.runId).not.toBe(results.runId);
    const names = readdirSync(runsDir());
    expect(names.some((name) => name.endsWith(`.${results.runId}`))).toBe(true);
    expect(names.filter((name) => !name.includes("."))).toHaveLength(1);
  });

  it("without resume nothing is kept and a second identical run is not refused (as amc evolve runs)", async () => {
    await runEvalSuite(options({ attempts: 1, resume: false }));
    await runEvalSuite(options({ attempts: 1, resume: false }));
    expect(existsSync(runsDir())).toBe(false);
  });
});

describe("HL-48: an attempt is reused only when its sealed row, record digest and sealed agent session all check and it is done", () => {
  async function interruptedAtTwo(): Promise<{ key: string; runId: string; file: (n: number) => string; settled: string }> {
    const stopped = await runEvalSuite(options({ stubTransport: quotaAfter(1) })).then(() => { throw new Error("expected an interruption"); }, (error: unknown) => error as EvalRunInterrupted);
    const keyDir = join(runsDir(), stopped.key);
    const settled = readdirSync(join(keyDir, "attempts"))[0]!;
    const file = (n: number) => join(keyDir, "attempts", `${sha256Hex(`reply\0${n}`).slice(0, 16)}.json`);
    return { key: stopped.key, runId: stopped.runId, file, settled: join(keyDir, "attempts", settled) };
  }
  const turnStarts = () => allEvents(ws).filter((row) => row.event_type === "turn/start").length;

  it("an edited record is run again", async () => {
    const { file } = await interruptedAtTwo();
    const record = JSON.parse(readFileSync(file(1), "utf8")) as { record: { verdict: string } };
    writeFileSync(file(1), JSON.stringify({ ...record, record: { ...record.record, verdict: "fail" } }));
    const before = turnStarts();
    const { results } = await runEvalSuite(options());
    expect(turnStarts() - before).toBe(3);
    expect(results.tasks[0]!.attempts[0]!.verdict).toBe("pass");
  });

  it("a record without its own sealed row is run again", async () => {
    const { file } = await interruptedAtTwo();
    writeFileSync(file(2), readFileSync(file(1)));
    const before = turnStarts();
    await runEvalSuite(options());
    expect(turnStarts() - before).toBe(2);
  });

  it("a record whose agent session is not sealed, or that is not done, is run again even with a valid sealed row", async () => {
    const { runId, file } = await interruptedAtTwo();
    const one = JSON.parse(readFileSync(file(1), "utf8")) as { record: Record<string, unknown> };
    const forge = (attempt: number, record: Record<string, unknown>) => {
      const bytes = JSON.stringify({ ...one, record });
      writeFileSync(file(attempt), bytes);
      appendSealedEvalAudit(ws, settleSessionId(runId, "reply", attempt, sha256Hex(bytes)), "x", { trustTier: "OBSERVED", auditType: "EVAL_ATTEMPT_SETTLED", runId, taskId: "reply", attempt, recordSha256: sha256Hex(bytes) });
    };
    forge(2, { ...one.record, attempt: 2, sessionId: "no-such-session" });
    forge(3, { ...one.record, attempt: 3, outcome: "unavailable", failureCode: "QUOTA" });
    const before = turnStarts();
    const { results } = await runEvalSuite(options());
    expect(turnStarts() - before).toBe(2);
    expect(results.tasks[0]!.attempts.map((attempt) => attempt.failureCode)).toEqual([null, null, null]);
  });
});

describe("HL-48: amc eval suite run", () => {
  it("prints the resume command and exits 3 on a provider-side failure, and writes no --out file", async () => {
    const server = createServer((request, response) => {
      request.resume();
      request.on("end", () => { response.writeHead(429, { "content-type": "application/json" }); response.end(JSON.stringify({ error: { type: "rate_limit_error", message: "insufficient_quota: credit balance too low" } })); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("AMC_HL48_FIXTURE_KEY", "disposable-not-a-provider-key");
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    const out = join(ws, "results.json");
    try {
      const program = new Command(); program.command("eval"); registerEvalSuiteCommands(program);
      await program.parseAsync(["eval", "suite", "run", writeSuite(), "--provider", "anthropic", "--model", "claude-fixture", "--base-url", `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        "--credential", "AMC_HL48_FIXTURE_KEY", "--out", out], { from: "user" });
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
    expect(process.exitCode, logs.join("\n")).toBe(3);
    expect(existsSync(out)).toBe(false);
    const shown = logs.join("\n");
    expect(shown).toContain("QUOTA");
    expect(shown).toContain("to resume, run the same command again: amc eval suite run");
  });
});

// Director fix: run.json and the store paths are workspace files, read as untrusted.
describe("HL-48: the run store refuses a planted run record or link", () => {
  const keyDir = () => {
    const loaded = loadEvalSuite(writeSuite());
    return join(runsDir(), runKey(runKeyInputs({ workspace: ws, loaded, attempts: 3, provider: STUB } as Parameters<typeof runKeyInputs>[0], loaded.suite.tasks)));
  };
  const plant = (content: string) => { const dir = keyDir(); mkdirSync(join(dir, "attempts"), { recursive: true }); writeFileSync(join(dir, "run.json"), content); return dir; };
  const outside = () => readdirSync(join(ws, ".amc", "eval")).filter((name) => name !== "runs" && name !== "inputs");
  const bad: Array<[string, () => string]> = [
    ["a runId that climbs out", () => plant(JSON.stringify({ runId: "../../x", createdAt: 1 }))],
    ["a numeric runId", () => plant(JSON.stringify({ runId: 7, createdAt: 1 }))],
    ["a string createdAt", () => plant(JSON.stringify({ runId: "0123456789abcdef", createdAt: "now" }))],
    ["a 2 MB run.json", () => plant(JSON.stringify({ runId: "0123456789abcdef", createdAt: 1, pad: "x".repeat(2 * 1024 * 1024) }))],
    ["run.json as a link", () => { const dir = keyDir(); mkdirSync(dir, { recursive: true }); const target = join(suiteDir, "elsewhere.json"); writeFileSync(target, JSON.stringify({ runId: "0123456789abcdef", createdAt: 1 })); symlinkSync(target, join(dir, "run.json")); return dir; }],
    ["the run folder as a link", () => { const dir = keyDir(); mkdirSync(runsDir(), { recursive: true }); mkdirSync(join(suiteDir, "planted"), { recursive: true }); symlinkSync(join(suiteDir, "planted"), dir); return dir; }]
  ];

  it.each(bad)("%s is refused, naming the file and --fresh (a link: naming the link), and nothing is moved", async (what, make) => {
    const dir = make();
    await expect(runEvalSuite(options())).rejects.toThrow(what.includes("folder") ? /is a symbolic link/ : /run\.json is not a valid eval run record .*add --fresh/);
    expect(existsSync(dir) || lstatSync(dir).isSymbolicLink()).toBe(true);
    expect(readdirSync(runsDir())).toEqual([basename(dir)]);
    expect(outside()).toEqual([]);
  });

  it.each(bad.filter(([what]) => !what.includes("folder")))("--fresh with %s keeps it aside under a name made now, inside the runs folder", async (_what, make) => {
    const dir = make();
    const { results } = await runEvalSuite(options({ attempts: 3, fresh: true }));
    const names = readdirSync(runsDir());
    expect(names).toHaveLength(2);
    const kept = names.find((name) => name !== basename(dir))!;
    expect(kept).toMatch(new RegExp(`^${basename(dir)}\\.[0-9a-f]{16}$`));
    expect(kept.endsWith(results.runId)).toBe(false);
    expect(outside()).toEqual([]);
  });

  it("--fresh does not follow a linked run folder", async () => {
    bad.find(([what]) => what.includes("folder"))![1]();
    await expect(runEvalSuite(options({ fresh: true }))).rejects.toThrow(/link/);
  });

  it("run.json is not bound to a sealed row: edited to another valid runId, every settled attempt fails its check and runs again", async () => {
    const stopped = await runEvalSuite(options({ stubTransport: quotaAfter(1) })).then(() => { throw new Error("expected an interruption"); }, (error: unknown) => error as EvalRunInterrupted);
    const path = join(runsDir(), stopped.key, "run.json");
    writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), runId: "0123456789abcdef" }));
    const before = allEvents(ws).filter((row) => row.event_type === "turn/start").length;
    const { results } = await runEvalSuite(options());
    expect(results.runId).toBe("0123456789abcdef");
    expect(allEvents(ws).filter((row) => row.event_type === "turn/start").length - before).toBe(3);
  });
});

describe("HL-48: the agent's own timeout and a lost results file", () => {
  it("a task timeout during a slow request is not a provider failure: fail, no stop", async () => {
    writeFileSync(join(suiteDir, "suite.yaml"), `version: 1
suiteId: timeout-suite
defaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 1000 }
tasks:
  - id: slow
    prompt: "Take your time."
    graders: [{ type: contains, expected: "forty" }]
`);
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(join(suiteDir, "suite.yaml")), attempts: 1, provider: STUB, resume: true,
      stubTransport: stubProviderTransport({ thinkMs: 5000 }) });
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(attempt.outcome).toBe("unavailable");
    expect(attempt.failureCode === null || !["TIMEOUT", "TRANSPORT"].includes(attempt.failureCode)).toBe(true);
    expect(attempt.verdict).toBe("fail");
  });

  it("a completed run whose results.json was lost is still refused as completed, naming --fresh (decided from the sealed run row)", async () => {
    const { results } = await runEvalSuite(options({ attempts: 1 }));
    const keyDir = readdirSync(runsDir()).map((name) => join(runsDir(), name))[0]!;
    rmSync(join(keyDir, "results.json"));
    await expect(runEvalSuite(options({ attempts: 1 }))).rejects.toThrow(new RegExp(`run ${results.runId}\\) already completed; add --fresh`));
  });
});
