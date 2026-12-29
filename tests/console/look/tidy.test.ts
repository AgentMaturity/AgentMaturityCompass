import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CLAUDE, clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A person ticks many chats and puts them away, closes them for good, or deletes their words. */
const DAY = 86_400_000;
const list = (page: Page) => page.locator(".c-list");
const names = (page: Page) => page.locator(".c-list .c-days li strong").allInnerTexts();
const box = (page: Page) => page.getByRole("dialog");
const tick = (page: Page, name: string) => list(page).getByRole("checkbox", { name: new RegExp(`^${name}`) }).check();
const press = (page: Page, name: string) => list(page).getByRole("button", { name, exact: true }).click();
const ways = (sent: { path: string }[], last: string) => sent.filter(({ path }) => path.endsWith(`/${last}`)).length;

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("tidying many chats", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("ticks, their number, and all of them are put away together", () => withChat(browser, async ({ page, chats }) => {
    await press(page, "Tidy");
    await list(page).getByText("Tick chats to tidy them").waitFor();
    expect(await list(page).getByRole("button", { name: "Put away", exact: true }).count()).toBe(0);
    await tick(page, "Table of stock orders");
    await tick(page, "Holiday opening hours");
    await list(page).getByText("2 chats", { exact: true }).waitFor();
    await picture(page, "tidy-1440-dark");
    await press(page, "Put away");
    await expect.poll(() => names(page)).toEqual(["Explain the new vaccine rules", "The supplier contract in ten lines", "Names for the evening clinic"]);
    expect(ways(chats.sent, "marks")).toBe(1);
    // The open chat went too, so another one stands there.
    await page.getByRole("heading", { level: 1, name: "Explain the new vaccine rules" }).waitFor();
    await list(page).getByRole("button", { name: "Put away · 2" }).waitFor();
  }));

  test("old ones get a tick together, and a pinned one does not", () => {
    const chats = clinic(), old = (title: string) => chats.add(["Hello", "Hello."], { title, provider: "anthropic", model: CLAUDE.model, at: Date.now() - 40 * DAY }).view.taskId;
    old("An old letter");
    chats.marks = { [old("The address of the clinic")]: { pinned: true } };
    return withChat(browser, async ({ page }) => {
      await press(page, "Tidy");
      await press(page, "Tick what is older than 30 days");
      await list(page).getByText("1 chat", { exact: true }).waitFor();
      expect(await list(page).getByRole("checkbox", { name: /^An old letter/ }).isChecked()).toBe(true);
      await press(page, "Done tidying");
      expect(await list(page).getByRole("checkbox").count()).toBe(0);
    }, { chats });
  });

  test("deleting asks with the number, leaves out folder work, and one that AMC keeps stays open and does not stop the others", () => {
    const chats = clinic({ folder: true });
    chats.add(["Read the prices", "Gloves cost 4."], { title: "The price list", tools: "workspace", toolsDigest: "f".repeat(64), at: Date.now() - DAY - 60_000 });
    let asked = 0;
    chats.instead = (name) => name.endsWith("/delete-words") && (asked += 1) === 3 ? { status: 409, body: { ok: false, code: "NATIVE_DELETE_HELD", error: "A legal hold keeps this chat." } } : undefined;
    return withChat(browser, async ({ page }) => {
      await press(page, "Tidy");
      for (const name of ["Table of stock orders", "The price list", "Names for the evening clinic", "The supplier contract"]) await tick(page, name);
      await press(page, "Delete the words");
      await box(page).getByRole("heading", { name: "Delete the words of 3 chats?" }).waitFor();
      expect(await box(page).innerText()).toContain("This cannot be undone.");
      expect(await box(page).innerText()).toContain("1 chat used a folder or the web. Its words stay in the record.");
      await picture(page, "tidy-question-1440-dark");
      expect(asked).toBe(0);
      await box(page).getByRole("button", { name: "Delete 3 chats" }).click();
      await box(page).getByRole("heading", { name: "The words of 2 chats are deleted." }).waitFor();
      expect(await box(page).innerText()).toMatch(/ten lines\s+A legal hold keeps this chat\./);
      await picture(page, "tidy-done-1440-dark");
      await page.keyboard.press("Escape");
      expect(await names(page)).toEqual(["Holiday opening hours", "Explain the new vaccine rules", "The supplier contract in ten lines", "The price list"]);
      // AMC refused before anything was closed.
      expect(ways(chats.sent, "archive")).toBe(2);
    }, { chats });
  });

  test("closing many can be stopped halfway, and the rest stays", () => {
    const chats = clinic();
    let held: (() => void) | undefined;
    return withChat(browser, async ({ page }) => {
      await page.route("**/archive?*", async (route) => { await new Promise<void>((go) => { held = go; }); await route.continue(); });
      await press(page, "Tidy");
      for (const name of ["Table of stock orders", "Names for the evening clinic", "The supplier contract"]) await tick(page, name);
      await press(page, "Close for good");
      await box(page).getByRole("button", { name: "Close 3 chats" }).click();
      await box(page).getByText("0 of 3 closed").waitFor();
      await expect.poll(() => held !== undefined).toBe(true);
      await box(page).getByRole("button", { name: "Stop", exact: true }).click();
      held!();
      await box(page).getByRole("heading", { name: "1 chat is closed for good." }).waitFor();
      expect(await box(page).innerText()).toContain("You stopped. 2 chats stayed as before.");
      await page.keyboard.press("Escape");
      expect(await names(page)).toHaveLength(4);
      await list(page).getByRole("button", { name: "Put away", exact: true }).waitFor();
    }, { chats });
  });

  test("closing the box stops too, and nothing more is closed unseen", () => {
    const chats = clinic();
    let held: (() => void) | undefined, asked = 0;
    return withChat(browser, async ({ page }) => {
      await page.route("**/archive?*", async (route) => { asked += 1; await new Promise<void>((go) => { held = go; }); await route.continue(); });
      await press(page, "Tidy");
      for (const name of ["Table of stock orders", "Names for the evening clinic"]) await tick(page, name);
      await press(page, "Close for good");
      await box(page).getByRole("button", { name: "Close 2 chats" }).click();
      await expect.poll(() => held !== undefined).toBe(true);
      await page.keyboard.press("Escape");
      held!();
      await box(page).getByText("You stopped. 1 chat stayed as before.").waitFor();
      expect(asked).toBe(1);
    }, { chats });
  });

  test("where there is no room for another chat, one press ticks the oldest that were put away", () => {
    const chats = clinic(), away = [...chats.chats.values()].find(({ view }) => view.title === "Table of stock orders")!.view;
    chats.marks = { [away.taskId]: { away: away.revision } };
    chats.instead = (name) => name === "start" ? { status: 409, body: { ok: false, code: "NATIVE_TASK_HISTORY_LIMIT", error: "This workspace has 256 chats." } } : undefined;
    return withChat(browser, async ({ page }) => {
      await page.locator("#c-in").fill("One more");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Choose chats to close" }).click();
      const open = page.locator(".c-list, .c-listpop").locator("visible=true");
      await open.getByText("1 chat", { exact: true }).waitFor();
      expect(await open.getByRole("checkbox", { name: /^Table of stock orders/ }).isChecked()).toBe(true);
      expect(await open.getByRole("button", { name: "Put away", exact: true }).count()).toBe(0);
      await picture(page, "tidy-room-390-light");
    }, { chats, at: "?chat=new", options: { viewport: { width: 390, height: 844 }, colorScheme: "light" } });
  });

  test("deleting asks about the selected names and each name has room", () => withChat(browser, async ({ page }) => {
    const selected = ["Table of stock orders", "Holiday opening hours"];
    await press(page, "Tidy");
    for (const title of selected) {
      await tick(page, title);
      expect((await list(page).getByText(title, { exact: true }).first().boundingBox())?.width).toBeGreaterThan(0);
    }
    await press(page, "Delete the words");
    const rows = box(page).locator(".c-kept strong[data-named]");
    await expect.poll(() => rows.allInnerTexts()).toEqual(expect.arrayContaining(selected));
    expect(await rows.count()).toBe(2);
    for (const row of await rows.all()) expect((await row.boundingBox())?.width).toBeGreaterThan(0);
  }));
});
