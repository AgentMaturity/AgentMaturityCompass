/**
 * HP-36 fourth review, written red before any fix: an unverified baseline never decides a regression; the saved attempt
 * identity is the authority at file use (command staging and the agent's file tools); absence needs the held walk.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateAttempt } from "../../src/eval/evaluator.js";
import { fileCheck } from "../../src/eval/evaluatorChecks.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { STUB, writeSuite } from "./helpers/evaluatorSuite.js";
import { baselineFromResults, compareResults, gateSchema } from "../../src/eval/suiteCompare.js";
import { stageGradingDir } from "../../src/eval/suiteGraders.js";
import { insideWorkspace } from "../../src/tools/builtin/workspacePath.js";
import { sha256Hex } from "../../src/utils/hash.js";

// Grep and glob run in a built worker, so the tool stack loads from dist at run time (as tests/searchTools.test.ts does).
const dist = (rel: string) => new URL(`../../dist/${rel}`, import.meta.url).href;
const { ToolRegistry } = await import(dist("tools/toolRegistry.js")) as typeof import("../../src/tools/toolRegistry.js");
const { ToolPipeline } = await import(dist("tools/toolPipeline.js")) as typeof import("../../src/tools/toolPipeline.js");
const { searchTools } = await import(dist("tools/builtin/searchTools.js")) as typeof import("../../src/tools/builtin/searchTools.js");
const { fsTools } = await import(dist("tools/builtin/fsTools.js")) as typeof import("../../src/tools/builtin/fsTools.js");
const { ReadBeforeEditLedger } = await import(dist("tools/builtin/readBeforeEdit.js")) as typeof import("../../src/tools/builtin/readBeforeEdit.js");

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = (): string => { const dir = mkdtempSync(join(tmpdir(), "amc-review4-")); dirs.push(dir); return dir; };
const asWindows = <T>(act: () => T): T => {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32" });
  try { return act(); } finally { Object.defineProperty(process, "platform", real); }
};

const GRADING = { schema: "amc.eval-grading/v3", evaluatorDigest: "e", graderMode: "confined-or-refused", fixtures: {}, graderFixtures: {}, checks: {}, judges: [], applied: {}, taskSelection: null };
const resultsJson = (passes: number, runId: string): string => JSON.stringify({ schema: "amc.eval-results/v1", runId, suiteId: "s", suiteSha256: "s1", fixtures: {}, grading: GRADING,
  provider: { providerId: "stub", model: null }, tasks: [{ taskId: "t", score: { attempts: 4, passes, errors: 0, passRate: passes / 4 } }],
  summary: { attempts: 4, passes, errors: 0, passRate: passes / 4, cost: { attributedUsd: null, complete: false } } }, null, 2);

describe("admission before arithmetic (blocker 1, r4-baseline-integrity)", () => {
  it("an unrecorded baseline, unrecorded results or an unrecorded source never decide a regression", () => {
    const source = resultsJson(4, "a"), current = resultsJson(0, "b");
    const baseline = JSON.stringify(baselineFromResults(source));
    const gate = gateSchema.parse({});
    const cases = [
      { runs: [source, current], baselines: [] as string[] },
      { runs: [source], baselines: [baseline] },
      { runs: [current], baselines: [baseline] }
    ];
    for (const recorded of cases) {
      const verdict = compareResults({ baselineJson: baseline, resultsJson: current, gate,
        recorded: { runs: new Set(recorded.runs.map((json) => sha256Hex(json))), baselines: new Set(recorded.baselines.map((json) => sha256Hex(json))) } });
      expect(verdict.status, JSON.stringify(recorded)).toBe("inconclusive");
      expect(verdict.regressedTasks).toEqual([]);
    }
  });
});

describe("absence needs the held walk (blocker 6, r4-boundary-reader)", () => {
  it("where a folder cannot be held, exists:false for a missing nested file is platform-unsupported, never a pass", () => {
    const dir = tmp();
    const evidence = { workspace: dir, sessionId: "s", attemptDir: dir, rows: [], finalText: null };
    const checked = asWindows(() => fileCheck({ type: "file", path: "sub/missing.txt", exists: false } as never, evidence as never));
    expect(checked).toMatchObject({ status: "error", reason: "platform-unsupported" });
  });

  it("staging there refuses a missing output instead of calling it missing", () => {
    const dir = tmp();
    const staged = asWindows(() => stageGradingDir({ fixture: [], attemptDir: dir, outputs: ["sub/out.txt"], allowUnconfined: false, workspace: dir }));
    try { expect([staged.missingOutputs, staged.refusedOutputs.length]).toEqual([[], 1]); } finally { rmSync(staged.dir, { recursive: true, force: true }); }
  });
});

describe("the saved attempt identity at file use (blocker 5)", () => {
  it("command staging enters only the attempt folder whose identity was saved", () => {
    const dir = tmp(), attempt = join(dir, "attempt");
    mkdirSync(attempt); writeFileSync(join(attempt, "out.txt"), "mine");
    const saved = statSync(attempt, { bigint: true });
    renameSync(attempt, join(dir, "moved")); mkdirSync(attempt); writeFileSync(join(attempt, "out.txt"), "OTHER");
    const staged = stageGradingDir({ fixture: [], attemptDir: attempt, attemptRoot: { dev: saved.dev, ino: saved.ino }, outputs: ["out.txt"], allowUnconfined: false, workspace: dir } as never);
    try { expect(staged.copiedOutputs).toEqual([]); } finally { rmSync(staged.dir, { recursive: true, force: true }); }
  });

  it("the agent's file tools work inside the saved attempt folder and refuse once that folder was replaced", async () => {
    const root = tmp(), attempt = join(root, "attempt");
    mkdirSync(attempt); writeFileSync(join(attempt, "a.txt"), "mine");
    const saved = statSync(attempt, { bigint: true });
    const registry = new ToolRegistry();
    for (const tool of [...fsTools({ ledger: new ReadBeforeEditLedger() }), ...searchTools()]) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: root, fileBoundary: { path: attempt, dev: String(saved.dev), ino: String(saved.ino) } } as never);
    const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "eval", arguments: args, requestedMode: "EXECUTE" });
    expect((await run("fs.read", { path: "attempt/a.txt" })).ok, "read inside").toBe(true);
    expect((await run("fs.write", { path: "attempt/b.txt", content: "x" })).ok, "write inside").toBe(true);
    const grepped = await run("grep", { pattern: "mine", path: "attempt" });
    expect(grepped.ok, `grep inside: ${grepped.output}`).toBe(true);
    renameSync(attempt, join(root, "moved")); mkdirSync(attempt); writeFileSync(join(attempt, "a.txt"), "OTHER");
    const read = await run("fs.read", { path: "attempt/a.txt" });
    expect([read.ok, read.output.includes("OTHER")], "read after the swap").toEqual([false, false]);
    expect((await run("fs.write", { path: "attempt/c.txt", content: "x" })).ok, "write after the swap").toBe(false);
    expect((await run("grep", { pattern: "OTHER", path: "attempt" })).ok, "grep after the swap").toBe(false);
  });
});

describe("the saved identity reaches a criterion's command check (added after the fix; red by mutation)", () => {
  it("a command check stages nothing from a replaced attempt folder", async () => {
    const dir = tmp(), attempt = join(dir, "attempt");
    const loaded = loadEvalSuite(writeSuite(join(dir, "suite")));
    const task = loaded.suite.tasks.find((t) => t.id === "write-answer")!;
    mkdirSync(attempt); writeFileSync(join(attempt, "answer.json"), "{\"answer\":42}");
    const saved = statSync(attempt, { bigint: true });
    renameSync(attempt, join(dir, "moved")); mkdirSync(attempt); writeFileSync(join(attempt, "answer.json"), "{\"answer\":1}");
    const criteria = await evaluateAttempt({ workspace: dir, loaded, task, provider: STUB, allowUnconfined: false, label: "x",
      evidence: { workspace: dir, sessionId: "s", attemptDir: attempt, attemptRoot: { dev: saved.dev, ino: saved.ino }, rows: [{ id: "c", event_type: "session/close", meta_json: "{}" }] as never, finalText: "x" } }, []);
    expect(criteria.find((c) => c.id === "grader-script")!.checks[0]).toMatchObject({ status: "error", reason: "output-refused" });
  });
});

describe("names (fix after merge)", () => {
  it("a child named ..notes is inside its folder", () => {
    const root = tmp();
    mkdirSync(join(root, "attempt"));
    expect(insideWorkspace(root, "attempt/..notes", join(root, "attempt")).rel).toBe("attempt/..notes");
  });
});
