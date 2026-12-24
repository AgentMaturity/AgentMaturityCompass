import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** The list of chats beside the chat: a person can hide it, bring it back and choose its width. */
const column = (page: Page) => page.locator(".c-list");
const chatsButton = (page: Page) => page.getByRole("button", { name: "Chats", exact: true });

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the column with the list of chats", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("the handle hides the list, a reload keeps it hidden, and Chats brings it back", () => withChat(browser, async ({ page, chats }) => {
    await picture(page, "column-1440-dark");
    await page.getByRole("button", { name: "Hide the list of your chats" }).click();
    await column(page).waitFor({ state: "hidden" });
    expect(await chatsButton(page).evaluate((one) => one === document.activeElement)).toBe(true);
    expect(chats.settings.values).toMatchObject({ "list.hidden": true });
    await page.reload();
    await chatsButton(page).waitFor();
    expect(await column(page).isVisible()).toBe(false);
    await picture(page, "column-hidden-1440-dark");
    await chatsButton(page).click();
    await column(page).waitFor();
    expect(await page.getByRole("button", { name: "Hide the list of your chats" }).evaluate((one) => one === document.activeElement)).toBe(true);
    expect(await page.getByRole("dialog").count()).toBe(0);
  }));

  test("narrow, normal and wide", () => withChat(browser, async ({ page, chats }) => {
    const width = async () => Math.round((await column(page).boundingBox())!.width);
    const normal = await width();
    chats.settings.values = { "list.width": "narrow" };
    await page.reload();
    await expect.poll(width).toBeLessThan(normal);
    await picture(page, "column-narrow-1440-dark");
    chats.settings.values = { "list.width": "wide" };
    await page.reload();
    await expect.poll(width).toBeGreaterThan(normal);
  }));

  test("a small window keeps its box, also when the list is hidden", () => {
    const chats = clinic({ settings: new SettingsStandIn({ values: { "list.hidden": true, "list.width": "wide" } }) });
    return withChat(browser, async ({ page }) => {
      await chatsButton(page).click();
      await page.getByRole("dialog").getByRole("button", { name: "New chat" }).waitFor();
      expect(await page.getByRole("button", { name: "Hide the list of your chats" }).isVisible()).toBe(false);
      expect(chats.settings.values).toMatchObject({ "list.hidden": true });
      await picture(page, "column-box-390-dark");
    }, { chats, options: { viewport: { width: 390, height: 844 } } });
  });
});
