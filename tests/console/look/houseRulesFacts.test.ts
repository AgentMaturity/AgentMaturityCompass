import { expect, test } from "vitest";
import { change, limits, priceWarning, toolsText, lastSet, destinations, traffic } from "../../../src/console/assets/houseRules/facts.js";
import { view } from "../../../src/console/assets/houseRules/view.js";
import { acts } from "../../../src/console/assets/houseRules/acts.js";
import { checkView, person, states } from "./selfChecks.js";

const daily = { maxLlmRequests: 301, maxToolExecutes: { WRITE_LOW: 0, WRITE_HIGH: 10, DEPLOY: 2 } };
const config = { budgets: { version: 1, perAgent: { default: { daily }, "<b>": { daily } } } };

test("show the stored number, including zero, without claiming the signature was checked", () => {
  expect(limits(config)).toEqual({ asks: 301, small: 0, big: 10 });
  expect(change(config, "tokens", 20_000_000).budgets.perAgent.default.daily.maxLlmTokens).toBe(20_000_000);
  expect(() => change(config, "tokens", 0)).toThrow();
  expect(limits(null)).toEqual({});
  const updated = change(config, "small", 20);
  expect(updated.budgets.perAgent.default.daily.maxToolExecutes.WRITE_LOW).toBe(20);
  expect(updated.budgets.perAgent["<b>"]).toEqual({ daily });
  expect(limits(config).small).toBe(0);
  expect(() => change(config, "asks", 0)).toThrow();
  expect(toolsText({ state: "not signed", count: 0 })).toContain("Until it is signed again");
  expect(toolsText({ state: "signed", count: 1 })).toContain("1 tool.");
  expect(toolsText({ state: "signed", count: 100 })).toContain("100 tools.");
  expect(toolsText(null)).toContain("cannot read");
});
test("the last rule set may differ from the rules now", () => {
  expect(lastSet(null)).toContain("cannot identify");
  const show = (extra: object) => String(view({ me: person, house: { ...house, ruleSet: null, ...extra } }));
  expect(show({ noRuleSet: true })).toContain("No rule set was used in this folder yet.");
  for (const extra of [{}, { noRuleSet: false }, { noRuleSet: "true" }])
    expect(show(extra)).toContain("AMC cannot identify a previous rule set.");
  expect(lastSet({ name: "Example", at: 100, agentId: "default", changedSince: ["budgets.yaml"] })).toContain("Different now — budgets.yaml.");
  expect(destinations({ state: "signed", hosts: ["a.b"], limited: true })).toContain("a.b");
  expect(destinations({ state: "missing", limited: false })).toContain("no limit");
  expect(destinations({ state: "signed", hosts: ["stub.invalid"], limited: true }, true)).toBe("Rules limit where data may go.");
  expect(traffic({ state: "signed", mode: "warn" })).toContain("warns");
});
const digest = "a".repeat(64);
const approval = { votes: 2, minutes: 15, roles: ["OWNER","APPROVER"], twoPeople: true };
const house = { limits: { state: "signed", digest, everyAgent: { questionsPerDay: 301, actionsPerDay: daily.maxToolExecutes }, ownNumbers: ["<b>"] },
  approvals: { state: "signed", digest, kinds: { WRITE_HIGH: approval } }, files: [{ path: ".amc/tools.yaml", state: "signed" }] };
test("all roles can read verified rules, owners can review each weakening separately", () => {
  const page = checkView(view({ me: { ...person, nativeCsrfToken: "proof" }, house }), "house-rules", acts);
  expect(page).toContain("Make a change that is hard to undo");
  expect(page).toContain("waits 15 minutes");
  expect(page).toContain('data-act="editRule"');
  const unsigned = String(view({ me: person, house: { ...house, limits: { ...house.limits, state: "not signed" } } }));
  expect(unsigned).not.toContain("301");
  expect(unsigned).toContain("cannot check");
});
test("framed limits open for readers but only owners can choose another number", () => {
  for (const state of states) checkView(view({ me: person, house, digest, config, ...state }), "house-rules", acts);
  const page = checkView(view({ me: person, house, digest, config, open: "asks" }), "house-rules", acts);
  expect(page).toContain("301");
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("Signed");
  expect(page).toContain('data-act="limit"');
  for (const roles of [["VIEWER"],["APPROVER"],["AUDITOR"],["OPERATOR"]]) {
    const text = String(view({ me: { roles }, house, digest, config, open: "asks" }));
    expect(text).not.toContain('data-act="limit"');
    expect(text).toContain("301");
  }
  const packs = Array.from({ length: 100 }, (_, id) => ({ id: String(id), name: "<b>", riskTier: "high" }));
  checkView(view({ me: person, house, digest, config, open: "sets", packs }), "house-rules", acts);
  expect(String(view({ me: person, config: null }))).toContain("cannot read");
  expect(String(view({ me: person, house, digest, config, readOnly: true, open: "small" }))).not.toContain('data-act="limit"');
});

