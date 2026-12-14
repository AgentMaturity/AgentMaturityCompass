/**
 * Tests for the Custom Assertion Engine (AMC-75). JavaScript and Python assertion text is refused (T-098): code
 * supplied as text never runs in AMC's process or in a child that inherits its environment. With nothing registrable,
 * the parts that run no caller code (empty sets, thresholds, metrics, reports) are what is left to test.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

const spawned = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), execFileSync: vi.fn(), spawnSync: vi.fn(), exec: vi.fn() }));
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof import("node:child_process")>()), ...spawned }));

const {
  CustomAssertionEngine,
  AssertionEngineError,
  AssertionThresholdError,
} = await import("../src/eval/customAssertionEngine.js");
type AssertionSetResult = import("../src/eval/customAssertionEngine.js").AssertionSetResult;

const REFUSAL = /refused.*`script` or `tests` grader/s;

function setResult(overrides: Partial<AssertionSetResult> = {}): AssertionSetResult {
  return {
    setName: "demo",
    aggregateScore: 0.6,
    allPassed: false,
    setThresholdPassed: true,
    setThreshold: 0.5,
    results: [
      { name: "a", score: 0.8, passed: true, threshold: 0.5, weight: 0.6, weightedScore: 0.48, durationMs: 1 },
      { name: "b", score: 0.3, passed: false, threshold: 0.5, weight: 0.4, weightedScore: 0.12, durationMs: 2, error: "kaboom" },
    ],
    metrics: { a: 0.8, b: 0.3 },
    totalDurationMs: 3,
    ...overrides,
  };
}

describe("CustomAssertionEngine", () => {
  let engine: InstanceType<typeof CustomAssertionEngine>;

  beforeEach(() => {
    engine = new CustomAssertionEngine();
  });
  afterEach(() => {
    vi.clearAllMocks();
    delete (globalThis as Record<string, unknown>).__assertionTextRan;
  });

  describe("JavaScript assertion text is refused", () => {
    it("refuses the text and runs nothing in it", async () => {
      const source = "(ctx) => { globalThis.__assertionTextRan = true; return 1; }";
      expect(() => engine.registerJs("sets_global", source)).toThrow(AssertionEngineError);
      expect(() => engine.registerJs("sets_global", source)).toThrow(REFUSAL);
      expect(engine.listRegistered()).toEqual([]);
      await expect(engine.runOne("sets_global", { output: "x" })).rejects.toThrow(/not registered/);
      expect((globalThis as Record<string, unknown>).__assertionTextRan).toBeUndefined();
    });

    it("still reports a missing name or source before the refusal", () => {
      expect(() => engine.registerJs("", "(ctx) => 1")).toThrow(/non-empty string/);
      expect(() => engine.registerJs("a", "")).toThrow(/non-empty string/);
    });
  });

  describe("Python assertion text is refused", () => {
    it("refuses the text and starts no child process", async () => {
      expect(() => engine.registerPython("py", "def grade(ctx):\n    return 1.0")).toThrow(REFUSAL);
      expect(engine.listRegistered()).toEqual([]);
      await expect(engine.runOne("py", { output: "x" })).rejects.toThrow(/not registered/);
      for (const fn of Object.values(spawned)) expect(fn).not.toHaveBeenCalled();
    });

    it("still reports a missing name or source before the refusal", () => {
      expect(() => engine.registerPython("", "def grade(ctx): return 1")).toThrow(/non-empty string/);
      expect(() => engine.registerPython("a", "")).toThrow(/non-empty string/);
    });
  });

  describe("the parts that run no caller code", () => {
    it("registry queries answer for an empty registry", () => {
      expect(engine.listRegistered()).toEqual([]);
      expect(engine.getRegistered("nope")).toBeUndefined();
      expect(engine.unregister("nope")).toBe(false);
    });

    it("createSet validates its input", () => {
      expect(() => engine.createSet("", [{ name: "a", weight: 1 }])).toThrow(/Set name required/);
      expect(() => engine.createSet("test", [])).toThrow(/At least one/);
      expect(() => engine.createSet("test", [{ name: "missing", weight: 1 }])).toThrow(/not registered/);
    });

    it("runOne refuses an unregistered name", async () => {
      await expect(engine.runOne("nope", { output: "" })).rejects.toThrow(AssertionEngineError);
    });

    it("runSet and assertSet score an empty caller-built set against the set threshold", async () => {
      const empty = { setName: "empty", assertions: [] };
      const result = await engine.runSet(empty, { output: "" }, 0);
      expect(result).toMatchObject({ setName: "empty", aggregateScore: 0, allPassed: true, setThresholdPassed: true, setThreshold: 0, results: [], metrics: {} });
      await expect(engine.assertSet(empty, { output: "" })).rejects.toThrow(AssertionThresholdError);
      await expect(engine.assertSet(empty, { output: "" }, 0)).resolves.toMatchObject({ setThresholdPassed: true });
    });

    it("runSet stops at an assertion that is not registered, with weights given or all zero", async () => {
      const weighted = { setName: "w", assertions: [{ name: "a", weight: 2 }, { name: "b", weight: 1 }] };
      const zero = { setName: "z", assertions: [{ name: "a", weight: 0 }] };
      await expect(engine.runSet(weighted, { output: "" })).rejects.toThrow(/"a" not registered/);
      await expect(engine.runSet(zero, { output: "" })).rejects.toThrow(/"a" not registered/);
    });

    it("runOne still refuses code if a later change fills the registry another way", async () => {
      const registry = (engine as unknown as { registry: Map<string, unknown> }).registry;
      registry.set("js", { name: "js", runtime: "js", source: "(ctx) => { globalThis.__assertionTextRan = true; return 1; }" });
      registry.set("py", { name: "py", runtime: "python", source: "def grade(ctx): return 1" });
      await expect(engine.runOne("js", { output: "" })).rejects.toThrow(/JavaScript assertion text is refused/);
      await expect(engine.runSet({ setName: "s", assertions: [{ name: "py", weight: 1 }] }, { output: "" })).rejects.toThrow(/Python assertion text is refused/);
      expect((globalThis as Record<string, unknown>).__assertionTextRan).toBeUndefined();
      for (const fn of Object.values(spawned)) expect(fn).not.toHaveBeenCalled();
    });

    it("recordMetric and getMetrics keep named metrics", () => {
      engine.recordMetric("custom", 0.25);
      expect(engine.getMetrics()).toEqual({ custom: 0.25 });
    });

    it("renders a markdown report with errors and metrics", () => {
      const report = CustomAssertionEngine.renderReport(setResult());
      expect(report).toContain("# Assertion Set: demo");
      expect(report).toContain("Aggregate Score: **0.600**");
      expect(report).toContain("| a | 0.800 | 0.50 | 0.600 | 0.480 | ✅ | 1ms |");
      expect(report).toContain("| b ⚠️ | 0.300 |");
      expect(report).toContain("## Errors");
      expect(report).toContain("- **b**: kaboom");
      expect(report).toContain("## Named Metrics");
      expect(report).toContain("| a | 0.8000 |");
    });

    it("omits the errors and metrics sections when there are none", () => {
      const report = CustomAssertionEngine.renderReport(setResult({ results: [], metrics: {} }));
      expect(report).not.toContain("## Errors");
      expect(report).not.toContain("## Named Metrics");
    });

    it("AssertionThresholdError carries the set result and names the set", () => {
      const result = setResult({ setName: "err_check", aggregateScore: 0.1, setThresholdPassed: false });
      const error = new AssertionThresholdError(result);
      expect(error.setResult).toBe(result);
      expect(error.message).toBe('Assertion set "err_check" failed: aggregate=0.100, 1 assertion(s) below threshold');
    });
  });
});
