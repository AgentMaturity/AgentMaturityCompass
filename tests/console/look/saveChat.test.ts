import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A whole chat as a file: to read, to print, and for somebody who checks it. */
const box = (page: Page) => page.getByRole("dialog");
const open = async (page: Page) => {
  await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
  await box(page).getByRole("button", { name: "Save it as a file" }).click();
};
const press = (page: Page, name: string | RegExp) => box(page).getByRole("button", { name }).click();
const pro = () => new SettingsStandIn({ values: { "look.depth": "pro" } });
const FINGERPRINT = "ab".repeat(32);
const saved = async (page: Page, name: string | RegExp) => {
  const [file] = await Promise.all([page.waitForEvent("download"), press(page, name)]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
};

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a whole chat as a file", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("as text, and as a page to print, with every question and answer and nothing from outside", () => {
    const chats = clinic(), { view } = chats.add(["What does <b onclick=x> do?", "It makes words **bold**.", "And <i>?", "It leans them."], { title: "Tags of a page" });
    return withChat(browser, async ({ page }) => {
      await open(page);
      expect(await box(page).getByRole("button").locator("strong:visible").allInnerTexts()).toEqual(["Text (Markdown)", "Print or save as PDF"]);
      const text = await saved(page, /^Text/);
      expect(text.name).toBe("Tags of a page.md");
      for (const words of ["# Tags of a page", "What does <b onclick=x> do?", "It makes words **bold**.", "And <i>?", "It leans them."]) expect(text.text).toContain(words);
      await open(page);
      const outside: string[] = [];
      page.on("request", (request) => outside.push(request.url()));
      await press(page, /^Print or save/);
      const whole = box(page).getByRole("article");
      expect(await whole.locator("section").count()).toBe(2);
      expect(await whole.innerText()).toContain("What does <b onclick=x> do?");
      expect(await whole.locator("[onclick], i").count()).toBe(0);
      await picture(page, "save-print-1440-dark");
      await page.emulateMedia({ media: "print" });
      expect(await page.locator(".c-room").isVisible()).toBe(false);
      expect(await box(page).getByRole("button", { name: "Print" }).isVisible()).toBe(false);
      expect(await whole.isVisible()).toBe(true);
      expect(outside).toEqual([]);
    }, { chats, at: `?chat=${view.taskId}` });
  });

  test("with every word for somebody who checks it: AMC says first what stands in the file, then how to check it", () => {
    const chats = clinic({ settings: pro() }), asked: string[] = [];
    chats.instead = (action) => { asked.push(action); return action.endsWith("/page") ? { status: 200, body: { ok: true, data: { text: "<!doctype html>the file", fingerprint: FINGERPRINT, cut: 2, missing: 0 } } } : undefined; };
    return withChat(browser, async ({ page }) => {
      await open(page);
      await picture(page, "save-ways-1440-dark");
      await press(page, /^Every word/);
      expect(await box(page).innerText()).toContain("This file holds every word of the chat in clear. Whoever gets it can read it. Messages after this moment are not in the file.");
      expect(asked.filter((one) => one.endsWith("/page"))).toEqual([]);
      const file = await saved(page, "Save the file");
      expect(file).toEqual({ name: "Holiday opening hours.html", text: "<!doctype html>the file" });
      await box(page).getByText("The file is saved").waitFor();
      expect(await box(page).locator("code").innerText()).toBe(`amc session verify-export "Holiday opening hours.html" --expect-monitor ${FINGERPRINT} --accept-unverifiable-content`);
      expect(await box(page).innerText()).toContain("in 2 places");
      await picture(page, "save-done-1440-dark");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
      await picture(page, "save-done-390-light");
      chats.instead = (action) => (action.endsWith("/page") ? { status: 409, body: { ok: false, code: "NATIVE_SAVE_ENCRYPTED", error: "The rules of this folder keep its record encrypted." } } : undefined);
      await press(page, "Close");
      await open(page);
      await press(page, /^Every word/);
      await press(page, "Save the file");
      await box(page).getByText("AMC saved nothing").waitFor();
      expect(await box(page).innerText()).toContain("The rules of this folder keep its record encrypted.");
    }, { chats });
  });

  test("the signed record is for an owner or an auditor, and is saved in the form that the check takes", () => {
    const record = { schema: "amc.session-export/v1", monitorKeyFingerprint: FINGERPRINT, rows: [{ id: "one" }] }, chats = clinic({ settings: pro() });
    const { view } = [...chats.chats.values()].at(-1)!, instead = (path: string) => (path === `/api/v1/evidence/sessions/${view.sessionId}/export` && { status: 200, body: record });
    return withChat(browser, async ({ page, answers }) => {
      await open(page);
      await press(page, /^The signed record/);
      const file = await saved(page, "Save the record");
      expect(file).toEqual({ name: "Holiday opening hours.json", text: JSON.stringify(record, null, 2) });
      await press(page, "Close");
      answers.me = { userId: "ben", username: "ben", roles: ["OPERATOR"] };
      await page.reload();
      await open(page);
      await press(page, /^The signed record/);
      expect(await box(page).innerText()).toContain("Only an owner or an auditor can save the signed record.");
      expect(await box(page).getByRole("button", { name: "Save the record" }).count()).toBe(0);
    }, { chats, answers: { instead } });
  });
});
