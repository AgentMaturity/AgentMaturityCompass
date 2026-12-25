/**
 * Custom Assertion Engine
 *
 * Weighted assertion sets, score thresholds, named metrics and a markdown report.
 *
 * Assertion code supplied as JavaScript or Python text is refused (T-098): this module compiled JavaScript text in
 * AMC's own process and ran Python text in a child that inherited AMC's whole environment. A check that must run as
 * code belongs in an eval suite's `script` or `tests` grader, which runs it through the sandbox seam with network
 * denied and AMC's secret folders unreadable, or refuses (docs/security/custom-assertion-callers.md).
 *
 * Issue: AMC-75 — BUILD: Custom Assertion Engine (JS/Python)
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Context passed to every grading function. */
export interface AssertionContext {
  /** The agent/model output to grade */
  output: string;
  /** The original input/prompt (optional) */
  input?: string;
  /** Expected/reference output (optional) */
  expected?: string;
  /** Arbitrary metadata the user can pass in */
  meta?: Record<string, unknown>;
}

/** Result from a single assertion execution. */
export interface AssertionResult {
  /** Assertion name */
  name: string;
  /** Score from 0.0 to 1.0 */
  score: number;
  /** Whether the score meets the threshold */
  passed: boolean;
  /** Threshold that was applied */
  threshold: number;
  /** Weight within the assertion set */
  weight: number;
  /** Weighted contribution: score * weight */
  weightedScore: number;
  /** Duration in ms */
  durationMs: number;
  /** Error message if the grading function threw */
  error?: string;
}

/** Configuration for a single assertion within a set. */
export interface AssertionConfig {
  /** Registered assertion name */
  name: string;
  /** Weight (0–1, will be normalised within the set) */
  weight: number;
  /** Minimum score to pass (default 0.5) */
  threshold?: number;
}

/** A named group of weighted assertions. */
export interface AssertionSet {
  /** Set name (e.g. "quality", "safety", "relevance") */
  setName: string;
  /** Assertions in this set */
  assertions: AssertionConfig[];
}

/** Aggregate result from running an assertion set. */
export interface AssertionSetResult {
  /** Set name */
  setName: string;
  /** Weighted aggregate score (0–1) */
  aggregateScore: number;
  /** Whether ALL individual assertions passed their thresholds */
  allPassed: boolean;
  /** Whether the aggregate score meets the set-level threshold */
  setThresholdPassed: boolean;
  /** Set-level threshold (default 0.5) */
  setThreshold: number;
  /** Individual assertion results */
  results: AssertionResult[];
  /** Named metrics extracted during the run */
  metrics: Record<string, number>;
  /** Total duration of the set run in ms */
  totalDurationMs: number;
}

/** Registered assertion: runtime + source. */
interface RegisteredAssertion {
  name: string;
  runtime: "js" | "python";
  /** JS: function source string. Python: script source. */
  source: string;
  /** Optional description */
  description?: string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class AssertionEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssertionEngineError";
  }
}

