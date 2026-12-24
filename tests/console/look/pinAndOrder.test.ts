import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A person keeps a chat at the top, and chooses how the list is sorted and what it shows. */
const names = (page: Page) => page.locator(".c-list .c-open strong").allInnerTexts();
const heads = (page: Page) => page.locator(".c-list h2:not(.c-hits h2)").allInnerTexts();
const box = (page: Page) => page.getByRole("dialog");
const toast = (page: Page) => expect.poll(() => page.locator("#toast").innerText());
const show = async (page: Page, choice: string) => {
  await page.locator(".c-list, .c-listpop").getByRole("button", { name: /^Show: / }).locator("visible=true").click();
  await box(page).getByRole("button", { name: choice, exact: true }).click();
};
const pro = () => new SettingsStandIn({ values: { "look.depth": "pro" } });
const OLD = "Names for the evening clinic";

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the order of the list", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("a pin on the row keeps the chat at the top, also after a reload", () => withChat(browser, async ({ page, chats }) => {
    const before = await names(page), row = page.locator(".c-list li", { hasText: OLD });
    await row.hover();
    await picture(page, "pin-hover-1440-dark");
    await row.getByRole("button", { name: `Pin ${OLD}` }).click();
    await toast(page).toContain("Pinned.");
    expect((await names(page))[0]).toBe(OLD);
    await page.reload();
    await page.getByRole("heading", { level: 2, name: "Pinned" }).waitFor();
    expect(await names(page)).toEqual([OLD, ...before.filter((name) => name !== OLD)]);
    expect(Object.values(chats.marks!)).toEqual([{ pinned: true }]);
    await page.getByRole("button", { name: `Pin ${OLD}`, pressed: true }).press("Enter");
    await expect.poll(() => names(page)).toEqual(before);
  }));

  test("the menu of a chat pins it too, and a chat keeps its pin when another AI goes on in its place", () => withChat(browser, async ({ page, chats }) => {
    await page.locator(".c-list").getByRole("button", { name: /^Explain the new vaccine rules/ }).click();
    await page.getByRole("heading", { level: 1, name: "Explain the new vaccine rules" }).waitFor();
    await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
    await box(page).getByRole("button", { name: /^Pin it to the top/ }).click();
    await page.getByRole("heading", { level: 2, name: "Pinned" }).waitFor();
    await page.locator('[data-act="who"]').click();
    await box(page).getByRole("button", { name: /^Claude Opus 5.6/ }).click();
    await page.getByRole("textbox", { name: "Your message" }).fill("And for children?");
    await page.keyboard.press("Enter");
    await expect.poll(() => chats.sent.some(({ path, body }) => path.endsWith("/fork") && body.replaces === true)).toBe(true);
    await page.locator(".is-busy").waitFor({ state: "detached" });
    await expect.poll(async () => (await names(page))[0]).toBe("Explain the new vaccine rules");
    expect(await heads(page)).toContain("Pinned");
    const now = [...chats.chats.values()].at(-1)!;
    await expect.poll(() => chats.marks).toEqual({ [now.view.taskId]: { pinned: true } });
  }));

  test("Pro has a button for the order, and the choice stays", () => {
    const chats = clinic({ settings: pro() }), [first] = [...chats.chats.values()], copy = [...chats.chats.values()].at(-1)!;
    copy.view = { ...copy.view, forkedFrom: first!.view.taskId };
    return withChat(browser, async ({ page }) => {
      const before = await names(page);
      await show(page, "By name");
      await expect.poll(() => names(page)).toEqual([...before].sort((a, b) => a.localeCompare(b)));
      await show(page, "By AI");
      await expect.poll(() => heads(page)).toEqual(["Claude", "GPT", "qwen3:4b"]);
      await show(page, "Copies below their chat");
      await expect.poll(async () => (await names(page)).slice(0, 2)).toEqual([OLD, "Holiday opening hours"]);
      expect(await page.locator(".c-list li[data-below]").innerText()).toContain("Holiday opening hours");
      await picture(page, "order-copies-1440-dark");
      expect(chats.settings.values).toMatchObject({ "list.order": "copies" });
      await page.reload();
      await page.getByRole("button", { name: "Show: Copies below their chat" }).waitFor();
      expect((await names(page))[0]).toBe(OLD);
    }, { chats });
  });

  test("a project name groups the list, and the last names are offered again", () => {
    const chats = clinic({ settings: pro() });
    return withChat(browser, async ({ page }) => {
      const project = async () => {
        await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
        await page.getByRole("dialog").getByRole("button", { name: /^Project/ }).click();
      };
      await project();
      await page.getByLabel("Name of the project").fill("North Clinic");
      await picture(page, "project-box-1440-dark");
      await page.getByRole("button", { name: "Keep this project" }).click();
      await expect.poll(() => Object.values(chats.marks!)).toEqual([{ project: "North Clinic" }]);
      await page.locator(".c-list .c-open", { hasText: OLD }).click();
      await page.getByRole("heading", { level: 1, name: OLD }).waitFor();
      await project();
      await page.getByRole("button", { name: "North Clinic" }).click();
      await page.emulateMedia({ colorScheme: "light" });
      await picture(page, "project-last-1440-light");
      await page.keyboard.press("Enter");
      await expect.poll(() => Object.values(chats.marks!).length).toBe(2);
      await show(page, "By project");
      await expect.poll(() => heads(page)).toEqual(["North Clinic", "No project"]);
      expect((await names(page)).slice(0, 2).sort()).toEqual(["Holiday opening hours", OLD].sort());
      await picture(page, "project-list-1440-light");
      await project();
      await page.getByRole("button", { name: "Take the project off" }).click();
      await expect.poll(() => Object.values(chats.marks!).length).toBe(1);
    }, { chats });
  });

  test("the list shows only what waits, says so, and has the way back", () => {
    const chats = clinic({ settings: pro() }), [first] = [...chats.chats.values()];
    first!.view = { ...first!.view, approvals: [{ approvalRequestId: "one" }] as unknown as typeof first.view.approvals };
    return withChat(browser, async ({ page }) => {
      const before = await names(page);
      await show(page, "Only what waits for a yes");
      expect(await names(page)).toEqual([OLD]);
      await show(page, "Only with a folder");
      await page.getByText("No chat fits this choice.").waitFor();
      await page.getByRole("button", { name: "Show all chats" }).click();
      expect(await names(page)).toEqual(before);
    }, { chats });
  });

  test("Simple has no button for the order. On a phone the list opens again with the choice", () => withChat(browser, async ({ page, chats }) => {
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await box(page).getByRole("button", { name: "New chat" }).waitFor();
    expect(await box(page).getByRole("button", { name: /^Show: / }).count()).toBe(0);
    chats.settings.values = { "look.depth": "pro" };
    await page.reload();
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await picture(page, "order-list-390-dark");
    await show(page, "By name");
    await box(page).getByRole("heading", { level: 2, name: "By name" }).waitFor();
    await box(page).getByRole("button", { name: /^Show: By name/ }).click();
    await picture(page, "order-menu-390-dark");
  }, { options: { viewport: { width: 390, height: 844 } } }));
});
