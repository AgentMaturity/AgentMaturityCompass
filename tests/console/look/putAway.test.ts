import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ChatStandIn } from "./chatStandIn.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A person takes chats out of the list without closing them, finds them again, and brings them back. */
const names = (page: Page) => page.locator(".c-list .c-open strong").allInnerTexts();
const box = (page: Page) => page.getByRole("dialog");
const toast = (page: Page) => expect.poll(() => page.locator("#toast").innerText());
const inMenu = async (page: Page, name: RegExp) => {
  await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
  await box(page).getByRole("button", { name }).click();
};
const list = (page: Page, name: RegExp) => page.locator(".c-list").getByRole("button", { name });

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("putting a chat away", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("it leaves the list, stands under Put away, and comes back to its place", () => withChat(browser, async ({ page, chats }) => {
    const before = await names(page);
    await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
    await picture(page, "putaway-menu-1440-dark");
    await box(page).getByRole("button", { name: /^Put it away/ }).click();
    await toast(page).toContain("Put away. A new message brings it back.");
    await page.getByRole("heading", { level: 1, name: before[1]! }).waitFor(); // the next chat stands open
    expect(await names(page)).toEqual(before.slice(1));
    expect(Object.values(chats.chats).every((chat) => !chat.view.archived)).toBe(true);
    await page.reload();
    await list(page, /^Put away · 1$/).click();
    await expect.poll(() => names(page)).toEqual([before[0]]);
    await picture(page, "putaway-list-1440-dark");
    await list(page, /^Bring it back: Holiday opening hours$/).click();
    await toast(page).toContain("The chat is back in the list.");
    await list(page, /^Back to your chats$/).click();
    await expect.poll(() => names(page)).toEqual(before);
    expect(await list(page, /^Put away/).count()).toBe(0);
  }));

  test("the next message brings it back by itself", () => withChat(browser, async ({ page }) => {
    await inMenu(page, /^Put it away/);
    await list(page, /^Put away · 1$/).click();
    await list(page, /^Holiday opening hours/).click();
    await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
    await page.getByRole("textbox", { name: "Your message" }).fill("And on 2 January?");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator(".c-turn").count(), { timeout: 10_000 }).toBe(3);
    await page.locator(".is-busy").waitFor({ state: "detached" });
    await list(page, /^Back to your chats$/).click();
    await expect.poll(async () => (await names(page))[0], { timeout: 10_000 }).toBe("Holiday opening hours");
  }));

  test("a chat that waits for a yes stays in the list", () => {
    const chats = clinic(), chat = [...chats.chats.values()].at(-1)!;
    chat.view = { ...chat.view, approvals: [{ approvalRequestId: "one" }] as unknown as typeof chat.view.approvals };
    return withChat(browser, async ({ page }) => {
      const before = await names(page);
      await inMenu(page, /^Put it away/);
      await toast(page).toContain("It stays here while it waits for you.");
      expect(await names(page)).toEqual(before);
    }, { chats });
  });

  test("a chat that was closed for good can be read there, and goes on in a new one when it holds nothing but words", () => {
    const chats = clinic(), [first] = [...chats.chats.values()];
    first!.view = { ...first!.view, state: "closed", archived: true, canResume: false };
    return withChat(browser, async ({ page }) => {
      await list(page, /^Put away$/).click();
      await page.getByRole("heading", { level: 2, name: "Closed for good" }).waitFor();
      await list(page, /^Names for the evening clinic/).click();
      await page.getByText("This chat is finished. What was said stays here.").waitFor();
      await picture(page, "closedchat-1440-dark");
      await page.getByRole("button", { name: "Go on in a new chat" }).click();
      await page.getByRole("textbox", { name: "Your message" }).waitFor();
      expect(await page.locator(".c-talk").innerText()).toContain("The Evening Desk");
      expect(chats.sent.find(({ path }) => path.endsWith("/fork"))!.body).toMatchObject({ words: true });
    }, { chats });
  });

  test("without an account this browser keeps it, also after a reload", () => {
    const chats = clinic({ marks: null });
    return withChat(browser, async ({ page }) => {
      const before = await names(page);
      await inMenu(page, /^Put it away/);
      await expect.poll(() => names(page)).toEqual(before.slice(1));
      await page.reload();
      await list(page, /^Put away · 1$/).waitFor();
      expect(await names(page)).toEqual(before.slice(1));
    }, { chats });
  });

  test("when AMC cannot keep it, the chat stands in the list as before, and the page says so", () => {
    const chats = clinic(), words = "AMC could not keep this. The chat stands in the list as before.";
    chats.instead = (action) => action === "chats/marks" && chats.sent.some(({ path }) => path.endsWith("/marks")) ? { status: 409, body: { ok: false, code: "NATIVE_MARKS_NO_ACCESS", error: words } } : undefined;
    return withChat(browser, async ({ page }) => {
      const before = await names(page);
      await inMenu(page, /^Put it away/);
      await toast(page).toContain(words);
      expect(await names(page)).toEqual(before);
    }, { chats });
  });

  test("on a phone the box with the chats shows them too", () => withChat(browser, async ({ page }) => {
    await inMenu(page, /^Put it away/);
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await box(page).getByRole("button", { name: /^Put away · 1$/ }).click();
    await box(page).getByRole("button", { name: /^Bring it back/ }).waitFor();
    await picture(page, "putaway-390-dark");
    await box(page).getByRole("button", { name: /^Bring it back/ }).click();
    await box(page).getByText("Nothing is put away.").waitFor();
  }, { options: { viewport: { width: 390, height: 844 } } }));

  test("old chats go by themselves after the days that the person chose, and nothing is closed", () => {
    const DAY = 86_400_000, MINUTE = 60_000, NOW = Date.now(), chats = new ChatStandIn({ settings: new SettingsStandIn({ values: { "list.put-away-after": "30" } }) });
    const old = (title: string, days: number) => chats.add(["A question", "An answer"], { title, at: NOW - days * DAY }).view.taskId;
    old("One day more", 31); const pinned = old("Pinned and old", 40), waits = old("Waits and old", 40);
    old("Nearly thirty days", 30 - MINUTE / DAY * 10);
    old("Of today", 0);
    chats.marks = { [pinned]: { pinned: true } };
    const waiting = chats.chats.get(waits)!;
    waiting.view = { ...waiting.view, approvals: [{ approvalRequestId: "one" }] as unknown as typeof waiting.view.approvals };
    return withChat(browser, async ({ page }) => {
      expect((await names(page)).sort()).toEqual(["Nearly thirty days", "Of today", "Pinned and old", "Waits and old"]);
      await list(page, /^Put away · 1$/).click();
      await expect.poll(() => names(page)).toEqual(["One day more"]);
      await picture(page, "putaway-old-1440-dark");
      await list(page, /^One day more/).click(); // to read it, it stands in the list as long as it is open
      await page.getByRole("heading", { level: 1, name: "One day more" }).waitFor();
      await page.goto(page.url().replace(/\?.*$/, ""));
      await list(page, /^Put away · 1$/).click();
      await list(page, /^Bring it back: One day more$/).click();
      await toast(page).toContain("The chat is back in the list.");
      await page.reload();
      await expect.poll(() => names(page)).toContain("One day more");
      expect([...chats.chats.values()].some(({ view }) => view.archived)).toBe(false);
    }, { chats });
  });
});
