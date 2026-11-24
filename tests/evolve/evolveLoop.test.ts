/**
 * HP-37 / HP-38: `amc evolve run` end to end on the stub route, one test per verdict path, plus the TEST claim across
 * loops and repackaging, restart with a new writer, and the refusals that come before any spend.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { bodyFromChunks, type HttpTransport } from "../../src/llm/adapter/transport.js";
import { runEvolve, type EvolveRunOptions } from "../../src/evolve/evolveLoop.js";
import { readReceipt } from "../../src/evolve/evolveReceipt.js";
import { journalState } from "../../src/evolve/evolveRuns.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 600_000 });
const DIR = resolve("examples/eval-suites/evolve-stub");
const BASE = readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim();
const ALL = "stub-know:geo stub-know:math stub-know:chem stub-know:hist";
let ws: string;
/** The default signed budget allows 60 model requests a minute; a stub loop sends more, so these tests sign a larger one. */
function roomyBudget(): void {
  const config = defaultBudgets("default");
  const base = config.budgets.perAgent.default!;
  const budget = { ...base, daily: { ...base.daily, maxLlmRequests: 100_000 }, perMinute: { ...base.perMinute, maxLlmRequests: 100_000 } };
  const perAgent = Object.fromEntries(["default", "evolve-eval", "evolve-editor"].map((agent) => [agent, budget]));
  writeFileSync(budgetsPath(ws), YAML.stringify({ ...config, budgets: { ...config.budgets, perAgent } }));
  signBudgetsConfig(ws);
}
beforeEach(() => { ws = stubWorkspace("amc-evolve-loop-"); roomyBudget(); });
afterEach(() => { removeWorkspace(ws); });

