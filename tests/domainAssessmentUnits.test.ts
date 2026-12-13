import assert from "node:assert/strict";
import { describe, expect, test } from "vitest";
import { assessDomain, getDomainPackQuestions, level, likert, questionIds, type DomainAssessmentInput, type Level0to5, type Likert1to5 } from "../src/index.js";

/** Raw numbers as an untyped caller (JSON, a cast) would pass them; the engine must validate them itself. */
function input(base: number, answer: number) {
  const baseScores = Object.fromEntries(questionIds.map((id) => [id, base])) as Record<string, Level0to5>;
  const domainQuestionScores = Object.fromEntries(
    getDomainPackQuestions("health").map((question) => [question.id, 3])
  ) as unknown as Record<string, Likert1to5>;
  const first = getDomainPackQuestions("health")[0]!.id;
  return {
    agentId: "agent-units",
    domain: "health" as const,
    baseScores,
    domainQuestionScores: { ...domainQuestionScores, [first]: answer } as Record<string, Likert1to5>
  };
}

describe("domain engine takes typed units (P0-21)", () => {
  test("a raw 6 in domainQuestionScores throws instead of scoring 6%", () => {
    expect(() => assessDomain(input(3, 6))).toThrow(new RangeError("Likert answer must be an integer 1-5, got 6"));
  });

  test("a percentage passed as a Likert answer throws", () => {
    expect(() => assessDomain(input(3, 80))).toThrow(RangeError);
  });

  test("a base level of 7 throws", () => {
    expect(() => assessDomain(input(7, 3))).toThrow(new RangeError("Level must be an integer 0-5, got 7"));
  });

  test("valid units convert explicitly: base levels via levelToPercent, answers via likertToPercent", () => {
    const result = assessDomain(input(3, 3));
    assert.ok(result);
    expect(result.baseScore).toBe(60); // L3 -> 60%
    expect(result.domainScore).toBe(50); // Likert 3 -> 50%
    expect(result.compositeScore).toBe(56);
    expect(result.level).toBe("L3"); // the one level table: 55 <= 56 < 75
  });

  test("all top-unit answers give 100% display scores", () => {
    const { agentId, domain } = input(5, 5);
    const baseScores = Object.fromEntries(questionIds.map((id) => [id, level(5)]));
    const domainQuestionScores = Object.fromEntries(getDomainPackQuestions(domain).map(({ id }) => [id, likert(5)]));
    expect(assessDomain({ agentId, domain, baseScores, domainQuestionScores }))
      .toMatchObject({ baseScore: 100, domainScore: 100, compositeScore: 100, level: "L5" });
  });

  test.each([-1, 2.5])("rejects invalid base and rubric units (%s)", (invalid) => {
    expect(() => assessDomain(input(invalid, 3))).toThrow(RangeError);
    expect(() => assessDomain(input(3, invalid))).toThrow(RangeError);
  });

  test("empty or partial input on either side cannot produce a score", () => {
    const complete = input(5, 5);
    const { agentId, domain } = complete;
    expect(assessDomain({ agentId, domain } as DomainAssessmentInput)).toBeNull();
    expect(assessDomain({ ...complete, baseScores: {} })).toBeNull();
    expect(assessDomain({ ...complete, domainQuestionScores: {} })).toBeNull();

    const { [questionIds[0]!]: base, ...baseScores } = complete.baseScores;
    const firstRubricId = getDomainPackQuestions(complete.domain)[0]!.id;
    const { [firstRubricId]: answer, ...domainQuestionScores } = complete.domainQuestionScores;
    expect(assessDomain({ ...complete, baseScores: { ...baseScores, unrelated: base! } })).toBeNull();
    expect(assessDomain({ ...complete, domainQuestionScores: { ...domainQuestionScores, unrelated: answer! } })).toBeNull();
  });
});
