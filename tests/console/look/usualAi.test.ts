import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CLAUDE, GPT, clinic, withChat } from "./clinic.js";
import { BUSY_MAC, startBrowser } from "./standIn.js";

let browser: Browser;
beforeAll(async () => { browser = await startBrowser(); }, BUSY_MAC);
afterAll(async () => { await browser.close(); });
const who = /^Which AI answers: /;
const claude = { provider: CLAUDE.provider, model: CLAUDE.model }, gpt = { provider: "openai-responses", model: GPT.model };

test("a new browser begins with the person's usual AI, and one press makes another AI the usual one", async () => {
  const chats = clinic({ order: [claude] });
  await withChat(browser, async ({ page }) => {
    const answers = page.getByRole("button", { name: who });
    expect(await answers.getAttribute("aria-label")).toBe("Which AI answers: claude-opus-5-6");
    await answers.click();
    const usual = page.getByRole("dialog").getByRole("button", { name: /^Make this my usual AI/ });
    expect(await usual.count()).toBe(0); // it is already the first one
    await page.getByRole("dialog").getByRole("button", { name: "All AIs of OpenAI" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^GPT-5\.5/ }).first().click();
    // The choice for this one chat outlives a reload.
    await page.reload();
    await answers.click();
    await usual.click();
    await page.locator("#toast").getByText("GPT answers first in every new chat now.").waitFor();
    expect(chats.order).toEqual([gpt, claude]);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload();
    expect(await answers.getAttribute("aria-label")).toBe("Which AI answers: gpt-5.5");
  }, { chats, knows: [], at: "?chat=new" });
}, BUSY_MAC);

test("a new chat says it when the usual AI cannot answer", async () => {
  const chats = clinic({ order: [{ provider: "mistral", model: "mistral-large" }, claude] });
  await withChat(browser, async ({ page }) => {
    await page.getByText("Mistral is your usual AI. AMC has no key for it now, so Claude answers.").waitFor();
  }, { chats, at: "?chat=new" });
}, BUSY_MAC);
