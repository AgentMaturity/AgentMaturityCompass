import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** Answers that nobody has read yet: a dot in the list, a button to the next one, and "Mark as unread". */
const HOURS = "Holiday opening hours", RULES = "Explain the new vaccine rules";
const row = (page: Page, name: string) => page.locator(".c-list .c-open", { hasText: name });
const dots = (page: Page) => page.locator(".c-list .c-dot").count();
const seen = (marks: object | null) => Object.values(marks ?? {}).filter((mark) => mark.seen !== undefined).length;

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("answers that nobody has read yet", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("an old list has no dots. An answer that comes while another chat is open gets one, until somebody opens it", () => {
    const chats = clinic({ say: () => ({ text: "Here is the answer.", pace: 250, piece: 1 }) });
    return withChat(browser, async ({ page }) => {
      expect(await dots(page)).toBe(0);
      expect(seen(chats.marks)).toBe(0);
      await page.getByRole("textbox", { name: "Your message" }).fill("One more thing?");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect.poll(() => seen(chats.marks)).toBe(1);
      await row(page, RULES).click();
      await page.getByRole("button", { name: "1 new answer" }).waitFor({ timeout: 20_000 });
      expect(await row(page, HOURS).innerText()).toContain("Not read yet:");
      expect(await dots(page)).toBe(1);
      await picture(page, "news-dot-1440-dark");
      await page.reload();
      await page.getByRole("button", { name: "1 new answer" }).click();
      await page.getByText("Here is the answer.", { exact: true }).waitFor();
      await expect.poll(() => dots(page)).toBe(0);
      await expect.poll(() => seen(chats.marks)).toBe(0);
    }, { chats });
  });

  test("an answer that the person watched gets no dot, and Mark as unread gives one that stays until the chat is opened again", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      await page.getByRole("textbox", { name: "Your message" }).fill("One more thing?");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText("This is a made-up answer.", { exact: true }).waitFor();
      await expect.poll(() => seen(chats.marks)).toBe(0);
      expect(await dots(page)).toBe(0);
      await picture(page, "news-none-1440-dark");
      await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Mark as unread" }).click();
      await expect.poll(() => dots(page)).toBe(1);
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Chats", exact: true }).click();
      await picture(page, "news-dot-390-light");
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1440, height: 900 });
      await row(page, RULES).click();
      await page.getByRole("heading", { name: RULES }).first().waitFor();
      expect(await dots(page)).toBe(1);
      await row(page, HOURS).click();
      await expect.poll(() => dots(page)).toBe(0);
      await expect.poll(() => seen(chats.marks)).toBe(0);
    }, { chats });
  });

  test("with Pro the list shows only the chats with a new answer", () => {
    const chats = clinic({ settings: new SettingsStandIn({ values: { "look.depth": "pro" } }) }), rules = [...chats.chats.values()].find(({ view }) => view.title === RULES)!;
    chats.marks = { [rules.view.taskId]: { seen: 0 } };
    return withChat(browser, async ({ page }) => {
      await page.getByRole("button", { name: /^Show: / }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Only new answers" }).click();
      expect(await page.locator(".c-list .c-open strong").allInnerTexts()).toEqual([expect.stringContaining(RULES)]);
    }, { chats });
  });
});
