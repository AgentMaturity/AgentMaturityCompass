import { test, expect } from "vitest";
import { change } from "../../../src/console/assets/houseRules/facts.js";
import { data, ok, screen, press } from "./selfBrowser.js";

const daily = { maxLlmRequests: 500, maxLlmTokens: 5000000, maxCostUsd: null, maxToolExecutes: { WRITE_LOW: 50, WRITE_HIGH: 5 } };
const budgets = { version: 1, perAgent: { default: { daily, perMinute: { maxLlmRequests: 60, maxLlmTokens: 200000 } } } };
test("changing the questions limit preserves the token limit", () => {
  expect(change({ budgets }, "asks", 250).budgets.perAgent.default.daily.maxLlmTokens).toBe(5000000);
});

screen("house-rules", ".y-pill", () => {
  let config = { budgets };
  return { instead(path, method) {
    if (path === "/budgets") return ok({ config, agentId: "default" });
    if (path === "/api/v1/tools/list") return data({ integrity: { status: "trusted" }, total: 0, tools: [] });
    if (path === "/api/v1/policy/controls") return data({ status: "partial", families: [{ familyId: "approval-policy", integrity: "uninitialized", controls: [] }] });
    if (path === "/api/v1/a4/options") return data({ workspace: { readOnly: false, start: { approvalSetup: "new" } } });
    if (path === "/transparency/tail") return ok({ entries: [] });
    if (path === "/budgets/apply" && method === "POST") {
      config = change(config, "asks", config.budgets.perAgent.default.daily.maxLlmRequests === 500 ? 250 : 500);
      return ok({ path: "budgets.yaml" });
    }
    if (path === "/policy-packs/list") return ok({ packs: [{ id: "code", name: "Code Agent", riskTier: "high", description: "For code" }] });
    if (path === "/policy-packs/code/diff") return ok({ packId: "code", diff: { packId: "code", files: [
      { changed: true, path: "/private/budgets.yaml", beforeSha: "a", afterSha: "b" }], targetDiff: [] } });
    return false;
  } };
}, async ({ page }) => {
  await page.locator('[data-val="asks"]').first().click();
  const [request] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/budgets/apply")), press(page, "250")]);
  expect(request.postDataJSON().config.budgets.perAgent.default.daily.maxLlmRequests).toBe(250);
  await press(page, "Put it back");
  await page.getByText("It is 500 again.").waitFor();
  await page.locator('[data-val="sets"]').first().click();
  await press(page, "Compare Code Agent");
  const box = page.getByRole("dialog");
  expect(await box.innerText()).toContain("Agents lose their own limits");
  expect(await box.innerText()).not.toContain("/private");
  await press(page, "Keep the rules I have");
}, async page => {
  await page.locator('[data-val="asks"]').first().click();
  await page.getByRole("heading", { name: "How often may one agent ask an AI in one day?" }).waitFor();
});
