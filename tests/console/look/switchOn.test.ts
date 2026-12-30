import { expect, test } from "vitest";
import { changeAnswer, firstAnswers, inspectBody, matchesPaper, nextQuestion, problem } from "../../../src/console/assets/make/switchOn.js";
import { ruleRow } from "../../../src/console/assets/make/partQuestions.js";
import { switchView } from "../../../src/console/assets/make/switchView.js";

const choices = [{ provider: "ollama", name: "Ollama", onThisComputer: true },
  { provider: "anthropic", name: "<b>Anthropic", onThisComputer: false, project: true }];
const setup = { choices, places: ["IN", "US"], vocabulary: ["US-CA"], count: 3, strict: false };
test("an optional plan, the computer, the chosen AI and exactly the declaration on the paper", () => {
  const start = firstAnswers(setup);
  expect(String(switchView(start))).toContain("Not now");
  expect(String(switchView(start))).toContain("Three other people");
  expect(String(switchView({ ...start, strict: true }))).not.toContain("Not now");
  expect(nextQuestion(start)).toBe("place");
  const ai = { ...start, step: "ais", place: "IN" };
  const shown = String(switchView(ai));
  expect(shown).toContain("&lt;b&gt;Anthropic");
  expect(shown.indexOf("Anthropic")).toBeLessThan(shown.indexOf("Ollama"));
  expect(problem(ai)).toContain("answer");
  expect(problem(changeAnswer(ai, "anthropic", "where", "unknown"))).toBe("Then AMC cannot allow it.");
  const elsewhere = changeAnswer(ai, "anthropic", "where", "US");
  expect(problem(elsewhere)).toContain("allows");
  const valid = changeAnswer(changeAnswer(changeAnswer(elsewhere, "anthropic", "kind", "contract"),
    "anthropic", "reference", "Terms"), "anthropic", "reviewedBy", "Lee");
  expect(problem(valid)).toBe("");
  expect(nextQuestion(valid)).toBe("paper");
  expect(inspectBody(valid)).toEqual({ action: "inspect", jurisdiction: "IN", allowOfflineProbe: true,
    ais: [{ provider: "anthropic", jurisdiction: "US", basis: { kind: "contract", reference: "Terms", reviewedBy: "Lee" } }] });
  const review = { action: "prepare", jurisdiction: "IN", allowOfflineProbe: true, allowDeviceExample: false, reviewDigest: "a".repeat(64),
    ais: [{ provider: "anthropic", jurisdiction: "US", basisKind: "contract" }] };
  expect(matchesPaper(valid, review)).toBe(true);
  expect(matchesPaper(valid, { ...review, ais: [] })).toBe(false);
  expect(matchesPaper(valid, { ...review, allowOfflineProbe: false })).toBe(false);
  // The address on the paper and the one that AMC would sign are the same.
  const ownAddress = changeAnswer(valid, "anthropic", "address", "ai.example.org"), signs = (address: string) => ({ ...review, ais: [{ ...review.ais[0], address }] });
  expect(matchesPaper(ownAddress, signs("ai.example.org"))).toBe(true);
  for (const other of [review, signs("other.example.org")]) expect(matchesPaper(ownAddress, other)).toBe(false);
  expect(matchesPaper(valid, signs("ai.example.org"))).toBe(false);
});
test("existing settings stay put, and an empty workspace keeps a way forward", () => {
  const start = firstAnswers({ ...setup, choices: [] });
  expect(String(switchView({ ...start, step: "ais" }))).toContain("No AI is connected yet");
  expect(nextQuestion({ ...start, existing: true })).toBe("open");
  expect(nextQuestion({ ...start, existing: true, stage: true })).toBe("paper");
});

test("the Rules paper uses the same questions and answers as the pills", () => {
  expect(ruleRow({ questionId: "useCases", value: ["interacts_with_natural_persons"] }))
    .toEqual({ ask: "What does it do?", answer: "Talks with people directly" });
  expect(ruleRow({ questionId: "languages", value: ["en"] })?.answer).toBe("English");
});
