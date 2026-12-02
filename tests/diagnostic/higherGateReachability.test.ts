import { describe, expect, test } from "vitest";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";

describe("G5 canonical diagnostic reachability", () => {
  test.each(["default", "lifecycle"].flatMap((version) =>
    [3, 4, 5].map((level) => [version, level] as const)
  ))("%s bank has a contiguous evaluated path through L%i", (version, level) => {
    const questions = getQuestionSet({ version }).questions;
    expect(questions.some((question) => {
      for (let candidate = 1; candidate <= level; candidate += 1) {
        const gate = question.gates.find((entry) => entry.level === candidate);
        if (!gate || gate.notEvaluated) return false;
      }
      return true;
    }), `${questions.length} canonical questions`).toBe(true);
  });
});
