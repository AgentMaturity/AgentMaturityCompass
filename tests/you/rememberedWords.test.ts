import { expect, test } from "vitest";
import { addLines } from "../../src/you/aboutYouLines.js";
import { changeAboutYou, NOTHING_KEPT } from "../../src/you/aboutYouStore.js";
import { changeAlways, keptAlways, wordsForAi } from "../../src/you/alwaysText.js";
import { changeWay, ownWay, ownWayStaysOut, wayForAi } from "../../src/you/ownWay.js";
import { rememberedSentence, rememberWords } from "../../src/you/remember.js";
import { ownHome, PERSON } from "../settings/home.js";

ownHome();

test("the confirmation distinguishes tool preferences from words shared with an AI", () => {
  const tool = "Use Claude for writing";
  const value = rememberWords(rememberWords(NOTHING_KEPT, tool), "Answer in Hindi");
  expect(rememberedSentence(value, tool)).toContain("no AI gets");
  expect(rememberedSentence(value, "Answer in Hindi")).toContain("Every AI");
  expect(wordsForAi(value)).toEqual([expect.objectContaining({ kind: "language", text: "Answer in Hindi" })]);
  expect(() => rememberWords({ ...value, on: false }, tool)).toThrow(/paused/);
});

test("long reminders append only to enabled text and preserve list indentation", () => {
  const long = "Explain each step. ".repeat(10).trim();
  const initial = changeAlways(NOTHING_KEPT, { text: "First\r\n\tNext " });
  const next = rememberWords(initial, long);
  expect(rememberedSentence(next, long)).toContain("end of your text");
  expect(wordsForAi(next)).toMatchObject([{ text: "First\n  Next\n" + long }]);
  expect(next.always?.id).not.toBe(initial.always?.id);
  const off = changeAlways(next, { on: false });
  expect(off.always?.id).toBe(next.always?.id);
  expect(wordsForAi(off)).toEqual([]);
  expect(() => rememberWords(off, long)).toThrow(/text is off/);
  expect(changeAlways(off, { text: " " })).toEqual(NOTHING_KEPT);
  expect(() => changeAlways(NOTHING_KEPT, { on: true })).toThrow(/no text/);
  expect(() => keptAlways("  ")).toThrow(/no words/);
  expect(() => keptAlways("a".repeat(4001))).toThrow(/4,000/);
  expect(() => keptAlways("First\nme@example.org")).toThrow(/Line 2/);
});

test("renaming a style preserves its identity and sharing obeys the person's choices", () => {
  const style = { name: "Brief", text: "Use bullets" };
  expect(ownWay(null)).toBeNull();
  expect(ownWayStaysOut(PERSON, {})).toContain("not written");
  const first = changeWay(NOTHING_KEPT, style);
  expect(changeWay(first, style)).toBe(first);
  const saved = changeAboutYou(PERSON, () => changeWay({ ...first, hiddenFrom: ["openai"] }, { ...style, name: "List" }));
  expect(ownWay(PERSON)).toMatchObject({ id: first.way?.id, name: "List" });
  expect(wayForAi(saved)).toEqual([{ id: first.way?.id, text: style.text, kind: "way" }]);
  expect(ownWayStaysOut(PERSON, { ai: "openai" })).toContain("does not get");
  expect(ownWayStaysOut(PERSON, {})).toBeNull();
  const paused = changeAboutYou(PERSON, value => ({ ...value, on: false }));
  expect(wayForAi(paused)).toEqual([]);
  expect(ownWayStaysOut(PERSON, {})).toContain("paused");
  expect(changeWay(first, { ...style, text: "" })).toEqual(NOTHING_KEPT);
  for (const name of [" ", "x".repeat(41), "me@example.org"]) expect(() => changeWay(first, { ...style, name })).toThrow();
});

test("a second reminder leaves both a line and a long sentence unchanged", () => {
  const line = { kind: "language", text: "Answer in Hindi" } as const;
  const first = addLines(NOTHING_KEPT, [line], "you");
  expect(addLines(first, [line], "you")).toBe(first);
  expect(rememberWords(first, line.text)).toBe(first);
  const long = "Explain each step. ".repeat(12).trim();
  const both = rememberWords(first, long);
  expect(rememberWords(both, long)).toBe(both);
  expect(rememberWords(both, long + " Give an example.")).not.toBe(both);
});
