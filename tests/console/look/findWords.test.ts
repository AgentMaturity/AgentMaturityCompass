import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A person remembers words that were said in a chat and finds the chat with them. */
const column = (page: Page) => page.locator(".c-list");
const field = (page: Page) => column(page).getByRole("searchbox", { name: "Search your chats" });
const press = (page: Page, name: string) => column(page).getByRole("button", { name, exact: true });
const hits = (page: Page) => column(page).locator(".c-hit strong").allInnerTexts();

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("finding what was said", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("typing looks in the names, the button looks in what was said, and a hit opens the chat", () => withChat(browser, async ({ page, chats }) => {
    expect(await press(page, "Look in what was said too").count()).toBe(0);
    await field(page).fill("Gloves");
    await column(page).getByText("No chat has these words in its name.").waitFor();
    expect(chats.sent.filter(({ path }) => path.endsWith("/search"))).toEqual([]);
    await picture(page, "said-button-1440-dark");
    await press(page, "Look in what was said too").click();
    await expect.poll(() => hits(page)).toEqual(["Table of stock orders"]);
    expect(await column(page).locator(".c-quote").innerText()).toContain("Gloves");
    expect(chats.sent.at(-1)).toMatchObject({ path: "/api/v1/chats/search", body: { words: "Gloves" } });
    await picture(page, "said-hit-1440-dark");
    await page.keyboard.press("Tab"); // the keyboard goes on at what was found
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { level: 1, name: "Table of stock orders" }).waitFor();
    expect(await hits(page)).toEqual(["Table of stock orders"]);
    await field(page).fill("Gloves, size");
    expect(await column(page).locator(".c-hits").isVisible()).toBe(false);
    await press(page, "Look in what was said too").waitFor();
    await field(page).fill("");
    expect(await column(page).locator("[data-said]").isVisible()).toBe(false);
  }));

  test("Enter does the same, and a long search goes on when the person wants it", () => {
    const chats = clinic({ searchedAtOnce: 2 });
    return withChat(browser, async ({ page }) => {
      await field(page).fill("clinic");
      await field(page).press("Enter");
      await press(page, "Go on searching").click();
      await expect.poll(() => chats.sent.filter(({ path }) => path.endsWith("/search")).length).toBe(2);
      await press(page, "Go on searching").click();
      await expect.poll(async () => (await hits(page)).at(-1)).toBe("Names for the evening clinic");
      expect(await press(page, "Go on searching").count()).toBe(0);
      expect(new Set(await hits(page)).size).toBe((await hits(page)).length);
      await field(page).fill("zebra");
      await field(page).press("Enter");
      for (let i = 0; i < 2; i += 1) await press(page, "Go on searching").click();
      await column(page).getByText("These words were not said in your chats.").waitFor();
    }, { chats });
  });

  test("one letter, no account and a cut line are told in words", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      await field(page).fill("g");
      await field(page).press("Enter");
      await expect.poll(() => page.locator("#toast").innerText()).toContain("Type at least 2 letters.");
      chats.instead = (action) => (action.endsWith("search") ? "gone" : undefined);
      await field(page).fill("Gloves");
      await field(page).press("Enter");
      await column(page).getByText("AMC could not look through your chats. Try again.").waitFor();
      chats.instead = () => undefined;
      await press(page, "Try again").click();
      await expect.poll(() => hits(page)).toHaveLength(1);
      chats.marks = null;
      await field(page).press("Enter");
      await column(page).getByText("Sign in on this computer to search your chats.").waitFor();
    }, { chats });
  });

  test("on a phone the same stands in the box of chats", () => withChat(browser, async ({ page }) => {
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    const box = page.getByRole("dialog");
    await box.getByRole("searchbox").fill("Gloves");
    await box.getByRole("button", { name: "Look in what was said too" }).click();
    await box.locator(".c-hit").waitFor();
    await picture(page, "said-hit-390-light");
    await box.locator(".c-hit button").click();
    await page.getByRole("heading", { level: 1, name: "Table of stock orders" }).waitFor();
  }, { options: { viewport: { width: 390, height: 844 }, colorScheme: "light" } }));
});

import { saidPart } from "../../../src/console/assets/chat/finder.js";
import { list } from "../../../src/console/assets/chat/list.js";

test("a chat of another agent opens with that agent from the list and search", () => {
  const task = { taskId: "c".repeat(64), title: "My notes", state: "idle", provider: "stub", agentId: "desk", updatedAt: Date.now() };
  const state = { agent: "default", agents: [{ agentId: "desk", agentName: "Notebook" }], chats: [task], names: {}, archived: false,
    said: { words: "notes", hits: [{ agentId: "desk", number: task.taskId, name: task.title, line: "notes", at: task.updatedAt }] } };
  for (const html of [String(list({ ...state, said: null })), String(saidPart(state))]) {
    expect(html).toContain('href="./chat?agent=desk&amp;chat=' + task.taskId + '"');
    expect(html).toContain("Notebook");
    expect(html).toContain("data-named");
  }
});
