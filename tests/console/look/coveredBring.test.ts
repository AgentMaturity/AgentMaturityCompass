import { afterEach, expect, test, vi } from "vitest";
import { hide, learnNames, refusal } from "../../../src/console/assets/look/coverRule.js";
import { batches, ofFolder, waitsFor } from "../../../src/console/assets/bring/facts.js";

afterEach(() => { learnNames(null); vi.unstubAllGlobals(); });

test("showing a screen covers account and workspace names, email and home folders", () => {
  learnNames({ username: "a.b", fullName: "Anne Jones", settings: { "account.shown-name": "Annie" }, ownerNotices: [{ osUser: "staff3", username: "olga", by: "petra.k" }] }, "Client (A)");
  expect(hide("A.B Anne Jones ANNIE STAFF3 client (a) user@example.com")).toBe("[name] [name] [name] [name] [name] [name]");
  expect(hide("Olga is an owner now, by petra.k. Olgas stay.")).toBe("[name] is an owner now, by [name]. Olgas stay.");
  expect(hide("/Users/other/docs C:\\Users\\other\\docs Anne Jonesey")).toBe("~/docs ~\\docs [name] Jonesey");
  vi.stubGlobal("document", { documentElement: { dataset: { covered: "" } } });
  expect(refusal("/api/v1/approvals/one/answer", { method: "POST" })).toContain("Uncover");
  expect(refusal("/api/v1/fleet/freeze", { method: "POST" })).toBeNull();
});

test("Bring counts a repeated item once per source and separates a folder waiting for trust", () => {
  const items = Array.from({ length: 1001 }, (_, index) => ({ id: String(index) }));
  const groups: { from: string; items: string[] }[] = batches([{ name: "one", id: "a", items: [...items, ...items] }, { name: "two", id: "b", items: [items[0]] }]);
  expect(groups.map(({ from, items: ids }) => [from, ids.length])).toEqual([["a", 1000], ["a", 1], ["b", 1]]);
  const here = { trusted: false, helpers: 1, skills: 2, commands: 1, hooks: 1, rules: 1 };
  expect(waitsFor(here, true)).toContain("tool programs in .mcp.json");
  expect(waitsFor({ ...here, trusted: true }, true)).toBe("");
  expect(ofFolder(here).map(row => row.what)).toEqual(["1 hook", "1 kind of helper", "1 rule", "2 skills and 1 command"]);
});
