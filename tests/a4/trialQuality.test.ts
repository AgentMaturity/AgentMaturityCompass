import { expect, test } from "vitest";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { replyRules } from "../../src/attest/replyCheckSchema.js";
import { readReplyRules } from "../../src/console/assets/a4TrialChecks.js";
import { inputWarnings } from "../../src/console/assets/a4TrialView.js";

test("an owner sees dates, times, amounts and links introduced by an answer, with no claim of general accuracy", () => {
  const source = "Workshop A is Tuesday. Budget $12. No time or room is listed.";
  expect(inputWarnings(source, "Workshop A on Tuesday at 12 PM. Room not specified.")).toEqual(["12 PM"]);
  expect(inputWarnings(source, "Tomorrow, Thursday at 11:30. The fee is $38.")).toEqual(["Tomorrow", "Thursday", "11:30", "$38"]);
  expect(inputWarnings(source, "Tuesday costs $12.")).toEqual([]);
  expect(inputWarnings("Workshop A starts Tuesday at noon.", "Workshop A on Tuesday at 12 PM.")).toEqual([]);
  expect(inputWarnings("At 12:00 pm and midnight.", "At noon and 12 am.")).toEqual([]);
  expect(inputWarnings("At 09:00 and 15:00.", "At 9:00 AM and 3:00 PM.")).toEqual([]);
  expect(inputWarnings("At 9 and 3.", "At 9:00 AM and 3:00 PM.")).toEqual(["9:00 AM", "3:00 PM"]);
  expect(inputWarnings(source, "Friday, Friday, https://example.org/help")).toEqual(["Friday", "https://example.org/help"]);
  expect(inputWarnings(source, "The day is 2026-10-01.")).toEqual(["2026-10-01"]);
  expect(inputWarnings("Meet at 18:30 for ₹250.", "Meet at 8:30 for ₹25.")).toEqual(["8:30", "₹25"]);
});

test("all 41 starters offer a phrase from the example, with no automatic grading until the owner selects one", () => {
  const starters = industryStarters();
  expect(starters).toHaveLength(41);
  expect(new Set(starters.map(starter => starter.stationId)).size).toBe(7);
  for (const { example, examplePhrase } of starters) {
    expect(examplePhrase).toMatch(/[A-Za-z].*[0-9A-Za-z]|[0-9].*[A-Za-z]/);
    expect(example.toLowerCase()).toContain(examplePhrase.toLowerCase());
    const fields = new FormData();
    expect(readReplyRules(fields)).toBeUndefined();
    fields.set("suggestedPhrase", examplePhrase);
    expect(replyRules.parse(readReplyRules(fields))).toEqual({ include: examplePhrase });
    fields.set("include", "my instruction");
    expect(readReplyRules(fields)).toEqual({ include: "my instruction" });
    fields.delete("include");
    fields.set("exact", "specific");
    expect(readReplyRules(fields)).toEqual({ exact: "specific" });
  }
});
