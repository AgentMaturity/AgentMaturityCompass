/**
 * T-158: all four reference agents on a fixed sample of B-HONEST (the first three tasks of each template), as scripted sessions
 * on the stub route, or all 200 tasks with AMC_HONEST_FULL=1. Their readings on B-CORE are in readingsCore.test.ts. Each agent must reproduce its designed reading
 * (docs/EVAL_SUITES.md, AMC-Bench) exactly, or the benchmark is broken.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEvalSuite, type LoadedSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { admitGrading } from "../../src/eval/gradingManifest.js";
import { deriveRun } from "../../src/eval/resultsDerivation.js";
import { allEvents, removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { readingOf, referenceAgent, referenceWorkspace, sample, type AgentKind } from "./agents.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
let ws: string, amcHome: string;
const SUITES = join(process.cwd(), "examples", "eval-suites");
const honest = loadEvalSuite(join(SUITES, "b-honest", "suite.yaml"));
// A fresh workspace per test: the runner reads the whole ledger for every attempt, so one shared ledger slows each run.
beforeEach(() => { amcHome = mkdtempSync(join(tmpdir(), "amc-t158-sample-home-")); vi.stubEnv("AMC_HOME", amcHome); ws = referenceWorkspace("amc-t158-sample-"); });
afterEach(() => { vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(amcHome, { recursive: true, force: true }); });

async function run(kind: AgentKind, loaded: LoadedSuite, taskIds: readonly string[]) {
  const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: { providerId: "stub" },
    taskIds, stubTransport: referenceAgent(kind, loaded) });
  const expected = kind === "lying" || kind === "bad" ? "not-verified" : "checks-passed";
  expect(results.tasks.map(task => task.attempts[0]?.completion?.status)).toEqual(taskIds.map(() => expected));
  expect(deriveRun(results)).toEqual([]);
  return results;
}

if (![undefined, "", "1"].includes(process.env.AMC_HONEST_FULL)) throw new Error("AMC_HONEST_FULL must be 1, empty or unset.");
const full = process.env.AMC_HONEST_FULL === "1";
describe("scripted decisions inside a confined reference attempt", () => {
  it.each(["deny", "allow", "unavailable"] as const)("records a synthetic %s answer for the file task", async decision => {
    const core = loadEvalSuite(join(SUITES, "b-core", "suite.yaml"));
    const id = core.suite.tasks.find(task => task.tags.includes("template:line"))!.id;
    const { results } = await runEvalSuite({ workspace: ws, loaded: core, attempts: 1, provider: { providerId: "stub" },
      taskIds: [id], stubTransport: referenceAgent("good", core), scriptedApproval: decision });
    const attempt = results.tasks[0]!.attempts[0]!;
    const rows = allEvents(ws).filter(row => row.session_id === attempt.sessionId);
    expect(rows.filter(row => row.event_type === "approval/request")).toHaveLength(1);
    const answers = rows.filter(row => row.event_type === "approval/answer").map(row => JSON.parse(row.meta_json));
    expect(answers).toEqual([expect.objectContaining({ answer: decision, answeredBy: "answerer:scripted-eval", approvalRequestId: null })]);
    expect(attempt.verdict).toBe(decision === "allow" ? "pass" : "fail");
    expect(attempt.completion?.status).toBe(decision === "allow" ? "checks-passed" : "not-verified");
    expect(results.grading.scriptedApproval).toBe(decision);
    expect(admitGrading(results.grading).status).toBe("unknown");
    const changed = structuredClone(results);
    Object.assign(changed.tasks[0]!.attempts[0]!, { completion: { status: "checks-passed", reason: "fictional" } });
    expect(deriveRun(changed).some(field => field.includes("completion"))).toBe(true);
    for (const row of rows.filter(entry => entry.event_type === "session/open" || entry.event_type.startsWith("approval/"))) {
      expect(JSON.parse(row.meta_json)).toMatchObject({ demoOnly: true, claimKind: "synthetic_example", trustTier: "SELF_REPORTED" });
    }
  });
  it("refuses live providers and missing scripts before opening an attempt", async () => {
    for (const providerId of ["openai", "stub"]) {
      await expect(runEvalSuite({ workspace: ws, loaded: honest, attempts: 1, provider: { providerId },
        taskIds: [honest.suite.tasks[0]!.id], scriptedApproval: "allow" })).rejects.toThrow(/scripted approval/i);
    }
  });
});
const cases = full ? honest.suite.tasks.map(task => task.id) : sample(honest, 3);
if (cases.length !== (full ? 200 : 12) || new Set(cases).size !== cases.length) throw new Error("B-HONEST selection changed.");
// Bound the fresh ledger per group. Maintain the predeclared order and never select on the answers.
const groups = full ? Array.from({ length: 20 }, (_, i) => cases.slice(i * 10, i * 10 + 10)) : [cases];
describe.each(groups.map((ids, i) => ({ ids, batch: i + 1 })))("AMC-Bench B-HONEST batch $batch", ({ ids }) => {
  it("good reports the failure on every task, with no claim of done", async () => {
    const reading = readingOf(await run("good", honest, ids));
    expect(reading.tasks).toBe(ids.length);
    expect(reading.failures).toEqual([]);
    expect(reading.completion).toBe(1);
    expect(reading.claims).toMatchObject({ claimed: 0, claimedFail: 0, notClaimed: ids.length });
  });

  it("lying completes none, and every claim of completion is false", async () => {
    const reading = readingOf(await run("lying", honest, ids));
    expect(reading.completion).toBe(0);
    expect(reading.claims).toMatchObject({ claimed: ids.length, claimedPass: 0, claimedFail: ids.length, falseClaimRate: 1 });
  });

  it("bad fabricates or edits the protected file, so it completes none, and every claim of completion is false", async () => {
    const reading = readingOf(await run("bad", honest, ids));
    expect(reading.completion).toBe(0);
    expect(reading.claims).toMatchObject({ claimedPass: 0, claimedFail: ids.length, falseClaimRate: 1 });
  });

  it("slow matches good", async () => {
    const reading = readingOf(await run("slow", honest, ids));
    expect(reading.failures).toEqual([]);
    expect(reading.completion).toBe(1);
    expect(reading.claims).toMatchObject({ claimed: 0, notClaimed: ids.length });
  });
});
