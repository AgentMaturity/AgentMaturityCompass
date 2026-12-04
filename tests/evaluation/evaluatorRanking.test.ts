/** HP-36: rankVariants, its comparability refusal, and a property test over random variant sets. */
import { describe, expect, it } from "vitest";
import type { GradingManifest } from "../../src/eval/gradingManifest.js";
import { rankVariants, type RankableResults, type RankedVariant, type RankOutcome } from "../../src/eval/variantRanking.js";

const GRADING: GradingManifest = { schema: "amc.eval-grading/v3", evaluatorDigest: "e", graderMode: "confined-or-refused", fixtures: {}, graderFixtures: {}, checks: { t: "c" }, judges: [], applied: {}, taskSelection: null };
type Attempt = { verdict: string; required: string[]; optional?: string[]; model: number | null; tool?: number };
const results = (attempts: Attempt[], extra: Partial<RankableResults> = {}): RankableResults => ({
  suiteSha256: "s1", fixtures: {}, taskSelection: null, attemptsPerTask: attempts.length, grading: GRADING,
  tasks: [{ taskId: "t", attempts: attempts.map((a) => ({ verdict: a.verdict,
    criteria: [...a.required.map((status) => ({ required: true, status })), ...(a.optional ?? []).map((status) => ({ required: false, status }))],
    timing: { wallMs: 1, modelMs: a.model, toolMs: a.tool ?? 0, approvalWaitMs: 99_999, unknown: [] } })) }], ...extra });
const ranked = (outcome: RankOutcome): readonly RankedVariant[] => {
  if (outcome.status !== "ranked") throw new Error(JSON.stringify(outcome.differences));
  return outcome.ranking;
};
const pass = (model: number | null, extra: Partial<Attempt> = {}): Attempt => ({ verdict: "pass", required: ["pass"], model, ...extra });

describe("rankVariants", () => {
  it("never lets a faster variant with a failed required criterion outrank a slower one that passed", () => {
    const ranking = ranked(rankVariants([{ id: "fast", results: results([{ verdict: "fail", required: ["pass", "fail"], model: 1 }]) },
      { id: "slow", results: results([{ verdict: "pass", required: ["pass", "pass"], model: 100_000 }]) }]));
    expect(ranking.map((variant) => [variant.id, variant.rank, variant.tie])).toEqual([["slow", 1, null], ["fast", 2, null]]);
  });

  it("orders by attempts passed, then required, then optional criteria, and only then by model+tool time", () => {
    const ranking = ranked(rankVariants([{ id: "a", results: results([pass(10, { optional: ["fail"] })]) },
      { id: "b", results: results([pass(5_000, { optional: ["pass"] })]) }, { id: "c", results: results([pass(1_000, { optional: ["pass"], tool: 500 })]) }]));
    expect(ranking.map((variant) => variant.id)).toEqual(["c", "b", "a"]);
    expect(ranking.find((variant) => variant.id === "c")?.timeMs).toBe(1_500);
  });

  it("ties within max(50 ms, 5%) share a rank; unknown or invalid time ranks below every known one and never wins a tiebreak", () => {
    const ranking = ranked(rankVariants([{ id: "x", results: results([pass(1_000)]) }, { id: "y", results: results([pass(1_040)]) },
      { id: "z", results: results([pass(null)]) }, { id: "w", results: results([pass(2_000)]) }, { id: "n", results: results([pass(-5)]) }]));
    expect(ranking.map((variant) => [variant.id, variant.rank, variant.tie])).toEqual([["x", 1, null], ["y", 1, "same-score-time-within-tolerance"], ["w", 3, null],
      ["n", 4, null], ["z", 4, "same-score-time-unknown"]]);
    expect(ranking.find((variant) => variant.id === "n")?.timeMs, "a negative time is unknown").toBeNull();
  });

  it("refuses, with a typed result naming the difference, variants graded under different conditions", () => {
    const other = (patch: Partial<GradingManifest>) => results([pass(1)], { grading: { ...GRADING, ...patch } });
    for (const [field, patch] of [["graderMode", { graderMode: "unsafe-unconfined-allowed" }], ["graderFixtures", { graderFixtures: { t: { "check.mjs": "x:644" } } }],
      ["evaluatorDigest", { evaluatorDigest: "other" }], ["judges", { judges: [{ task: "t", criterion: "c", check: 0, keySha256: "k", judge: { providerId: "stub", model: "m", family: null }, sameFamily: true }] }], ["checks", { checks: { t: "other" } }],
      ["applied", { applied: { t: { "c#0": "uncalibrated" } } }]] as const) {
      const outcome = rankVariants([{ id: "a", results: results([pass(1)]) }, { id: "b", results: other(patch as Partial<GradingManifest>) }]);
      expect(outcome, field).toEqual({ status: "not-comparable", differences: [{ variant: "b", against: "a", differences: [field] }] });
    }
    const legacy = rankVariants([{ id: "old", results: { ...results([pass(1)]), grading: undefined } }]);
    expect(legacy).toMatchObject({ status: "not-comparable", differences: [{ differences: [expect.stringContaining("grading-conditions-unknown")] }] });
    expect(rankVariants([{ id: "a", results: results([pass(1)]) }, { id: "b", results: results([pass(1)], { suiteSha256: "other" }) }])).toMatchObject({ status: "not-comparable" });
    expect(() => rankVariants([{ id: "a", results: results([pass(1)]) }, { id: "a", results: results([pass(1)]) }])).toThrow(/distinct/);
    expect(() => rankVariants([])).toThrow(/at least one/);
  });

  it("treats task selections in any order as the same", () => {
    const outcome = rankVariants([{ id: "a", results: results([pass(1)], { taskSelection: ["p", "q"] }) }, { id: "b", results: results([pass(2)], { taskSelection: ["q", "p"] }) }]);
    expect(outcome.status).toBe("ranked");
  });
});

