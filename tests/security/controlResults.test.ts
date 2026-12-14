import { expect, test } from "vitest";
import { checkSecurityCases } from "../../scripts/security-control-results.mjs";

const cases = [["sample", "reject unapproved requests", "tenant"]];
const result = (state: string, title = "tenant") => ({ name: "reject unapproved requests", fullName: title + " > reject unapproved requests", state });
test("a missing, skipped, failed or differently scoped security case cannot qualify a control", () => {
  for (const rows of [[], [result("skipped")], [result("failed")], [result("passed", "other")], [result("passed"), result("pending")]]) {
    expect(checkSecurityCases(cases, new Map([["sample", rows]]))).toHaveLength(1);
  }
  expect(checkSecurityCases(cases, new Map())).toHaveLength(1);
  expect(checkSecurityCases([], new Map())).toHaveLength(1);
  expect(checkSecurityCases(cases, new Map([["sample", [result("passed")]]]))).toEqual([]);
});
