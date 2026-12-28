import { neededPaper } from "../../../src/console/assets/chat/needed.js";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ChatStandIn } from "./chatStandIn.js";
import { CLAUDE, clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A chat with a folder goes on in a copy that has all of its steps. */
const NOW = "f".repeat(64), BEFORE = "e".repeat(64);
const names = (page: Page) => page.locator(".c-list .c-open strong").allInnerTexts();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const words = (page: Page, text: string) => page.locator(".c-scroll").getByText(text, { exact: true });

/** A chat that read a file, newer than the others. */
function withFolder(toolsDigest: string, patch: Partial<ChatStandIn> = {}): { chats: ChatStandIn; id: string } {
  const chats = clinic({ folder: true, ...patch });
  const chat = chats.add(["What does the price list say?", "Gloves cost 4."], { title: "The price list", provider: "anthropic", model: CLAUDE.model, tools: "workspace", toolsDigest, state: "idle", at: Date.now() + 1000 });
  chat.events.splice(1, 0, { cursor: 2, kind: "tool", text: "fs.read", toolCallId: "call_1", status: "completed", evidence: "committed" });
  chat.events.forEach((event, index) => Object.assign(event, { cursor: index + 1 }));
  chat.view = { ...chat.view, nextCursor: chat.events.length };
  return { chats, id: chat.view.taskId };
}

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a chat with a folder goes on in a copy", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("after the rules changed one button takes the chat along, with its steps, its pin and the words in the field", () => {
    const { chats, id } = withFolder(BEFORE, { marks: {} });
    chats.marks = { [id]: { pinned: true } };
    return withChat(browser, async ({ page }) => {
      await page.getByText("It keeps the tools that this chat had and that the rules still allow.").waitFor();
      expect(await button(page, "Send").isDisabled()).toBe(true);
      await page.locator("#c-in").fill("And masks?");
      await picture(page, "new-rules-1440-dark");
      await button(page, "Go on under the new rules").click();
      await page.locator(".c-scroll").getByText("From here the new rules count.").waitFor();
      expect(chats.sent.find(({ path }) => path.endsWith("/fork"))!.body).toEqual({ clientRequestId: expect.any(String), expectedRevision: 1, whole: true, newTools: true, replaces: true });
      await words(page, "Gloves cost 4.").waitFor();
      expect(await page.locator(".c-scroll").innerText()).toContain("1 step");
      expect((await names(page)).filter((name) => name === "The price list")).toHaveLength(1);
      expect(Object.values(chats.marks!)).toEqual([{ pinned: true }]);
      expect(chats.marks![id]).toBeUndefined();
      expect(await page.locator("#c-in").inputValue()).toBe("And masks?");
      expect(await button(page, "Send").isDisabled()).toBe(false);
      await picture(page, "new-rules-after-1440-dark");
    }, { chats });
  });

  test("with the rules as they were there is no such button, and New chat from here takes everything along too", () => {
    const { chats } = withFolder(NOW);
    return withChat(browser, async ({ page }) => {
      await words(page, "Gloves cost 4.").waitFor();
      expect(await button(page, "Go on under the new rules").count()).toBe(0);
      await button(page, "More for this chat").click();
      await button(page, "New chat from here").click();
      await page.getByText("the steps where AMC can copy them").waitFor();
      await button(page, "New chat from here").click();
      await page.locator(".c-scroll").getByText("A new chat from here.").waitFor();
      expect(chats.sent.at(-1)!.body).toEqual({ clientRequestId: expect.any(String), expectedRevision: 1, whole: true });
      await words(page, "Gloves cost 4.").waitFor();
    }, { chats });
  });

  test("AMC says why it copies nothing, and the chat stays", () => {
    const why = "AMC cannot copy this chat now: its last answer did not end.";
    const { chats, id } = withFolder(BEFORE, { instead: (action) => action === "fork" ? { status: 409, body: { ok: false, code: "NATIVE_FORK_UNSEALED", error: why } } : undefined });
    return withChat(browser, async ({ page }) => {
      await button(page, "Go on under the new rules").click();
      await page.getByRole("dialog").getByText(why).waitFor();
      await page.keyboard.press("Escape");
      expect(await button(page, "Go on under the new rules").isEnabled()).toBe(true);
      expect(new URL(page.url()).searchParams.get("chat") ?? id).toBe(id);
    }, { chats });
  });
});

test.each([{ command: "make check" }, { page: "https://example.org/help" }])("only the owner gets the switch for %j", need => {
  const task = { handed: { kind: "question", questions: [{ ...need, question: "Check this" }] } };
  const render = (role: string, readOnly = false) => String(neededPaper({ task, me: { userId: "a", roles: [role] }, readOnly }));
  expect(render("OWNER")).toContain('data-act="needed-open"');
  expect(render("OPERATOR")).not.toContain("needed-open");
  expect(render("VIEWER", true)).not.toContain("<button");
  expect(render("VIEWER", true)).toContain("Check this");
  expect(neededPaper({ task: { handed: { kind: "question", questions: [{ question: "Which?" }] } } })).toBe("");
});
