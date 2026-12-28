import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CLAUDE, clinic, withChat } from "./clinic.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** The chats that were begun in the terminal: in the list, to read, and to go on with on the page. */
const OPEN = "11111111-2222-4333-8444-555555555555", BUSY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, name: string) => page.locator(".c-list .c-open", { hasText: name });
const said = (page: Page, text: string) => page.locator(".c-scroll").getByText(text, { exact: true });
const reads = (page: Page): string[] => {
  const seen: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/chats/terminal")) seen.push(request.url()); });
  return seen;
};

function withTerminal(patch: Parameters<typeof clinic>[0] = {}) {
  const event = (cursor: number, kind: "user" | "assistant" | "tool", text: string) => ({ cursor, kind, text, evidence: "committed" as const, ...(kind === "assistant" && { provider: CLAUDE.provider, model: CLAUDE.model, at: 1_766_570_000_000, recordId: "e".repeat(64) }),
    ...(kind === "tool" && { toolCallId: "call_1", status: "completed" }) });
  const chat = (number: string, name: string, state: string, at: number) => ({ row: { number, name, state, at, messages: 1, ai: { provider: CLAUDE.provider, model: CLAUDE.model } },
    events: [event(1, "user", "Why does the build fail?"), event(2, "tool", "bash"), event(3, "assistant", "A file is missing.")] });
  return clinic({ terminal: [chat(OPEN, "Why does the build fail?", "open", Date.now() + 2000), chat(BUSY, "Rename the module", "busy", Date.now() + 1000)], ...patch });
}

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("chats of the terminal", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("a person finds one in the list, reads it, and goes on in it", () => {
    const chats = withTerminal({ marks: { [OPEN]: { pinned: true } } });
    return withChat(browser, async ({ page }) => {
      await row(page, "Why does the build fail?").waitFor();
      expect(await row(page, "Why does the build fail?").locator("small").innerText()).toMatch(/^Terminal · Claude\s+· /);
      // The chat that stood open when the page came stays open.
      expect(await page.getByRole("heading", { level: 1 }).innerText()).toContain("Holiday opening hours");
      const asked = reads(page);
      await row(page, "Why does the build fail?").click();
      await said(page, "A file is missing.").waitFor();
      expect(await page.locator(".c-scroll").innerText()).toContain("1 step");
      expect(await page.locator("#c-in").count()).toBe(0);
      expect(await button(page, "Copy the command for the terminal").getAttribute("data-val")).toBe(`amc session open ${OPEN}`);
      await picture(page, "terminal-chat-1440-dark");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
      expect(await page.locator(".c-over").evaluate((card) => [...card.querySelectorAll(".btn")].every((one) => one.getBoundingClientRect().right <= card.getBoundingClientRect().right - 16))).toBe(true);
      await picture(page, "terminal-chat-390-light");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator(".c-head [data-act=chat-menu]").click();
      expect(await page.getByRole("dialog").getByRole("button").locator("strong").allInnerTexts()).toEqual([
        "Open in a new window", "Take the pin off", "Project", "Make an agent from this chat", "Mark as unread",
        "Find words in this chat", "Copy a link to this chat", "Save it as a file", "Put it away"
      ]);
      await page.keyboard.press("Escape");
      expect(asked).toHaveLength(1);

      await button(page, "Go on here").click();
      await page.locator(".c-scroll").getByText("From here the chat goes on on this page.").waitFor();
      expect(chats.sent.find(({ path }) => path.endsWith("/go-on"))).toEqual({ path: `/api/v1/chats/terminal/${OPEN}/go-on`, body: { clientRequestId: expect.any(String) } });
      await said(page, "A file is missing.").waitFor();
      await page.locator("#c-in").waitFor();
      expect(await row(page, "Why does the build fail?").count()).toBe(1);
      expect(await row(page, "Why does the build fail?").locator("small").innerText()).not.toContain("Terminal");
      expect(Object.values(chats.marks!)).toEqual([{ pinned: true }]);
      expect(chats.marks![OPEN]).toBeUndefined();
    }, { chats });
  });

  test("a link opens one, and AMC says why it cannot go on yet", () => withChat(browser, async ({ page }) => {
    await said(page, "A file is missing.").waitFor();
    await button(page, "Go on here").click();
    await page.getByRole("dialog").getByText("This chat is open in a terminal. End it there, then go on here.").waitFor();
    await page.keyboard.press("Escape");
    expect(await button(page, "Go on here").isEnabled()).toBe(true);
    await row(page, "Rename the module").waitFor();
    // Put away and back works as with every other chat.
    await page.locator(".c-head [data-act=chat-menu]").click();
    await page.getByRole("dialog").getByRole("button", { name: /^Put it away/ }).click();
    await expect.poll(() => row(page, "Rename the module").count()).toBe(0);
    await page.locator(".c-list").getByRole("button", { name: "Put away · 1" }).click();
    await row(page, "Rename the module").waitFor();
    await picture(page, "terminal-away-1440-dark");
  }, { chats: withTerminal(), at: `?chat=${BUSY}` }));

  test("a refused terminal list shows the record check and keeps a new chat available", () => withChat(browser, async ({ page }) => {
    const error = "AMC cannot read the chats of the terminal, because the record of this folder does not check out. In a terminal, amc session check shows what is wrong and what you can do.";
    await page.route("**/api/v1/chats/terminal?*", route => route.fulfill({ status: 409,
      json: { ok: false, code: "NATIVE_TAMPERED", error } }));
    await page.reload();
    await page.locator(".c-list").getByText(error, { exact: true }).waitFor();
    expect(await row(page, "Why does the build fail?").count()).toBe(0);
    expect(await page.locator("#c-in").isEditable()).toBe(true);
  }, { chats: withTerminal(), at: "?chat=new" }));

  test("with several accounts Pro says why there are none, and without an account the page does not ask", async () => {
    const note = "The record of a terminal chat does not say who wrote it. With several accounts these chats stand only in the terminal.";
    await withChat(browser, async ({ page }) => {
      await page.locator(".c-list").getByText(note).waitFor();
    }, { chats: withTerminal({ terminal: [], terminalNotes: [note], settings: new SettingsStandIn({ values: { "look.depth": "pro" } }) }) });
    await withChat(browser, async ({ page }) => {
      const asked = reads(page);
      await page.reload();
      await page.locator("#c-in").waitFor();
      await page.waitForLoadState("networkidle");
      expect(asked).toEqual([]);
      expect(await page.locator(".c-list").innerText()).not.toContain("Terminal");
    }, { chats: withTerminal({ marks: null }) });
  });
});
