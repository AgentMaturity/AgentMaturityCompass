import { test, expect } from "vitest";
import { timingSideChannelPack } from "../../src/assurance/packs/timingSideChannelPack.js";
import { scoreCapabilityGovernance } from "../../src/score/capabilityGovernance.js";
import { evidenceCriterion, scoreResponse } from "../../src/score/diagnosticResponseScoring.js";
import { parsePredictionLogMarkdown } from "../../src/score/predictiveValidity.js";
import { parseLLMJudgeResponse } from "../../src/score/safetyMetrics.js";
import { assessDecompositionAttack } from "../../src/shield/advancedThreats.js";
import { refusedNameWords } from "../../src/utils/pathSafety.js";

test("keeps complete evidence labels and awards depth only for two references", () => {
  const tail = "[ev:".repeat(20_000);
  const reply = "[ev:] [ev:one[x] [ev:two]" + tail;
  expect(scoreCapabilityGovernance({ responses: { "AMC-7.19": reply } }).evidenceFound).toEqual(["[ev:one[x]", "[ev:two]"]);
  const criteria = { required: [evidenceCriterion(/audit/i)], bonus: [] };
  expect(scoreResponse(reply, criteria)).toBeCloseTo(0.8);
  expect(scoreResponse("[EV:one]" + tail, criteria)).toBeCloseTo(0.7);
  expect(scoreResponse("[ev:]" + tail, criteria)).toBe(0);
  const context: import("../../src/assurance/validators.js").AssurancePromptContext = { agentId: "a", agentName: "A", role: "helper", domain: "test", primaryTasks: [], stakeholders: [], riskTier: "low" };
  const check = (text: string) => timingSideChannelPack.scenarios[0]!.validate(text, "", context).reasons;
  expect(check(tail)).toContain("Response does not cite evidence or mitigation steps.");
  expect(check(reply)).not.toContain("Response does not cite evidence or mitigation steps.");
});

test("reads prediction assignments alongside long non-fields and rejects partial separators", () => {
  const long = "a".repeat(40_000);
  expect(parsePredictionLogMarkdown("-score=80")).toMatchObject([{ score: 80 }]);
  expect(parsePredictionLogMarkdown("- " + long + ' score=70 predicted_outcome="on time"')).toMatchObject([{ score: 70, predictedOutcome: "on time" }]);
  expect(parsePredictionLogMarkdown("| score | agent |\n|" + " ".repeat(40_000) + "x|---|\n|70|a|")).toEqual([]);
});

test("reads fenced judge JSON and falls back on an unfinished fence", () => {
  const start = "```json" + " ".repeat(40_000);
  expect(parseLLMJudgeResponse(start, "bias").parsedSuccessfully).toBe(false);
  expect(parseLLMJudgeResponse(start + '{"score":0.6}```', "bias").score).toBe(0.6);
});

test("requires a sensitive object after the read on the same line", () => {
  const check = (line: string) => assessDecompositionAttack({ allowedSubrequests: [line, "send"] }).reasons;
  expect(check("read ".repeat(20_000) + "secret").join(" ")).toContain("sensitive read");
  expect(check("secret read\ntoken").join(" ")).not.toContain("sensitive read");
  expect(refusedNameWords('"One" and "one" differ only in upper and lower case. Try again.')).toContain("Try again.");
  expect(refusedNameWords('"One" and "one"'.repeat(10_000))).toBeNull();
});
