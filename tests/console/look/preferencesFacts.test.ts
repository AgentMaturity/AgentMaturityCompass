import { expect, test } from "vitest";
import { backup, checks, locations } from "../../../src/console/assets/preferences/facts.js";
import { view, acts } from "../../../src/console/assets/preferences/view.js";
import { checkView, person, states } from "./selfChecks.js";

test("a missing backup only describes the last 500 seals", () => {
  expect(backup({ lastBackupTs: null })).toBe("AMC finds no copy among its last 500 seals.");
  expect(backup(null)).toContain("cannot read");
  for (const year of [2020, 2026, 2030])
    expect(backup({ lastBackupTs: new Date(year, 11, 21, 18).getTime() })).toBe(`Last copy on 21 December ${year}, 18:00.`);
});
test("a check distinguishes warnings and failed checks from an unreadable result", () => {
  expect(checks(null)).toBe("The check did not finish.");
  expect(checks([{ status: "PASS" }])).toBe("1 check finished. None need a look.");
  expect(checks([{ status: "WARN" }])).toBe("One check needs a look.");
  expect(checks([{ status: "WARN" }, { status: "FAIL" }, { status: "INFO" }])).toBe("2 of 3 checks need a look.");
  expect(locations({ workspace: "clinic", vault: { unlocked: false } }, "address").flat()).toContain("locked");
});
test("the preferences controls and links work without one of the reads", () => {
  for (const state of states) checkView(view({ me: person, ...state }), "settings", acts);
  const page = checkView(view({ me: person, version: "<b>", result: [{ status: "WARN", message: "<b>" }], copy: null }), "settings", acts);
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("The check");
  expect(String(view({ me: { roles: ["VIEWER"] } }))).not.toContain("Measure space");
});
