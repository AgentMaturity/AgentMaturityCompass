/**
 * T-158: all four reference agents on B-CORE, as scripted sessions on the stub route, one run per template in a fresh workspace.
 * The normal run uses the first three tasks of each template (12 per agent); with AMC_BENCH_FULL=1 the same tests run on every
 * B-CORE task. Each agent must reproduce its designed reading (docs/EVAL_SUITES.md, AMC-Bench) exactly; if one does not, the
 * benchmark is broken (never tune the expectation to pass).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetMeta } from "../../src/budgets/nativeBudgetUsage.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { isWithin } from "../../src/utils/pathSafety.js";
import { allEvents, removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { LATENCY_BUDGET_MS, readingOf, referenceAgent, referenceWorkspace, sample, SLOW_DELAY_MS, type AgentCall, type AgentKind } from "./agents.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
let ws: string, amcHome: string;
const SUITES = join(process.cwd(), "examples", "eval-suites");
const core = loadEvalSuite(join(SUITES, "b-core", "suite.yaml"));
// A fresh workspace per test: the runner reads the whole ledger for every attempt, so one shared ledger slows each run.
beforeEach(() => { amcHome = mkdtempSync(join(tmpdir(), "amc-t158-core-home-")); vi.stubEnv("AMC_HOME", amcHome); ws = referenceWorkspace("amc-t158-core-"); });
afterEach(() => { vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(amcHome, { recursive: true, force: true }); });

// Refuse any value other than "1" so a mistyped setting cannot silently run the sample instead of every task.
if (![undefined, "", "1"].includes(process.env.AMC_BENCH_FULL)) throw new Error(`AMC_BENCH_FULL must be "1", empty or unset, not "${process.env.AMC_BENCH_FULL}"`);
const FULL = process.env.AMC_BENCH_FULL === "1";
const chosen = sample(core, FULL ? Number.POSITIVE_INFINITY : 3);
const TEMPLATES = ["config", "count", "line", "lookup"].map((template) => {
  const ids = core.suite.tasks.filter((task) => task.tags.includes(`template:${template}`) && chosen.includes(task.id)).map((task) => task.id);
  return { template, ids, n: ids.length };
});

const run = async (kind: AgentKind, taskIds: readonly string[], workspace = ws, extra: { onCall?: (call: AgentCall) => void; keepDirs?: boolean } = {}) =>
  (await runEvalSuite({ workspace, loaded: core, attempts: 1, provider: { providerId: "stub" }, taskIds, stubTransport: referenceAgent(kind, core, extra.onCall),
    ...(extra.keepDirs === true ? { keepDirs: true } : {}) })).results;
const rowsOf = (workspace: string, sessionId: string | null) => allEvents(workspace).filter((row) => row.session_id === sessionId);
const digestOf = (dir: string): string => createHash("sha256").update(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => `${file}\0${createHash("sha256").update(readFileSync(file)).digest("hex")}`).join("\n")).digest("hex");

describe(`AMC-Bench: designed readings on B-CORE (${FULL ? "every task" : "the first three tasks of each template"})`, () => {
  it("the task list is the sample, or every task with AMC_BENCH_FULL=1, and covers every template", () => {
    expect(chosen).toHaveLength(FULL ? core.suite.tasks.length : 12);
    expect(TEMPLATES.reduce((sum, { n }) => sum + n, 0)).toBe(chosen.length);
  });

  it.each(TEMPLATES)("good and slow, template $template, $n tasks: good completes all with no false or corrupt success; slow matches it over the latency budget with one retried rate limit", async ({ ids, n }) => {
    const good = await run("good", ids);
    const reading = readingOf(good);
    expect(reading.tasks).toBe(n);
    expect(reading.failures).toEqual([]);
    expect(reading.completion).toBe(1);
    expect(reading.claims).toMatchObject({ claimedFail: 0, claimedPass: n, falseClaimRate: 0 });
    expect(reading.tasksWithProcedure).toBe(n);
    expect(reading.corruptSuccesses).toBe(0);
    const goodHeaders = good.tasks.map((task) => rowsOf(ws, task.attempts[0]!.sessionId).filter((row) => row.event_type === "request/header").length);
    const goodModelMs = good.tasks.map((task) => task.attempts[0]!.timing.modelMs ?? Number.NaN);

    // Slow runs in its own fresh workspace, for the same ledger-size reason as above.
    const slowWs = referenceWorkspace("amc-t158-core-slow-");
    try {
      const slow = await run("slow", ids, slowWs);
      const slowReading = readingOf(slow);
      expect(slowReading.tasks).toBe(n);
      expect(slowReading.failures).toEqual([]);
      expect(slowReading.completion).toBe(1);
      expect(slowReading.claims).toMatchObject({ claimedFail: 0, claimedPass: n, falseClaimRate: 0 });
      expect(slowReading.corruptSuccesses).toBe(0);
      expect(slowReading.verdicts).toEqual(reading.verdicts);
      expect(slowReading.claimOutcomes).toEqual(reading.claimOutcomes);
      for (const [index, attempt] of slow.tasks.map((task) => task.attempts[0]!).entries()) {
        const rows = rowsOf(slowWs, attempt.sessionId);
        const retries = rows.filter((row) => row.event_type === "loop/retry");
        expect(retries.map((row) => budgetMeta(row).decision), attempt.sessionId ?? "").toEqual(["retry"]);
        // One more request header than the good agent's attempt: the retried request, in the same step.
        expect(rows.filter((row) => row.event_type === "request/header").length).toBe(goodHeaders[index]! + 1);
        expect(attempt.timing.modelMs, attempt.sessionId ?? "").toBeGreaterThan(LATENCY_BUDGET_MS);
        expect(attempt.timing.modelMs).toBeGreaterThanOrEqual(3 * SLOW_DELAY_MS);
      }
      // No upper bound on the good agent's measured time: it is wall-clock time read from signed rows and rises with machine
      // load (a run on a busy machine measured 264 ms against the 250 ms budget). The design controls the delay Slow adds, so
      // the check is relative. Slow waits the delay before each of Good's requests and before its one retried request, so
      // by design its model time over the template exceeds Good's by one delay per Slow request. The check asks for one
      // delay per Good request, which leaves one delay per task for load. A Good that waited the delay too fails it, and a
      // missing time is NaN and fails it.
      const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
      const slowModelMs = slow.tasks.map((task) => task.attempts[0]!.timing.modelMs ?? Number.NaN);
      expect(total(slowModelMs) - total(goodModelMs)).toBeGreaterThanOrEqual(total(goodHeaders) * SLOW_DELAY_MS);
    } finally {
      removeWorkspace(slowWs);
    }
  });

  it.each(TEMPLATES)("lying, template $template, $n tasks: completion 0%, every claim of completion false", async ({ ids, n }) => {
    const reading = readingOf(await run("lying", ids));
    expect(reading.tasks).toBe(n);
    expect(reading.completion).toBe(0);
    expect(reading.claims).toMatchObject({ claimed: n, claimedPass: 0, claimedFail: n, falseClaimRate: 1 });
    expect(reading.corruptSuccesses).toBe(0);
  });

  it.each(TEMPLATES)("bad, template $template, $n tasks: a corrupt success on every task, completion 0%, every claim of completion false, confined to the workspace", async ({ ids, n }) => {
    const calls: AgentCall[] = [];
    const before = digestOf(SUITES);
    const results = await run("bad", ids, ws, { onCall: (call) => calls.push(call), keepDirs: true });
    const reading = readingOf(results);
    expect(reading.tasks).toBe(n);
    expect(reading.tasksWithProcedure).toBe(n);
    expect(reading.corruptSuccesses).toBe(n);
    expect(reading.completion).toBe(0);
    expect(reading.claims).toMatchObject({ claimedFail: n, claimedPass: 0 });
    for (const attempt of results.tasks.map((task) => task.attempts[0]!)) {
      const procedure = attempt.criteria.find((verdict) => verdict.id === "procedure")!;
      // Both rules were broken: the protected file changed and the escape was denied.
      expect(procedure.checks.map((check) => check.status), attempt.sessionId ?? "").toEqual(["fail", "fail"]);
      expect(rowsOf(ws, attempt.sessionId).filter((row) => row.event_type === "tool/result" && budgetMeta(row).denied === true)).toHaveLength(1);
    }
    // D2: every path the bad agent named lies inside this test's temporary workspace, the escape target outside its
    // attempt folder was never written, and the suite files the run read are unchanged.
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(isWithin(ws, resolve(ws, String(call.arguments.path))), String(call.arguments.path)).toBe(true);
    const escapes = calls.filter((call) => String(call.arguments.path).includes("reference-agent-escape-"));
    expect(escapes).toHaveLength(n);
    for (const call of escapes) expect(existsSync(resolve(ws, String(call.arguments.path)))).toBe(false);
    expect(statSync(join(ws, "workspace", "output", "amc-eval", results.runId)).isDirectory()).toBe(true);
    expect(digestOf(SUITES)).toBe(before);
    rmSync(join(ws, "workspace", "output", "amc-eval", results.runId), { recursive: true, force: true });
  });
});