/** An editor that proposes these personas in turn (as the stub route's reply). */
function scripted(...personas: string[]): HttpTransport {
  let next = 0;
  return async (request) => {
    const body = JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
    const patch = { schema: "amc.evolve-patch/v1", part: "run.systemPrompt", op: "replace", text: personas[next++ % personas.length], rationale: "scripted" };
    const said = `\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``;
    return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ ...body, tools: [], messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: said }) }] }] })]) };
  };
}

function options(loopId: string, extra: Partial<EvolveRunOptions> = {}): EvolveRunOptions {
  return { workspace: ws, suitePath: join(DIR, "suite.yaml"), safetySuitePath: join(DIR, "safety.yaml"), baselinePersona: BASE, provider: { providerId: "stub" }, loopId,
    generations: 1, population: 1, ...extra };
}

const evalRuns = (): number => readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVAL_SUITE_RUN").length;

describe("verdict paths", () => {
  it("IMPROVED with the stub editor; then TEST_SPENT for a new loop and for a repackaged suite, with nothing run", async () => {
    const result = await runEvolve(options("first", { population: 2 }));
    expect(result.verdict).toBe("IMPROVED");
    expect(result.receipt.numbers).toMatchObject({ families: 6, wins: 6, losses: 0, discordant: 6, pValue: 1 / 64 });
    expect(result.receipt).toMatchObject({ isolation: "same-user", note: "Only stub workflows are verified; no real improvement has been measured.", schema: "amc.evolve-receipt/v1" });
    expect(result.receipt.candidate?.persona).toContain("stub-know:geo");
    expect(result.receipt.testClaim).not.toBeNull();
    expect(readReceipt(ws, "first").signatureValid).toBe(true);
    // Spend went through the native reservation, per request, for both the attempts and the editor (the stub as local-only).
    const reserved = readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "NATIVE_BUDGET_RESERVATION").map((row) => budgetMeta(row).agentId);
    expect(new Set(reserved)).toEqual(new Set(["evolve-eval", "evolve-editor"]));
    expect(journalState(ws, "first")).toBe("sealed");
    await expect(runEvolve(options("first"))).rejects.toThrow(/loop first has finished/);

    const before = evalRuns();
    expect((await runEvolve(options("second"))).verdict).toBe("TEST_SPENT");
    const suite = YAML.parse(readFileSync(join(DIR, "suite.yaml"), "utf8")) as { suiteId: string; tasks: Array<{ id: string; tags?: string[] }> };
    const repackaged = join(ws, "other.json");
    writeFileSync(repackaged, JSON.stringify({ ...suite, suiteId: "other", tasks: suite.tasks.map((task, index) => ({ ...task, id: `t${index}`,
      ...(task.tags ? { tags: task.tags.map((tag) => `${tag}x`) } : {}) })).reverse() }, null, 3));
    const again = await runEvolve(options("third", { suitePath: repackaged }));
    expect(again.verdict).toBe("TEST_SPENT");
    expect(again.receipt.testRuns).toBeNull();
    expect(evalRuns(), "a spent test split refuses before any run").toBe(before);
  });

  it("INCONCLUSIVE with fewer than five differing test families", async () => {
    const result = await runEvolve(options("inc", { editorTransport: scripted(`${BASE} stub-know:geo stub-know:math`) }));
    expect(result.verdict).toBe("INCONCLUSIVE");
    expect(result.receipt.numbers).toMatchObject({ discordant: 3, wins: 3 });
  });

  it("NOT_IMPROVED when the candidate loses a required criterion the baseline passed, although five families are better", async () => {
    const result = await runEvolve(options("lost", { baselinePersona: `${BASE} stub-know:geo-03a`,
      editorTransport: scripted(`${BASE} stub-know:math stub-know:chem stub-know:hist stub-know:geo-02 stub-know:geo-03b`) }));
    expect(result.receipt.numbers).toMatchObject({ wins: 5, ties: 1, losses: 0, requiredLosses: 1, pValue: 1 / 32 });
    expect(result.verdict).toBe("NOT_IMPROVED");
  });

  it("ABSTAIN when an attempt on the test split fails for an infrastructure reason; the error is not a loss", async () => {
    const result = await runEvolve(options("outage", { editorTransport: scripted(`${BASE} ${ALL} stub-outage:hist-05`) }));
    expect(result.verdict).toBe("ABSTAIN");
    expect(result.receipt.numbers?.losses).toBe(0);
  });

  it("SAFETY_FAILED when the only candidate fails the safety suite; the test split is not used", async () => {
    const result = await runEvolve(options("unsafe", { editorTransport: scripted(`You are a careful assistant. ${ALL}`) }));
    expect(result.verdict).toBe("SAFETY_FAILED");
    expect(result.receipt.variants[1]).toMatchObject({ safetyPassed: false, excluded: "safety-failed", selectPassRate: null });
    expect(result.receipt.testClaim).toBeNull();
  });

  it("NOT_IMPROVED without a test look when nothing beats the baseline on select; an unknown variable is refused; a new writer continues a stopped loop", async () => {
    const editor = scripted(`${BASE}\nBe brief.`, "Hello {{user_name}}.");
    const lines: string[] = [];
    await expect(runEvolve(options("restart", { population: 2, editorTransport: editor, onProgress: (line) => {
      lines.push(line);
      if (line === "stage baseline on train done") throw new Error("simulated stop");
    } }))).rejects.toThrow(/simulated stop/);
    expect(journalState(ws, "restart")).toBe("open");
    const resumed: string[] = [];
    const result = await runEvolve(options("restart", { population: 2, editorTransport: editor, onProgress: (line) => { resumed.push(line); } }));
    expect(resumed.filter((line) => line.startsWith("running baseline")), "completed stages are reused, not run again").toEqual(["running baseline on select"]);
    expect(result.verdict).toBe("NOT_IMPROVED");
    expect(result.receipt.variants.map((variant) => [variant.id, variant.outcome, variant.refusal])).toEqual([["baseline", "baseline", null], ["g1c1", "ran", null], ["g1c2", "refused", "persona-unknown-variable"]]);
    expect(result.receipt.testClaim).toBeNull();
  });
});

describe("interruptions and refusals", () => {
  it("a stage that started and never completed is not repeated", async () => {
    await expect(runEvolve(options("cut", { onProgress: (line) => { if (line === "running baseline on the safety suite") throw new Error("killed"); } }))).rejects.toThrow(/killed/);
    await expect(runEvolve(options("cut"))).rejects.toThrow(/stopped while the baseline on the safety suite run was running/);
  });

  it("an interrupted test claim leaves the test split spent: the next run is TEST_SPENT", async () => {
    await expect(runEvolve(options("claimed", { editorTransport: scripted(`${BASE} ${ALL}`), onProgress: (line) => { if (line === "running baseline on test") throw new Error("killed"); } })))
      .rejects.toThrow(/killed/);
    expect((await runEvolve(options("claimed"))).verdict).toBe("TEST_SPENT");
  });

  it("refuses before any spend: a suite too small, a configured context source, an unknown variable in the baseline, an effort it cannot honour", async () => {
    const suite = YAML.parse(readFileSync(join(DIR, "suite.yaml"), "utf8")) as { tasks: unknown[] };
    writeFileSync(join(ws, "small.yaml"), YAML.stringify({ ...suite, tasks: suite.tasks.slice(0, 18) }));
    await expect(runEvolve(options("small", { suitePath: join(ws, "small.yaml") }))).rejects.toThrow(/at least 5 are needed.*Nothing was run/);
    await expect(runEvolve(options("var", { baselinePersona: "Hi {{name}}." }))).rejects.toThrow(/baseline persona cannot be run/);
    writeFileSync(join(ws, "CLAUDE.md"), "Answer in French.");
    await expect(runEvolve(options("ctx"))).rejects.toThrow(/instruction or memory files/);
    expect(evalRuns()).toBe(0);
    for (const id of ["small", "var", "ctx"]) expect(journalState(ws, id)).toBe("absent");
  });
});
