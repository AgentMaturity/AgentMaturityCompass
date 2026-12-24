import { expect, test } from "vitest";
import { aiChanges, aisSchema } from "../../src/residency/allowedAis.js";

test("a wider list includes a different place or any different part of the reason, even with removals", () => {
  const basis = { kind: "contract", reference: "Schedule B", reviewedBy: "Lee" };
  const ai = { provider: "openai", jurisdiction: "DE", basis };
  const other = { provider: "openai-responses", jurisdiction: "DE", basis };
  const before = aisSchema.parse([ai, other]);
  expect(aiChanges(before, before.slice().reverse())).toEqual({ added: [], changed: [], removed: [] });
  expect(aiChanges(before, [before[0]!])).toEqual({ added: [], changed: [], removed: ["openai-responses"] });
  for (const change of [{ jurisdiction: "FR" }, { basis: undefined }, { basis: { ...basis, kind: "decision" } },
    { basis: { ...basis, reference: "Schedule C" } }, { basis: { ...basis, reviewedBy: "Ali" } }]) {
    expect(aiChanges(before, aisSchema.parse([{ ...ai, ...change }, { provider: "ollama", jurisdiction: "US" }])))
      .toEqual({ added: ["ollama"], changed: ["openai"], removed: ["openai-responses"] });
  }
});
