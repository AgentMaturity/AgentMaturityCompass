import { test, expect } from "vitest";
import { change } from "../../../src/console/assets/houseRules/facts.js";
import { data, ok, screen, press } from "./selfBrowser.js";
import { BUSY_MAC, startBrowser, withLook, type Answers } from "./standIn.js";

const daily = { maxLlmRequests: 500, maxLlmTokens: 5000000, maxCostUsd: null, maxToolExecutes: { WRITE_LOW: 50, WRITE_HIGH: 5 } };
const budgets = { version: 1, perAgent: { default: { daily, perMinute: { maxLlmRequests: 60, maxLlmTokens: 200000 } } } };
test("changing the questions limit preserves the token limit", () => {
  expect(change({ budgets }, "asks", 250).budgets.perAgent.default.daily.maxLlmTokens).toBe(5000000);
});

function houseRules(): Partial<Answers> {
  let config = { budgets }, digest = "a".repeat(64), edits = 0;
  const ruleDigest = "b".repeat(64);
  let allowed = true;
  const before = { requiredApprovals: 2, ttlMinutes: 15, rolesAllowed: ["OWNER","APPROVER"], requireDistinctUsers: true };
  return { instead(path, method) {
    if (path === "/api/v1/policy/allowed-ais") {
      if (method === "POST") allowed = false;
      const choice = { provider: "ollama", name: "Ollama", onThisComputer: true };
      return data({ state: "ready", place: "US", registrySha256: (allowed ? "f" : "d").repeat(64), practice: true,
        canChange: true, deviceModel: null, vocabulary: ["US"], choices: [{ ...choice, project: false, allowed }],
        ais: allowed ? [{ ...choice, place: "US", id: "a4-ai-ollama", basisKind: null }] : [] });
    }
    if (path === "/budgets") return ok({ config, digest, agentId: "default" });
    if (path === "/api/v1/console/house-rules") return data({
      limits: { state: "signed", digest, ownNumbers: [], everyAgent: { questionsPerDay: config.budgets.perAgent.default.daily.maxLlmRequests,
        questionsPerMinute: 60, tokensPerDay: 5000000, tokensPerMinute: 200000, dollarsPerDay: null, actionsPerDay: daily.maxToolExecutes } },
      tools: { state: "signed", count: 0 }, places: { state: "missing", limited: false, hosts: [] }, filter: { state: "missing", mode: null },
      approvals: { state: "signed", digest: ruleDigest, kinds: { WRITE_HIGH: { votes: 2, minutes: edits === 2 ? 30 : 15,
        roles: edits === 2 ? [...before.rolesAllowed,"AUDITOR"] : before.rolesAllowed, twoPeople: true, twoPeopleStay: true } } }, files: [], ruleSet: null
    });
    if (path === "/api/v1/policy/approval/edit" && method === "POST") return data({
      actionClass: "WRITE_HIGH", before, after: { ...before, ttlMinutes: 30, rolesAllowed: [...before.rolesAllowed,"AUDITOR"] },
      weaker: ["Requests will stay open for 30 minutes.", "Auditors may also answer."],
      expectedDigest: ruleDigest, nextDigest: "c".repeat(64), previewDigest: "d".repeat(64), applied: ++edits === 2
    });
    if (path === "/api/v1/approvals/standing") return data({ smallChanges: null, steps: [] });
    if (path === "/api/v1/a4/options") return data({ workspace: { readOnly: false, start: { approvalSetup: "new" } } });

    if (path === "/budgets/apply" && method === "POST") {
      config = change(config, "asks", config.budgets.perAgent.default.daily.maxLlmRequests === 500 ? 1000 : 500);
      digest = (digest.startsWith("a") ? "e" : "a").repeat(64);
      return ok({ path: "budgets.yaml", digest, changed: [], auditEventId: "event" });
    }
    if (path === "/policy-packs/list") return ok({ packs: [{ id: "code", name: "Code Agent", riskTier: "high", description: "For code" }] });
    if (path === "/policy-packs/code/diff") return ok({ packId: "code", diff: { packId: "code", files: [
      { changed: true, path: "/private/budgets.yaml", beforeSha: "a", afterSha: "b" }], targetDiff: [] } });
    return false;
  } };
}

