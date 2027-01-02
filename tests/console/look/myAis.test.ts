// The person's own AIs: the menu in Chat, their names, and one AI for each kind of work.
import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { kinds } from "../../../src/console/assets/chat/kinds.js";
import { CLAUDE, GPT, QWEN, clinic, withChat } from "./clinic.js";
import { answer } from "./connectionsStandIn.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";

const claude = { provider: CLAUDE.provider, model: CLAUDE.model }, gpt = { provider: GPT.provider, model: GPT.model }, qwen = { provider: QWEN.provider, model: QWEN.model };
const small = { provider: "anthropic", model: "claude-small", called: "Quick one" };

test("only a kind of work with an AI of its own has a button", () => {
  expect(kinds({ can: { start: { ais: [claude, gpt] } }, ai: claude, kind: "" })).toBe(false);
  expect(kinds({ can: {}, ai: null, kind: "" })).toBe(false);
  const drawn = String(kinds({ can: { start: { ais: [], work: { data: gpt, code: claude } } }, ai: claude, kind: "code" }));
  expect([...drawn.matchAll(/aria-pressed="(\w+)">(\w+)</g)].map(([, on, name]) => [name, on])).toEqual([["Code", "true"], ["Data", "false"]]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("my own AIs", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); }, BUSY_MAC);
  afterAll(async () => { await browser.close(); });

  test("the menu shows the own AIs with the real name below, and a press on Code takes the AI for code", async () => {
    const chats = clinic({ order: [claude, small], work: { write: claude, code: qwen, plan: { provider: "mistral", model: "mistral-large" } } });
    await withChat(browser, async ({ page }) => {
      const kinds = page.getByRole("group", { name: "What kind of work is it?" }), who = page.getByRole("button", { name: /^Which AI answers/ });
      expect(await kinds.getByRole("button").allInnerTexts()).toEqual(["Text", "Code", "Plan"]);
      await who.click();
      const rows = page.getByRole("dialog").locator('[data-act="take"]');
      await expect.poll(() => rows.count()).toBe(4);
      expect(await rows.nth(2).innerText()).toContain("GPT");
      expect(await rows.nth(3).innerText()).toContain(qwen.model);
      expect(await rows.nth(1).innerText()).toMatch(/^Quick one\s+claude-small · Your words go to Anthropic/);
      await rows.nth(1).click();
      expect(await who.getAttribute("aria-label")).toBe("Which AI answers: Quick one");

      await kinds.getByRole("button", { name: "Plan" }).click();
      await page.getByText("The AI for plans has no key now. Quick one answers.").waitFor();
      await kinds.getByRole("button", { name: "Code" }).click();
      await page.waitForFunction(() => document.querySelector('.c-kinds [data-val="code"]')?.getAttribute("aria-pressed") === "true");
      expect(await kinds.locator('[aria-pressed="true"]').count()).toBe(1);
      await page.locator("#c-in").fill("Hello");
      await page.locator("#c-in").press("Enter");
      await page.getByText("This is a made-up answer.").first().waitFor();
      expect(await kinds.count()).toBe(0);
      const asked = JSON.stringify(chats.sent);
      expect(asked).toContain(qwen.model);
      expect(asked).not.toContain("Quick one");
    }, { chats, at: "?chat=new" });
  });

  test("Connections puts an AI into the menu, names it, and takes it out", async () => {
    let order: object[] = [];
    await withLook(browser, async ({ page, console: base }) => {
      await page.route("**/api/v1/about-you", async (route) => {
        const about = () => ({ order, work: {}, companies: [], hiddenFrom: [], on: true, allowed: true });
        if (route.request().method() === "PATCH") {
          const { was, is } = route.request().postDataJSON().order;
          expect(was).toEqual(order);
          order = is;
        }
        await route.fulfill({ json: { ok: true, data: about() } });
      });
      await page.goto(base + "/integrations?open=key%3Aanthropic");
      const inMenu = page.getByRole("switch", { name: `Show ${claude.model} in my chat menu` });
      expect(await inMenu.getAttribute("aria-checked")).toBe("false");
      await inMenu.click();
      await page.locator("#main").getByText("Claude is in your chat menu, in place 1.").waitFor();
      expect(order).toEqual([claude]);
      await page.getByLabel("Your own name for it").fill("For letters");
      await page.getByRole("button", { name: "Save the name" }).click();
      await page.locator("#main").getByText(`${claude.model} is called For letters now.`).waitFor();
      expect(order).toEqual([{ ...claude, called: "For letters" }]);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await inMenu.click();
      await page.locator("#main").getByText("For letters is out of your chat menu.").waitFor();
      expect(order).toEqual([]);
    }, {}, { instead: answer, chat: clinic({ providerModels: { anthropic: [{ id: claude.model }] } }) });
  });

  test.each([true, false])("taking a remembered AI out of the chat menu updates its order only if listed (%s)", async listed => {
    await withLook(browser, async ({ page, console: base }) => {
      let order = listed ? [claude] : [], writes = 0;
      await page.route("**/api/v1/about-you", async route => {
        if (route.request().method() === "PATCH") {
          writes++;
          order = route.request().postDataJSON().order.is;
        }
        await route.fulfill({ json: { ok: true, data: { order, work: {}, companies: [], hiddenFrom: [], on: true, allowed: true } } });
      });
      await page.addInitScript(ai => localStorage.setItem("amc-chat-ais", JSON.stringify([ai])), { ...claude, name: "", leaves: null, pictures: null });
      await page.goto(base + "/integrations?open=key%3Aanthropic");
      const toggle = page.getByRole("switch", { name: `Show ${claude.model} in my chat menu` });
      await toggle.waitFor();
      expect(await toggle.getAttribute("aria-checked")).toBe("true");
      await toggle.click();
      await page.getByText("Claude is out of your chat menu.").first().waitFor();
      expect(await page.evaluate(() => localStorage.getItem("amc-chat-ais"))).toBe("[]");
      expect(writes).toBe(Number(listed));
      expect(order).toEqual([]);
    }, {}, { instead: answer, chat: clinic() });
  });
});