import { editor, review, who } from "../../../src/console/assets/self/policy.js";
test("preview spells out the time, votes and roles, with a required check per warning", () => {
  expect(who({ ...approval, votes: 1 })).toBe("one owner or approver");
  expect(who({ ...approval, votes: 0 })).toBe("No one has to say yes");
  expect(who(approval)).toContain("two different people");
  expect(String(editor("WRITE_HIGH", approval))).toContain('value="15"');
  expect(String(editor("WRITE_HIGH", { ...approval, twoPeopleStay: true }))).toMatch(/checked\s+disabled aria-describedby="distinct-why"/);
  expect(String(editor("WRITE_HIGH", { ...approval, twoPeopleStay: true }))).toContain("AMC keeps this on for this kind.");
  expect(String(editor("WRITE_HIGH", { ...approval, twoPeople: false }))).not.toMatch(/id="distinct"[^>]*(checked|disabled)/);
  const before = { requiredApprovals: 2, rolesAllowed: ["OWNER"], ttlMinutes: 15, requireDistinctUsers: true };
  const text = String(review({ before, after: { ...before, ttlMinutes: 30 }, actionClass: "WRITE_HIGH", weaker: ["<b>", "More time"] }));
  expect(text).toContain("Approvals needed: 2. Time: 15 minutes.");
  expect(text).not.toContain("—");
  expect(text).toContain("30 minutes");
  expect(text).toContain("&lt;b&gt;");
  expect(text.match(/required type="checkbox"/g)).toHaveLength(2);
});

test("a dollar limit needs a signed price for the exact request", () => {
  const now = Date.UTC(2026, 11, 23);
  const bound = { providerId: "provider", model: "<b>", encoderId: "openai-chat", encoderVersion: 6,
    endpoint: "https://example.invalid", expiresAt: new Date(now + 1).toISOString() };
  expect(priceWarning(null, {}, now)).toBe("");
  expect(priceWarning(1, null, now)).toContain("signed price");
  expect(priceWarning(1, null, now)).not.toContain("none");
  expect(priceWarning(1, {}, now)).toContain("none");
  expect(priceWarning(1, { nativeUsdBounds: [bound] }, now + 1)).toContain("none");
  expect(priceWarning(1, { nativeUsdBounds: [bound] }, now)).not.toMatch(/none|<b>/);
  expect(priceWarning(1, { nativeUsdBounds: [bound, bound] }, now)).toContain("none");
  const capped = { ...house, limits: { ...house.limits, everyAgent: { ...house.limits.everyAgent, dollarsPerDay: 1 } } };
  const page = String(view({ me: person, house: capped, digest, config, open: "asks", at: now }));
  expect(page).toContain("signed price");
  expect(page.indexOf("signed price")).toBeLessThan(page.indexOf('data-act="limit"'));
  expect(page).toContain('href="./budgets"');
});

test("only an owner is offered the larger numbers, and only when AMC says that nobody chose the small ones", () => {
  const larger = { daily: { maxLlmRequests: 5000, maxLlmTokens: 100_000_000, maxToolExecutes: { WRITE_LOW: 1000, WRITE_HIGH: 300 } }, perMinute: {} };
  const first = { ...house, limits: { ...house.limits, everyAgent: { ...house.limits.everyAgent, tokensPerDay: 5_000_000 }, largerNumbers: larger } };
  const page = checkView(view({ me: person, house: first, digest, config, open: "tokens" }), "house-rules", acts);
  for (const words of ["5 million", "100 million tokens", "500 million", "called tokens", "Use the larger numbers", "300 commands"]) expect(page).toContain(words);
  expect(String(view({ me: person, house, digest, config }))).not.toContain("Use the larger numbers");
  for (const state of [{ me: { roles: ["VIEWER"] } }, { me: person, readOnly: true }, { me: person, digest: null }])
    expect(String(view({ house: first, digest, config, ...state }))).not.toContain('data-act="larger"');
});
