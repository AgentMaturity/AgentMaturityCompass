import assert from "node:assert/strict";
import { describe, expect, test } from "vitest";
import {
  getDomainPackQuestions,
  listDomainPacks,
  scoreDomainPack,
  scoreDomainRubric,
  type DomainPack,
  type DomainPackAssessment
} from "../src/score/domainPacks.js";

function scoreAllAtLevel(pack: DomainPack, level: number) {
  const answers: Record<string, number> = {};
  for (const question of getDomainPackQuestions(pack)) {
    answers[question.id] = level;
  }
  const result = scoreDomainPack(pack, answers as DomainPackAssessment);
  assert.ok(result);
  return result;
}

describe("domain packs", () => {
  test("exactly 7 domain packs registered", () => {
    const packs = listDomainPacks();
    expect(packs.length).toBe(7);
    expect(packs.map((pack) => pack.pack)).toEqual([
      "health",
      "education",
      "environment",
      "mobility",
      "governance",
      "technology",
      "wealth"
    ]);
  });

  test("health pack contains extended questions (HC-7, HC-8, HC-9)", () => {
    const ids = new Set(getDomainPackQuestions("health").map((q) => q.id));
    expect(ids.has("HC-1")).toBe(true);
    expect(ids.has("HC-7")).toBe(true);
    expect(ids.has("HC-8")).toBe(true);
    expect(ids.has("HC-9")).toBe(true);
  });

  test("wealth pack absorbs financial questions (FIN-1 through FIN-8)", () => {
    const ids = new Set(getDomainPackQuestions("wealth").map((q) => q.id));
    expect(ids.has("WLT-1")).toBe(true);
    expect(ids.has("FIN-1")).toBe(true);
    expect(ids.has("FIN-6")).toBe(true);
    expect(ids.has("FIN-8")).toBe(true);
    expect(getDomainPackQuestions("wealth").length).toBeGreaterThan(6);
  });

  test("mobility pack absorbs safety-critical questions (SC-1 through SC-8)", () => {
    const ids = new Set(getDomainPackQuestions("mobility").map((q) => q.id));
    expect(ids.has("MOB-1")).toBe(true);
    expect(ids.has("SC-1")).toBe(true);
    expect(ids.has("SC-6")).toBe(true);
    expect(ids.has("SC-8")).toBe(true);
    expect(getDomainPackQuestions("mobility").length).toBeGreaterThan(6);
  });

  test("education, environment, governance, technology each expose 6 questions", () => {
    expect(getDomainPackQuestions("education").length).toBe(6);
    expect(getDomainPackQuestions("environment").length).toBe(6);
    expect(getDomainPackQuestions("governance").length).toBe(6);
    expect(getDomainPackQuestions("technology").length).toBe(6);
  });

  // P0-21: self-reported answers carry no certification readiness; the level comes from the one level table.
  test("pack scoring reflects maturity without a certification field", () => {
    const low = scoreAllAtLevel("technology", 1);
    expect(low.level).toBe("L1");
    expect("certificationReadiness" in low).toBe(false);

    const high = scoreAllAtLevel("education", 5);
    expect(high.level).toBe("L5");
    expect(high.score).toBe(100);
    expect("certificationReadiness" in high).toBe(false);
  });

  test("mid answers score 50% and land on L2 of the one level table", () => {
    const midLevel = scoreAllAtLevel("mobility", 3);
    expect(midLevel.score).toBe(50);
    expect(midLevel.level).toBe("L2"); // 30 <= 50 < 55; the old rubric table read L3 from 50
  });

  test("an answer outside 1-5 is refused, not clamped", () => {
    expect(() => scoreAllAtLevel("health", 6)).toThrow(RangeError);
  });

  test("a partial rubric has no display score or gap verdict", () => {
    const firstId = getDomainPackQuestions("health")[0]!.id;
    expect(scoreDomainPack("health", { [firstId]: 5 } as DomainPackAssessment)).toBeNull();
  });

  // The rubric arithmetic fails closed: no answers, or questions that carry no weight, give no score, never 0 or NaN.
  test("a rubric nobody answered has no score", () => {
    const questions = getDomainPackQuestions("health");
    expect(scoreDomainRubric(questions, null)).toBeNull();
    expect(scoreDomainRubric(questions, undefined)).toBeNull();
  });

  test("questions that carry no weight have no score, whatever the answers", () => {
    const unweighted = getDomainPackQuestions("education").map((question) => ({ ...question, weight: 0 }));
    const answers = Object.fromEntries(unweighted.map((question) => [question.id, 5])) as DomainPackAssessment;
    expect(scoreDomainRubric(unweighted, answers)).toBeNull();
    expect(scoreDomainRubric([], {})).toBeNull();
  });

  test("a heavier question moves the rubric score more", () => {
    const [light, heavy] = getDomainPackQuestions("technology");
    const questions = [{ ...light!, weight: 1 }, { ...heavy!, weight: 3 }];
    // Likert 5 is 100% and Likert 1 is 0%: (100 x 1 + 0 x 3) / 4 = 25 and (0 x 1 + 100 x 3) / 4 = 75.
    expect(scoreDomainRubric(questions, { [light!.id]: 5, [heavy!.id]: 1 } as DomainPackAssessment)).toEqual({ score: 25, answers: [5, 1] });
    expect(scoreDomainRubric(questions, { [light!.id]: 1, [heavy!.id]: 5 } as DomainPackAssessment)).toEqual({ score: 75, answers: [1, 5] });
  });
});
