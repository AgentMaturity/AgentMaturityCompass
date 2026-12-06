/**
 * Playground edges not reached by gapClosure/promptStages: unknown sessions and testcases, a missing executor,
 * metric groups and the simulated judge picking the best variant, and the summary of an empty session.
 * The executor is a deterministic in-test function; no model is called.
 */
import { describe, expect, it } from "vitest";
import { Playground, PlaygroundExecutorMissingError } from "../src/agents/playground.js";

const executor = async (prompt: { name: string; userPrompt: string }) => ({
  output: prompt.name === "long" ? `Paris is the capital of France. ${prompt.userPrompt}` : "no",
  latencyMs: 5,
  tokens: 7
});

describe("Playground edges", () => {
  it("returns undefined or empty for unknown sessions and testcases and counts sessions", async () => {
    const playground = new Playground(executor);
    expect(playground.sessionCount).toBe(0);
    expect(playground.listSessions()).toEqual([]);
    expect(playground.addPrompt("missing", { name: "p", userPrompt: "x", model: "m" } as never)).toBeUndefined();
    expect(playground.addTestcase("missing", { name: "t", variables: {} } as never)).toBeUndefined();
    expect(await playground.runComparison("missing", "t")).toBeUndefined();
    expect(await playground.runAll("missing")).toEqual([]);
    expect(playground.getSummary("missing")).toBeUndefined();
    const session = playground.createSession("s1");
    expect(session.metadata).toEqual({});
    expect(playground.sessionCount).toBe(1);
    expect(playground.listSessions().map(s => s.name)).toEqual(["s1"]);
    expect(await playground.runComparison(session.sessionId, "no-such-testcase")).toBeUndefined();
  });

  it("refuses staged prompt settings outside the allowed keys", () => {
    const playground = new Playground(executor);
    const session = playground.createSession("staged");
    expect(() => playground.addStagedPrompt(session.sessionId, { workspace: "w", sessionTokenFile: "t", agent: "a", stage: "s" },
      { name: "p", userPrompt: "x", model: "m", systemPrompt: "not allowed" } as never)).toThrow("Unsupported staged prompt settings.");
    expect(playground.addStagedPrompt("missing", { workspace: "w", sessionTokenFile: "t", agent: "a", stage: "s" },
      { name: "p", userPrompt: "x", model: "m" })).toBeUndefined();
  });

  it("refuses to run without an executor instead of fabricating output", async () => {
    const playground = new Playground();
    const session = playground.createSession("no-exec");
    playground.addPrompt(session.sessionId, { name: "p", userPrompt: "{{q}}", model: "m" } as never);
    const testcase = playground.addTestcase(session.sessionId, { name: "t", variables: { q: "hi" } } as never)!;
    await expect(playground.runComparison(session.sessionId, testcase.id)).rejects.toBeInstanceOf(PlaygroundExecutorMissingError);
  });

  it("scores variants with a metric group or the judge, picks the best, and summarises", async () => {
    const playground = new Playground(executor);
    const session = playground.createSession("compare", { owner: "test" });
    const long = playground.addPrompt(session.sessionId, { name: "long", userPrompt: "Answer: {{q}}", model: "m1" } as never)!;
    playground.addPrompt(session.sessionId, { name: "short", userPrompt: "{{q}}", model: "m2" } as never);
    const testcase = playground.addTestcase(session.sessionId,
      { name: "capital", variables: { q: "What is the capital of France?" }, expectedOutput: "Paris is the capital of France." } as never)!;

    const metricRun = (await playground.runComparison(session.sessionId, testcase.id, { metricGroupId: "quality" }))!;
    expect(metricRun.variants.map(v => v.renderedPrompt)).toEqual(["Answer: What is the capital of France?", "What is the capital of France?"]);
    expect(metricRun.variants.every(v => v.metrics?.groupId === "quality" && v.estimatedTokens === 7)).toBe(true);
    const unknownGroup = (await playground.runComparison(session.sessionId, testcase.id, { metricGroupId: "no-such-group" }))!;
    expect(unknownGroup.variants.every(v => v.metrics === undefined)).toBe(true);

    const judged = await playground.runAll(session.sessionId, { runJudge: true });
    expect(judged).toHaveLength(1);
    expect(judged[0]!.variants.every(v => (v.judgeResults?.length ?? 0) === 3)).toBe(true);
    const best = judged[0]!.variants.reduce((a, b) => ((b.judgeResults![0]!.score) > (a.judgeResults![0]!.score) ? b : a));
    expect(judged[0]!.bestVariantId).toBe(best.promptId);

    const summary = playground.getSummary(session.sessionId)!;
    expect(summary).toMatchObject({ name: "compare", totalRuns: 3, totalVariants: 6 });
    expect(summary.promptScores.map(p => p.runs)).toEqual([3, 3]);
    expect(summary.bestPrompt?.promptId).toBe(summary.promptScores[0]!.promptId);
    expect(summary.promptScores.find(p => p.promptId === long.id)).toBeDefined();
  });

  it("summarises a session with no prompts and no runs", () => {
    const playground = new Playground(executor);
    const session = playground.createSession("empty");
    expect(playground.getSummary(session.sessionId)).toEqual({ sessionId: session.sessionId, name: "empty", totalRuns: 0,
      totalVariants: 0, promptScores: [], bestPrompt: undefined });
    playground.addPrompt(session.sessionId, { name: "idle", userPrompt: "x", model: "m" } as never);
    expect(playground.getSummary(session.sessionId)!.promptScores).toEqual([expect.objectContaining({ promptName: "idle", avgScore: 0, runs: 0, wins: 0 })]);
  });
});
