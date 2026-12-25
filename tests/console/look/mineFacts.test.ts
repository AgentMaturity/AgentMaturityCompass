import { expect, test } from "vitest";
import { companyChange, noteHeading, origin, recipients, usedKinds } from "../../../src/console/assets/mine/facts.js";

const company = { name: "OpenAI", ais: ["openai", "chatgpt"], gets: true };
test("a company switch carries the earlier list and keeps all other choices", () => {
  expect(companyChange(["gemini"], company)).toEqual({ was: ["gemini"], is: ["gemini", "openai", "chatgpt"] });
  expect(companyChange(["chatgpt", "gemini"], company).is).toEqual(["gemini"]);
  expect(recipients({ companies: [company], hiddenFrom: [], order: [] }, null)).toBeNull();
  expect(recipients({ companies: [company], hiddenFrom: [], order: [] }, { providers: [] })).toEqual([]);
});

test("the reason for silence and the exact preview have priority over line counts", () => {
  const note = { on: true, allowed: true, lines: [{}], goesAlong: { text: "<b>" } };
  expect(noteHeading(note, false, "").slice(0, 2)).toEqual(["One line about you.", "Your chosen AIs can read this."]);
  expect(noteHeading({ ...note, lines: [] }, false, "")[0]).toBe("Nothing about you yet.");
  expect(noteHeading({ ...note, lines: [{ on: false }] }, false, "")[0]).toBe("All lines are off.");
  expect(noteHeading({ ...note, lines: [{}, {}], goesAlong: null }, false, "").slice(0, 2)).toEqual(["Two lines about you.", "Nothing goes along."]);
  expect(noteHeading({ ...note, on: false }, false, "")[0]).toBe("Paused.");
  expect(noteHeading({ ...note, allowed: false }, false, "")[0]).toBe("Switched off here.");
  expect(noteHeading({ ...note, damaged: true }, true, "")[0]).toBe("AMC cannot read your note.");
  expect(noteHeading(note, true, "")[0]).toBe("Nothing goes along now.");
  expect(noteHeading(note, true, "<b>")[1]).toBe("Word for word.");
});
test("source dates, unknown use and a chat with no lines are distinct", () => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  expect(origin({ from: "you", at: now }, now)).toEqual(["You wrote it", "2 January 2026"]);
  expect(origin({ from: "asked", because: "You chose it", at: now - 86400000 }, now)).toEqual(["You chose it", "1 January 2026"]);
  expect(origin({ from: "brought", assistant: "<b>", at: now + 86400000 }, now)).toEqual(["Brought from <b>", "3 January 2026"]);
  expect(origin({}, now)).toEqual(["Source unknown", "Time unknown"]);
  expect(usedKinds(null)).toContain("cannot confirm");
  expect(usedKinds([])).toBe("AMC added no lines.");
  expect(usedKinds(["work", "work"])).toBe("AMC included your work.");
});

import { choices } from "../../../src/console/assets/mine/facts.js";
test("a connected plan is a choice even without a key, and a disconnected opt-out stays visible", () => {
  const data = { companies: [company], order: [], work: {}, hiddenFrom: [] };
  const plan = { providers: [{ id: "chatgpt", plan: true, models: [{ id: "one" }] }] };
  expect(choices(data, plan)).toEqual([{ provider: "chatgpt", model: "one" }]);
  expect(recipients(data, plan)?.[0]).toMatchObject({ name: "OpenAI", connected: true, off: false });
  expect(recipients({ ...data, hiddenFrom: ["openai"] }, { providers: [] })?.[0]).toMatchObject({ connected: false, off: true });
});
