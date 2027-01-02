import { expect, test } from "vitest";
import { problem } from "../../../src/console/assets/run/common.js";
import { failure } from "../../../src/console/assets/agentPage/actions.js";
import { message } from "../../../src/console/assets/approvals/actions.js";
import { refusal } from "../../../src/console/assets/caseFile/words.js";
import { stop } from "../../../src/console/assets/run/stop.js";

test.each([
  [409, "MEMORY_HIDDEN_TEXT", "amc memory show", message],
  [409, "FREEZE_NOT_ACTIVE", "Check which stops", failure],
  [503, "FREEZE_LIFT_INCOMPLETE", "Check which stops", failure],
  [409, "BINDER_CHANGED", "Read it again.", refusal],
  [400, "INCIDENT_INVALID", "20,000", problem]
] as const)("%i %s explains the next step on the page", (status, code, words, explain) => {
  const error = { status, code, message: "<b>private text</b>" };
  expect(explain(error)).toContain(words);
  expect(problem(error)).toBe(explain(error));
  expect(explain(error)).not.toContain("private text");
});

test("an invalid stop explains what to check and still reads the current status", async () => {
  const result = await stop("Test", async () => { throw { code: "KILL_INVALID", status: 400 }; },
    async () => ({ active: false, kills: [], unverifiable: 0 }));
  expect(result.message).toContain("Check the action");
  expect(result.message).toContain("No stop of every agent was found.");
  expect(problem({ status: 503 })).toContain("Nobody knows yet");
});
