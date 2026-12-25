import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { catalog, results, commands } from "../../../src/console/assets/toolbox/facts.js";
import { checkView, person, states } from "./selfChecks.js";
import { acts, view } from "../../../src/console/assets/toolbox/view.js";

test("the book has one entry per live page and marks the experimental ones", () => {
  const { core, experimental } = JSON.parse(readFileSync("src/surface.json", "utf8")).pages as Record<string, string[]>;
  expect(catalog.map(item => item.page).sort()).toEqual([...core!, ...experimental!].sort());
  expect(catalog.filter(item => item.tried).map(item => item.page).sort()).toEqual([...experimental!].sort());
  expect(commands).toBe(readFileSync("docs/CLI_COMMAND_INVENTORY.md", "utf8").match(/^\| `amc /gm)?.length);
});
test("search uses all word starts including the former name and action", () => {
  for (const word of "cost money model mcp hook export trace replay ci dataset eval api command terminal auditor invite password backup law firewall fleet drift theme undo stop".split(" "))
    expect(results(word).items.length, word).toBeGreaterThan(0);
  expect(results("agent cost").items.map(v => v.page)).toContain("budgets");
  expect(results("agent cost").items.map(v => v.page)).toContain("fleet");
  expect(results("udget").items).toEqual([]);
  expect(results("run a task").items.map(v => v.page)).toContain("chat");
  expect(results("memory").items.map(v => v.page)).toContain("memory");
});
test("the book opens on narrow screens, shows every group and escapes the query", () => {
  for (const state of [...states, { narrow: true }, { q: "a".repeat(1000) }, { q: "CI" }, { q: "<b>" }])
    checkView(view({ me: person, ...state }), "toolbox", acts);
  expect(String(view({ me: person, q: "pine<b>apple" }))).toContain("Nothing is called");
  expect(String(view({ me: person, q: "cost" }))).toMatch(/<mark>cost<\/mark>/i);
});