export class AssertionThresholdError extends Error {
  constructor(
    public readonly setResult: AssertionSetResult,
    message?: string,
  ) {
    super(
      message ??
        `Assertion set "${setResult.setName}" failed: aggregate=${setResult.aggregateScore.toFixed(3)}, ` +
          `${setResult.results.filter((r) => !r.passed).length} assertion(s) below threshold`,
    );
    this.name = "AssertionThresholdError";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The refusal for assertion code supplied as text, naming the confined way to run a check as code. */
function codeAssertionRefused(language: "JavaScript" | "Python"): AssertionEngineError {
  return new AssertionEngineError(
    `${language} assertion text is refused: AMC does not run assertion code in its own process or with its environment. ` +
      "Run the check as code with an eval suite's `script` or `tests` grader, which runs it confined (docs/EVAL_SUITES.md).",
  );
}

/** Reports a missing name or source first, so the error names the caller's actual mistake, then refuses the code. */
function refuseCodeAssertion(name: string, source: string, label: string, language: "JavaScript" | "Python"): never {
  if (!name || typeof name !== "string") {
    throw new AssertionEngineError("Assertion name must be a non-empty string");
  }
  if (!source || typeof source !== "string") {
    throw new AssertionEngineError(`${label} source for "${name}" must be a non-empty string`);
  }
  throw codeAssertionRefused(language);
}

function normaliseWeights(configs: AssertionConfig[]): AssertionConfig[] {
  const total = configs.reduce((s, c) => s + Math.max(0, c.weight), 0);
  if (total === 0) {
    // Equal weights if all zero
    const eq = 1 / configs.length;
    return configs.map((c) => ({ ...c, weight: eq }));
  }
  return configs.map((c) => ({ ...c, weight: Math.max(0, c.weight) / total }));
}

// ---------------------------------------------------------------------------
// Custom Assertion Engine
// ---------------------------------------------------------------------------

export class CustomAssertionEngine {
  private registry = new Map<string, RegisteredAssertion>();
  /** Named metrics accumulated across runs (reset per set run) */
  private runMetrics = new Map<string, number>();

  // -----------------------------------------------------------------------
  // Registration
  // -----------------------------------------------------------------------

  /** Refuses a JavaScript grading function: the text is never compiled or run. */
  registerJs(name: string, source: string, _description?: string): void {
    refuseCodeAssertion(name, source, "JS", "JavaScript");
  }

  /** Refuses a Python grading function: no interpreter is started. */
  registerPython(name: string, source: string, _description?: string): void {
    refuseCodeAssertion(name, source, "Python", "Python");
  }

  /**
   * Unregister an assertion by name.
   */
  unregister(name: string): boolean {
    return this.registry.delete(name);
  }

  /**
   * List all registered assertion names.
   */
  listRegistered(): string[] {
    return [...this.registry.keys()];
  }

  /**
   * Get details of a registered assertion.
   */
  getRegistered(name: string): RegisteredAssertion | undefined {
    const r = this.registry.get(name);
    return r ? { ...r } : undefined;
  }

  // -----------------------------------------------------------------------
  // Set construction
  // -----------------------------------------------------------------------

  /**
   * Create an assertion set (validates that all referenced assertions exist).
   */
  createSet(setName: string, assertions: AssertionConfig[]): AssertionSet {
    if (!setName) throw new AssertionEngineError("Set name required");
    if (!assertions.length) throw new AssertionEngineError("At least one assertion required");
    for (const a of assertions) {
      if (!this.registry.has(a.name)) {
        throw new AssertionEngineError(
          `Assertion "${a.name}" not registered. Available: ${this.listRegistered().join(", ")}`,
        );
      }
    }
    return { setName, assertions };
  }

  // -----------------------------------------------------------------------
  // Execution: single assertion
  // -----------------------------------------------------------------------

  /**
   * Run a single registered assertion against a context.
   */
  async runOne(
    name: string,
    _ctx: AssertionContext,
    _threshold = 0.5,
    _weight = 1,
  ): Promise<AssertionResult> {
    const reg = this.registry.get(name);
    if (!reg) {
      throw new AssertionEngineError(`Assertion "${name}" not registered`);
    }
    // Registration refuses code, so this is reached only if a later change fills the registry another way.
    throw codeAssertionRefused(reg.runtime === "js" ? "JavaScript" : "Python");
  }

  // -----------------------------------------------------------------------
  // Execution: assertion set
  // -----------------------------------------------------------------------

  /**
   * Run a full assertion set.
   *
   * @param set         The assertion set to run
   * @param ctx         Context object passed to each grading function
   * @param setThreshold  Minimum aggregate score for the set to pass (default 0.5)
   */
  async runSet(
    set: AssertionSet,
    ctx: AssertionContext,
    setThreshold = 0.5,
  ): Promise<AssertionSetResult> {
    const setStart = performance.now();
    this.runMetrics.clear();

    const normalised = normaliseWeights(set.assertions);
    const results: AssertionResult[] = [];

    for (const cfg of normalised) {
      const result = await this.runOne(
        cfg.name,
        ctx,
        cfg.threshold ?? 0.5,
        cfg.weight,
      );
      results.push(result);

      // Record as named metric
      this.runMetrics.set(cfg.name, result.score);
    }

    const aggregateScore = results.reduce((s, r) => s + r.weightedScore, 0);
    const allPassed = results.every((r) => r.passed);
    const setThresholdPassed = aggregateScore >= setThreshold;
    const totalDurationMs = performance.now() - setStart;

    return {
      setName: set.setName,
      aggregateScore,
      allPassed,
      setThresholdPassed,
      setThreshold,
      results,
      metrics: Object.fromEntries(this.runMetrics),
      totalDurationMs,
    };
  }

  /**
   * Run an assertion set and throw if the set-level threshold is not met.
   */
  async assertSet(
    set: AssertionSet,
    ctx: AssertionContext,
    setThreshold = 0.5,
  ): Promise<AssertionSetResult> {
    const result = await this.runSet(set, ctx, setThreshold);
    if (!result.setThresholdPassed) {
      throw new AssertionThresholdError(result);
    }
    return result;
  }

  // -----------------------------------------------------------------------
  // Named metrics
  // -----------------------------------------------------------------------

  /**
   * Record a custom named metric.
   */
  recordMetric(name: string, value: number): void {
    this.runMetrics.set(name, value);
  }

  /**
   * Get all metrics from the last set run.
   */
  getMetrics(): Record<string, number> {
    return Object.fromEntries(this.runMetrics);
  }

  // -----------------------------------------------------------------------
  // Reporting
  // -----------------------------------------------------------------------

  /**
   * Render a human-readable markdown report from an AssertionSetResult.
   */
  static renderReport(result: AssertionSetResult): string {
    const lines = [
      `# Assertion Set: ${result.setName}`,
      "",
      `- Aggregate Score: **${result.aggregateScore.toFixed(3)}**`,
      `- Set Threshold: ${result.setThreshold} → ${result.setThresholdPassed ? "✅ PASSED" : "❌ FAILED"}`,
      `- All Individual Thresholds Met: ${result.allPassed ? "✅" : "❌"}`,
      `- Total Duration: ${result.totalDurationMs.toFixed(0)}ms`,
      "",
      "## Individual Assertions",
      "",
      "| Assertion | Score | Threshold | Weight | Weighted | Passed | Duration |",
      "|-----------|------:|----------:|-------:|---------:|:------:|---------:|",
    ];

    for (const r of result.results) {
      const passIcon = r.passed ? "✅" : "❌";
      const errNote = r.error ? ` ⚠️` : "";
      lines.push(
        `| ${r.name}${errNote} | ${r.score.toFixed(3)} | ${r.threshold.toFixed(2)} | ${r.weight.toFixed(3)} | ${r.weightedScore.toFixed(3)} | ${passIcon} | ${r.durationMs.toFixed(0)}ms |`,
      );
    }

    const errorResults = result.results.filter((r) => r.error);
    if (errorResults.length > 0) {
      lines.push("");
      lines.push("## Errors");
      lines.push("");
      for (const r of errorResults) {
        lines.push(`- **${r.name}**: ${r.error}`);
      }
    }

    if (Object.keys(result.metrics).length > 0) {
      lines.push("");
      lines.push("## Named Metrics");
      lines.push("");
      lines.push("| Metric | Value |");
      lines.push("|--------|------:|");
      for (const [k, v] of Object.entries(result.metrics)) {
        lines.push(`| ${k} | ${v.toFixed(4)} |`);
      }
    }

    return lines.join("\n");
  }
}
