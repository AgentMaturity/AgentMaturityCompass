import { expect, test } from "vitest";
import { backup, checks, locations } from "../../../src/console/assets/preferences/facts.js";
import { view, acts, placeAt } from "../../../src/console/assets/preferences/view.js";
import { settingsView } from "../../../src/settings/settingsView.js";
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
test("the controls and links of every part work without one of the reads", () => {
  const at = (part: string, state: object = {}) => ({ me: person, view: settingsView(null), here: {}, at: { part, one: "" }, ...state });
  for (const part of ["look", "chat", "records", "computer", "workspace"]) {
    for (const state of states) checkView(view(at(part, state)), "settings", acts, part === "computer" ? 1 : 0);
  }
  for (const state of [{ typed: "thinks" }, { typed: "<b>nothing" }, { mine: true }, { mine: true, here: { "chat.effort": "high" } }]) {
    checkView(view(at("look", state)), "settings", acts, 0);
  }
  const page = checkView(view(at("computer", { version: "<b>", result: [{ status: "WARN", message: "<b>" }], copy: null })), "settings", acts);
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("The check");
  expect([...page.matchAll(/<a href="(#[^"]+)"/g)].map(([, link]) => placeAt(at("look"), link!).part)).toEqual(["look", "chat", "records", "computer", "workspace"]);
  expect(String(view(at("records")))).toContain("Measure space");
  expect(String(view(at("records", { me: { roles: ["VIEWER"] } })))).not.toContain("Measure space");
});