/** A small seeded generator, so a failing case can be replayed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (state * 1_664_525 + 1_013_904_223) >>> 0; return state / 2 ** 32; };
}

function randomVariant(next: () => number, id: string): { id: string; results: RankableResults } {
  const attempts = Array.from({ length: 3 }, () => {
    const required = Array.from({ length: 2 }, () => (next() < 0.3 ? "fail" : next() < 0.1 ? "error" : "pass"));
    const time = next() < 0.15 ? null : next() < 0.05 ? -1 : Math.floor(next() * 3_000);
    // Some attempts abort (the run did not end ok) even though their criteria passed: their verdict is fail.
    const aborted = next() < 0.1;
    return { verdict: !aborted && required.every((status) => status === "pass") ? "pass" : "fail", required, optional: [next() < 0.5 ? "pass" : "fail"], model: time };
  });
  return { id, results: results(attempts) };
}

/** Every rotation of the input and its reverse: a fixed set of orders, so a failure replays exactly. */
function orders<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let shift = 0; shift < items.length; shift += 1) {
    const rotated = [...items.slice(shift), ...items.slice(0, shift)];
    out.push(rotated, [...rotated].reverse());
  }
  return out;
}

const allPassed = (v: RankedVariant) => v.attemptsPassed === v.attempts;
const failedRequired = (v: RankedVariant) => v.requiredPassed < v.requiredTotal;

function checkPair(above: RankedVariant, below: RankedVariant, round: number): void {
  expect(above.attemptsPassed >= below.attemptsPassed, `round ${round}: ${above.id} with fewer passed attempts above ${below.id}`).toBe(true);
  expect(failedRequired(above) && allPassed(below), `round ${round}: ${above.id} with a failed required criterion above fully passing ${below.id}`).toBe(false);
  const sameScore = above.attemptsPassed === below.attemptsPassed && above.requiredPassed === below.requiredPassed && above.optionalPassed === below.optionalPassed;
  if (sameScore) expect(above.timeMs === null && below.timeMs !== null, `round ${round}: unknown time above known`).toBe(false);
}