screen("house-rules", ".y-pill", houseRules, async ({ page }) => {
  await page.locator('[data-val="asks"]').first().click();
  const [request] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/budgets/apply")), press(page, "1,000")]);
  expect(request.postDataJSON().config.budgets.perAgent.default.daily.maxLlmRequests).toBe(1000);
  expect(request.postDataJSON().expectedDigest).toBe("a".repeat(64));
  await press(page, "Put it back");
  await page.locator("#main").getByText("It is 500 again.").waitFor();
  await page.locator('[data-val="sets"]').first().click();
  await press(page, "Compare Code Agent");
  const box = page.getByRole("dialog");
  expect(await box.innerText()).toContain("Agents lose their own limits");
  expect(await box.innerText()).not.toContain("/private");
  await press(page, "Keep the rules I have");
  await page.locator('[data-act="editRule"]').click();
  expect(await page.locator("#distinct").isChecked() && await page.locator("#distinct").isDisabled()).toBe(true);
  await page.fill("#minutes", "30");
  await page.check("#allow-AUDITOR");
  await press(page, "Preview change");
  await box.getByText("Yes, make it weaker").first().waitFor();
  expect(await box.getByText("Yes, make it weaker").count()).toBe(2);
  await page.check("#weaker-0");
  await press(page, "Save this rule");
  expect(await page.locator("#weaker-1").evaluate(input => input.matches(":invalid"))).toBe(true);
  await page.check("#weaker-1");
  const [save] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/approval/edit")), press(page, "Save this rule")]);
  expect(save.postDataJSON()).toEqual({ expectedDigest: "b".repeat(64), actionClass: "WRITE_HIGH", requiredApprovals: 2, ttlMinutes: 30, requireDistinctUsers: true,
    rolesAllowed: ["OWNER","APPROVER","AUDITOR"], confirmWeaker: true, confirmDigest: "d".repeat(64) });
  await page.locator("#main").getByText("waits 30 minutes").waitFor();
  await page.locator("#allowed-ais").getByRole("button", { name: "Change" }).click();
  await page.uncheck("#sw-ollama");
  await press(page, "Next");
  const [list] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/allowed-ais") && r.method() === "POST"),
    press(page, "I checked this. Save it")]);
  expect(list.postDataJSON()).toEqual({ expectedRegistrySha256: "f".repeat(64), ais: [], addresses: {}, clientRequestId: expect.any(String) });
  await page.getByText("No company or local program is allowed yet.").waitFor();
}, async page => {
  await page.locator('[data-val="asks"]').first().click();
  await page.getByRole("heading", { name: "How often may one agent ask an AI in one day?" }).waitFor();
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("House rules shows each vote and lets the owner use the new AI list without reloading", { timeout: BUSY_MAC }, async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser, async ({ page, console: base, answers }) => {
      const other = answers.instead, approvalRequestId = "apprreq_" + "a".repeat(32);
      const ai = { id: "a4-ai-lmstudio", provider: "lmstudio", name: "LM Studio", onThisComputer: true, place: "US", basisKind: null };
      let yes = 0, navigations = 0;
      const writes: string[] = [];
      answers.instead = (path, method) => {
        if (path !== "/api/v1/policy/allowed-ais") return other?.(path, method) ?? false;
        if (method !== "GET") writes.push(method);
        return data({ state: "ready", place: "US", registrySha256: "f".repeat(64), needsYes: true, canChange: true, ais: [],
          choices: [{ ...ai, project: false, allowed: false }], vocabulary: ["US"], practice: false, deviceModel: null,
          waiting: { approvalRequestId, askedBy: "owner", status: yes === 2 ? "QUORUM_MET" : "PENDING", yes, needed: 2,
            ais: [ai], added: [ai.provider], removed: [] } });
      };
      page.on("request", request => { if (request.isNavigationRequest()) navigations++; });
      await page.clock.install();
      await page.goto(base + "/house-rules#allowed-ais");
      const list = page.locator("#allowed-ais");
      const votes = (count: number) => list.getByText(`owner asked to allow LM Studio. ${count} of 2 people said yes.`, { exact: true });
      const use = list.getByRole("button", { name: "Use the new list", exact: true });
      await votes(0).waitFor();
      expect(await use.count()).toBe(0);
      yes = 1;
      await page.clock.fastForward(30_000);
      await votes(1).waitFor();
      expect(await use.count()).toBe(0);

      await page.locator('.y-pill[data-val="asks"]').click();
      await page.locator("#dailyNumber").fill("750");
      await page.locator('[data-act="editRule"]').click();
      const minutes = page.getByRole("dialog").locator("#minutes");
      await minutes.fill("45");
      await page.clock.fastForward(30_000);
      expect(await minutes.inputValue()).toBe("45");
      await press(page, "Cancel");
      expect(await page.locator("#dailyNumber").inputValue()).toBe("750");
      await page.locator("#drawer").getByRole("button", { name: "Close" }).click();

      yes = 2;
      await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await votes(2).waitFor();
      await use.waitFor();
      expect(await use.isEnabled()).toBe(true);
      expect(await use.getAttribute("data-val")).toBe(approvalRequestId);
      expect(navigations).toBe(1);
      expect(writes).toEqual([]);
    }, {}, houseRules());
  } finally { await browser.close(); }
});
