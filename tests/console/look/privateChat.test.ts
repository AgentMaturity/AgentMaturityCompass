import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A private chat: the page says what happens with the words before the first question, and only a press ends it. */
const PRIVATE = { "chat.private": true };
const box = (page: Page) => page.getByRole("dialog"), note = (page: Page) => page.getByRole("note").filter({ hasText: "Private chat" });
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
async function begin(page: Page, words: string): Promise<void> {
  await button(page, "New private chat").click();
  await note(page).waitFor();
  await page.getByRole("textbox", { name: "Your message" }).fill(words);
  await button(page, "Send").click();
  await page.getByText("This is a made-up answer.", { exact: true }).waitFor();
}

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a private chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("its first line says what goes and what stays, and End it takes the words", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      expect(await note(page).count()).toBe(0);
      await button(page, "New private chat").click();
      await note(page).waitFor();
      expect(await note(page).innerText()).toContain("The words of this chat go when you end it. Until then they stand sealed on this computer, as in every chat.");
      await picture(page, "private-new-1440-dark");
      await button(page, "How the AI works in this chat").click();
      await box(page).getByRole("link", { name: "All settings" }).waitFor();
      expect(await box(page).getByRole("button", { name: "Use for all new chats" }).count()).toBe(0); // it is never a usual choice
      await page.keyboard.press("Escape");
      await page.getByRole("textbox", { name: "Your message" }).fill("The secret garden");
      await button(page, "Send").click();
      await page.getByText("This is a made-up answer.", { exact: true }).waitFor();
      const chat = [...chats.chats.values()].at(-1)!;
      expect(chat.view.settings).toEqual(PRIVATE);
      await note(page).waitFor();
      await picture(page, "private-open-1440-dark");
      await button(page, "Name, save or remove this chat").click();
      expect(await box(page).getByRole("button", { name: /^(Close for good|Delete this chat)/ }).count()).toBe(0);
      expect(await box(page).getByRole("button", { name: /^End it/ }).count()).toBe(1);
      await picture(page, "private-menu-1440-dark");
      await page.keyboard.press("Escape");
      await note(page).getByRole("button", { name: "End it" }).click();
      await page.getByRole("heading", { name: "End this private chat?" }).waitFor();
      await box(page).getByRole("button", { name: "End it" }).click();
      await expect.poll(() => page.locator("#toast").innerText()).toContain("The private chat has ended, and its words are gone.");
      expect(chat).toMatchObject({ gone: true });
      expect(await page.locator(".c-list").innerText()).not.toContain("The secret garden");
    }, { chats });
  });

  test("after the window was closed the page shows it and ends nothing before the press", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      await begin(page, "The secret garden");
      const chat = [...chats.chats.values()].at(-1)!;
      await page.locator(".c-list .c-open", { hasText: "Holiday opening hours" }).click();
      await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
      await page.reload();
      await page.getByText("A private chat is still open:").waitFor();
      expect([chat.gone, chat.view.archived]).toEqual([undefined, false]);
      await picture(page, "private-still-1440-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await picture(page, "private-still-390-light");
      await button(page, "End it now").click();
      await page.getByRole("heading", { name: "End this private chat?" }).waitFor();
      expect(chat.gone).toBeUndefined();
      await picture(page, "private-end-390-light");
      await box(page).getByRole("button", { name: "End it" }).click();
      await expect.poll(() => chat.gone).toBe(true);
      await expect.poll(() => page.getByText("A private chat is still open:").count()).toBe(0);
    }, { chats });
  });

  test("a copy for another AI is private too", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      await begin(page, "The secret garden");
      await button(page, /^Which AI answers/).click();
      await box(page).getByRole("button", { name: /GPT-5\.5/ }).click();
      await page.getByRole("textbox", { name: "Your message" }).fill("And the key?");
      await button(page, "Send").click();
      await expect.poll(() => page.locator(".c-turn").count(), { timeout: 20_000 }).toBe(2);
      const chat = [...chats.chats.values()].at(-1)!;
      await expect.poll(() => [...chats.chats.values()].at(-1)!.view.provider).toBe("openai");
      expect([...chats.chats.values()].at(-1)!.view.settings ?? chat.view.settings).toEqual(PRIVATE);
    }, { chats });
  });
});