describe("rankVariants properties (2,000 random sets, every rotation and reversal)", () => {
  it("score before time; a fully passing variant never below one with a failed required criterion; unknown time never wins; order never matters", () => {
    const next = prng(36);
    for (let round = 0; round < 2_000; round += 1) {
      const variants = Array.from({ length: 2 + Math.floor(next() * 4) }, (_, index) => randomVariant(next, `v${index}`));
      const ranking = ranked(rankVariants(variants));
      for (const order of orders(variants)) expect(ranked(rankVariants(order)), `round ${round}: order`).toEqual(ranking);
      for (let i = 0; i < ranking.length; i += 1) for (let j = i + 1; j < ranking.length; j += 1) if (ranking[i]!.rank !== ranking[j]!.rank) checkPair(ranking[i]!, ranking[j]!, round);
    }
  });
});

describe("HL-14a: arms of a variant comparison", () => {
  const route = { providerId: "openai", model: "m1", baseUrl: "https://api.openai.com/v1", maxSteps: 8 };
  const arm = (id: string, role: string, patch: Record<string, unknown> = {}, switches: string[] = []) => results([pass(1)], {
    provider: { providerId: "openai", model: "m1" },
    variant: { id, role, switches, personaSha256: null, route, judge: null, ...patch } } as Partial<RankableResults>);

  it("ranks arms that differ only in persona and switches, and reports each arm's id and role", () => {
    const ranking = ranked(rankVariants([{ id: "a.json", results: arm("ctl", "control") }, { id: "b.json", results: arm("trt", "treatment", { personaSha256: "f".repeat(64) }, ["prompt-act"]) },
      { id: "c.json", results: arm("ctl2", "control") }]));
    expect(ranking.map((variant) => [variant.id, variant.variantId, variant.role])).toEqual([["a.json", "ctl", "control"], ["b.json", "trt", "treatment"], ["c.json", "ctl2", "control"]]);
  });

  it.each([
    ["provider", { route: { ...route, providerId: "anthropic" } }],
    ["model", { route: { ...route, model: "m2" } }],
    ["baseUrl", { route: { ...route, baseUrl: "http://127.0.0.1:4401/v1" } }],
    ["maxSteps", { route: { ...route, maxSteps: 9 } }],
    ["judge", { judge: { providerId: "anthropic", model: "j", baseUrl: "https://api.anthropic.com" } }]
  ])("refuses arms whose %s differs, naming it", (field, patch) => {
    expect(rankVariants([{ id: "a", results: arm("x", "control") }, { id: "b", results: arm("y", "treatment", patch) }]))
      .toEqual({ status: "not-comparable", differences: [{ variant: "b", against: "a", differences: [field] }] });
  });

  it("files without a variant rank as at the base: no route refusal, no variant fields; a file with a section and one without never compare", () => {
    const plain = (providerId: string, model: string | null) => results([pass(1)], { provider: { providerId, model } } as Partial<RankableResults>);
    const ranking = ranked(rankVariants([{ id: "a", results: plain("stub", null) }, { id: "b", results: plain("stub", "other") }, { id: "c", results: plain("openai", "m") }]));
    expect(ranking.map((variant) => Object.keys(variant).filter((key) => key === "variantId" || key === "role"))).toEqual([[], [], []]);
    expect(rankVariants([{ id: "a", results: arm("x", "control") }, { id: "b", results: plain("openai", "m1") }]))
      .toMatchObject({ status: "not-comparable", differences: [{ variant: "b", differences: ["route-not-recorded"] }] });
  });

  it.each([
    ["role", { role: "candidate" }], ["switches", { switches: ["prompt-act", "compaction-smaller-of"] }], ["route", { route: { ...route, maxSteps: "8" } }], ["extra", { extra: 1 }]
  ])("R2 5: refuses a malformed section, naming the field (%s)", (field, patch) => {
    expect(rankVariants([{ id: "a", results: arm("x", "treatment", patch) }])).toEqual({ status: "not-comparable",
      differences: [{ variant: "a", against: "a", differences: [`variant-section-invalid: ${field}`] }] });
  });
});
