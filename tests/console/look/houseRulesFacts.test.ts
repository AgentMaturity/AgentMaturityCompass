import { expect, test } from "vitest";
import { change, history, limits, toolsText, summarize } from "../../../src/console/assets/houseRules/facts.js";
import { view } from "../../../src/console/assets/houseRules/view.js";
import { acts } from "../../../src/console/assets/houseRules/acts.js";
import { checkView, person, states } from "./selfChecks.js";

const daily = { maxLlmRequests: 301, maxToolExecutes: { WRITE_LOW: 0, WRITE_HIGH: 10, DEPLOY: 2 } };
const config = { budgets: { version: 1, perAgent: { default: { daily }, "<b>": { daily } } } };

test("show the stored number, including zero, without claiming the signature was checked", () => {
  expect(limits(config)).toEqual({ asks: 301, small: 0, big: 10 });
  expect(limits(null)).toEqual({});
  const updated = change(config, "small", 20);
  expect(updated.budgets.perAgent.default.daily.maxToolExecutes.WRITE_LOW).toBe(20);
  expect(updated.budgets.perAgent["<b>"]).toEqual({ daily });
  expect(limits(config).small).toBe(0);
  expect(() => change(config, "asks", 0)).toThrow();
  expect(toolsText({ integrity: { status: "untrusted" }, total: 0 })).toContain("Until it is signed again");
  expect(toolsText({ integrity: { status: "trusted" }, total: 1 })).toContain("1 tool.");
  expect(toolsText({ integrity: { status: "trusted" }, total: 100 })).toContain("100 tools.");
  expect(toolsText(null)).toContain("cannot read");
});
test("the last rule set may differ from the rules now", () => {
  expect(history([])).toBeUndefined();
  const entry = { type: "POLICY_PACK_APPLIED", artifact: { id: "example" }, agentId: "default", ts: 100 };
  expect(history([entry, { ...entry, ts: 50 }])).toEqual(entry);
  expect(summarize({ files: [{ changed: true, path: "/private/name/budgets.yaml" }] })).toBe("Different now — budgets.yaml.");
  expect(summarize(null)).toContain("cannot compare");
});
test("framed limits open for readers but only owners can choose another number", () => {
  for (const state of states) checkView(view({ me: person, config, ...state }), "house-rules", acts);
  const page = checkView(view({ me: person, config, open: "asks" }), "house-rules", acts);
  expect(page).toContain("301");
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("Not checked");
  expect(page).toContain('data-act="limit"');
  for (const roles of [["VIEWER"],["APPROVER"],["AUDITOR"],["OPERATOR"]]) {
    const text = String(view({ me: { roles }, config, open: "asks" }));
    expect(text).not.toContain('data-act="limit"');
    if (roles.includes("APPROVER")) expect(text).not.toContain("301");
  }
  const packs = Array.from({ length: 100 }, (_, id) => ({ id: String(id), name: "<b>", riskTier: "high" }));
  checkView(view({ me: person, config, open: "sets", packs }), "house-rules", acts);
  expect(String(view({ me: person, config: null }))).toContain("cannot read");
  expect(String(view({ me: person, config, readOnly: true, open: "small" }))).not.toContain('data-act="limit"');
});
