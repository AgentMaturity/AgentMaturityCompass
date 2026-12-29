import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook, withWindow } from "./standIn.js";

pageIsThere("house-rules", "houseRules");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  test("a moved AI leads from the chat and its menu to a fresh review in House rules", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, answers, console: base }) => {
        const addressChange = "LM Studio has a different address from the one on the list. An owner can renew the list.";
        const ai = { provider: "lmstudio", name: "LM Studio", onThisComputer: true };
        answers.chat.order = [{ provider: ai.provider, model: "firm" }];
        await page.route("**/api/v1/native-tasks/options**", async route => {
          const response = await route.fetch();
          const json = await response.json() as { data: { providers: { id: string }[] } };
          const providers = json.data.providers.map(row => row.id === ai.provider ? { ...row, refused: "rules", addressChange } : row);
          await route.fulfill({ response, json: { ...json, data: { ...json.data, providers } } });
        });
        const data = (body: object) => ({ status: 200, body: { ok: true, data: body } });
        answers.instead = path => {
          if (path === "/api/v1/a4/options") return data({ workspace: { readOnly: false } });
          if (path === "/budgets") return { status: 200, body: { agentId: "default", config: {}, digest: "a".repeat(64) } };
          if (path === "/api/v1/console/house-rules") return data({ limits: { state: "missing" }, tools: { state: "missing" },
            places: { state: "missing" }, filter: { state: "missing" }, approvals: { state: "missing" }, files: [], ruleSet: null });
          if (path !== "/api/v1/policy/allowed-ais") return false;
          return data({ state: "ready", place: "US", needsYes: true, registrySha256: "f".repeat(64), canChange: true,
            practice: true, vocabulary: ["US"], choices: [{ ...ai, project: false, allowed: false }],
            ais: [{ ...ai, addressChange, id: "a4-ai-lmstudio", place: "US", basisKind: null, onThisComputer: false }] });
        };
        await page.goto(base + "/chat?chat=new");
        const notice = page.locator(".c-start [role=status]").filter({ hasText: addressChange });
        expect(await notice.getByRole("link").getAttribute("href")).toBe("./house-rules#allowed-ais");
        await page.getByRole("button", { name: /^Which AI answers/ }).click();
        const menu = page.getByRole("dialog");
        await menu.getByText(addressChange, { exact: false }).first().waitFor();
        await menu.getByRole("link", { name: "Open House rules" }).click();
        const list = page.locator("#allowed-ais");
        await list.getByText(addressChange).waitFor();
        await list.getByRole("button", { name: "Change" }).click();
        expect(await page.locator("#sw-lmstudio").isChecked()).toBe(true);
        await page.locator('[data-act="switch-next"]').click();
        await page.getByRole("button", { name: "I checked this. Ask them" }).waitFor();
      }, { viewport: { width: 1440, height: 900 } });
    } finally { await browser.close(); }
  }, BUSY_MAC);

  test("a rejected change opens with the proposed reason, and a removal needs no vote", async () => {
    const browser = await startBrowser();
    try {
      for (const width of [1366, 720]) for (const colorScheme of ["dark", "light"] as const) {
        await withLook(browser, async ({ page, answers, console: base }) => {
          const ai = { id: "a4-ai-anthropic", provider: "anthropic", name: "Anthropic", onThisComputer: false, place: "US", basisKind: null };
          const next = { ...ai, place: "DE", basisKind: "contract", reference: "Schedule B", reviewedBy: "Lee" };
          const data = (body: object) => ({ status: 200, body: { ok: true, data: body } });
          answers.instead = path => {
            if (path === "/api/v1/a4/options") return data({ workspace: { readOnly: false } });
            if (path === "/budgets") return { status: 200, body: { agentId: "default", config: {}, digest: "a".repeat(64) } };
            if (path === "/api/v1/console/house-rules") return data({ limits: { state: "missing" }, tools: { state: "missing" },
              places: { state: "missing" }, filter: { state: "missing" }, approvals: { state: "missing" }, files: [], ruleSet: null });
            if (path !== "/api/v1/policy/allowed-ais") return false;
            return data({ state: "ready", place: "US", needsYes: true, ais: [ai], registrySha256: "f".repeat(64),
              canChange: true, deviceModel: null, practice: false, vocabulary: ["US"], choices: [{ ...ai, project: false, allowed: true }],
              waiting: { approvalRequestId: "apprreq_" + "a".repeat(32), askedBy: "Jo", status: "DENIED", note: "Read the contract.",
                ais: [next], added: [], removed: [], yes: 0, needed: 2 } });
          };
          await page.goto(base + "/house-rules#allowed-ais");
          await page.getByRole("button", { name: "Ask again" }).press("Enter");
          expect(await page.locator("#sw-anthropic-reference").inputValue()).toBe("Schedule B");
          await page.locator('[data-act="switch-next"]').press("Enter");
          await page.getByRole("button", { name: "I checked this. Ask them" }).waitFor();
          expect(await page.locator("#pop").innerText()).toContain("Changed");
          await page.getByRole("button", { name: "Back", exact: true }).press("Enter");
          await page.locator("#sw-anthropic").press("Space");
          await page.locator('[data-act="switch-next"]').press("Enter");
          await page.getByRole("button", { name: "I checked this. Save it" }).waitFor();
          expect(await page.locator("#pop").innerText()).toContain("No longer allowed: Anthropic");
          expect(await page.locator("#pop").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        }, { colorScheme, viewport: { width, height: 768 } });
      }
    } finally { await browser.close(); }
  }, BUSY_MAC);

  test("an owner changes a place, two other people decide, and the owner publishes only the reviewed list", async () => {
    const { aiReviewWorkspace } = await import("../../a4/aiReviewFixture.js");
    const { cleanupGovernanceFixtures } = await import("../../governor/governanceFixture.js");
    const { activeUserRecord, createSession } = await import("../../../src/auth/authApi.js");
    const { startStudioApiServer } = await import("../../../src/studio/studioServer.js");
    const { workspace, alice, bob, audrey } = aiReviewWorkspace([{ provider: "anthropic", jurisdiction: "US" }]);
    const server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
    const browser = await startBrowser();
    try {
      const house = server.url + "/console/house-rules#allowed-ais";
      let link = "";
      for (const [i, who] of [alice, bob, audrey, alice].entries()) {
        const width = i === 1 || i === 3 ? 720 : 1366;
        await withWindow(browser, server.url, async ({ page, context }) => {
          const session = createSession({ workspace, user: activeUserRecord(workspace, who.userId)! });
          await context.addCookies([{ name: "amc_session", value: session.token, url: server.url }]);
          await page.goto(who === alice ? house : link);
          const press = (name: string) => page.getByRole("button", { name, exact: true }).press("Enter");
          if (i === 0) {
            await page.locator('[data-act="change-ais"]').press("Enter");
            await page.locator('[data-val="anthropic:where:another"]').press("Enter");
            await page.locator("#sw-anthropic-code").fill("DE");
            await page.locator('[data-val="anthropic:kind:contract"]').press("Enter");
            await page.locator("#sw-anthropic-reference").fill("Schedule B");
            await page.locator("#sw-anthropic-reviewedBy").fill("Lee");
            await press("Next");
            await press("I checked this. Ask them");
            link = await page.locator('#allowed-ais a').evaluate((el: HTMLAnchorElement) => el.href);
          } else {
            const paper = page.locator(".switch-paper");
            await paper.waitFor();
            expect(await paper.innerText()).toContain("Checked by Lee");
            expect(await paper.innerText()).toContain("Changed");
            await picture(page, "ai-list-" + i);
            if (who === alice) {
              await press("Use the new list");
              await page.locator("#main").getByText("The list of AIs has changed for every agent.").waitFor();
              expect(await page.locator("#allowed-ais").innerText()).not.toContain("Read the request");
            } else {
              expect(await page.locator("h1").innerText()).toBe("Change where Anthropic may answer");
              await press("Yes, approve");
              await press("Record decision");
              await page.locator("#main").getByText("You said yes.", { exact: true }).waitFor();
            }
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        }, { viewport: { width, height: 768 }, colorScheme: width === 720 ? "light" : "dark" });
      }
    } finally { await browser.close(); await server.close(); cleanupGovernanceFixtures(); }
  }, 4 * BUSY_MAC);
}
