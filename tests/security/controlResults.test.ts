import { expect, test } from "vitest";
import { checkSecurityCases } from "../../scripts/security-control-results.mjs";

const cases = [["sample", "tenant > reject unapproved requests", "reject unapproved requests"]];
const result = (state: string, title = "tenant") => ({ name: "reject unapproved requests", fullName: title + " > reject unapproved requests", state });
test("a missing, skipped, failed or differently scoped security case cannot qualify a control", () => {
  for (const rows of [[], [result("skipped")], [result("failed")], [result("passed", "other")], [result("passed"), result("pending")]]) {
    expect(checkSecurityCases(cases, new Map([["sample", rows]]))).toHaveLength(1);
  }
  expect(checkSecurityCases(cases, new Map())).toHaveLength(1);
  expect(checkSecurityCases([], new Map())).toHaveLength(1);
  expect(checkSecurityCases(cases, new Map([["sample", [result("passed")]]]))).toEqual([]);
});
test("each pinned name needs one successful result, even within one parameterized case", () => {
  const pins = [["sample", "tenant > refuses A"], ["sample", "tenant > refuses B"]];
  const response = (suffix: string) => ({ name: "refuses " + suffix, fullName: "tenant > refuses " + suffix, state: "passed" });
  const check = (...suffixes: string[]) => checkSecurityCases(pins, new Map([["sample", suffixes.map(response)]]));
  expect(check("A", "B")).toEqual([]);
  for (const names of [["A"], ["B"], ["A", "A"], ["A", "B", "B"], ["A", "B disabled"]]) {
    expect(check(...names).length).toBeGreaterThan(0);
  }
});
