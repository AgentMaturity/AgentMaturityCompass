import type { Browser, Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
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

describe("coming back to the chat list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hidden: false, readyState: "loading", addEventListener: vi.fn(), querySelector: () => null,
      getElementById: () => null, documentElement: { dataset: {} }, body: { dataset: {} } });
    vi.stubGlobal("window", { addEventListener: vi.fn(), location: { pathname: "/console/chat", search: "" } });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("location", window.location);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  async function watch(change: object = {}, read = false, signOut = false) {
    const server = await import("../../../src/console/assets/chat/server.js");
    const { watchOthers } = await import("../../../src/console/assets/chat/news.js");
    const controller = new AbortController(), before = { taskId: "other", state: "running", revision: 1 };
    const state = { open: "here", chats: [before], sorted: { marks: { other: { seen: 0 } } }, names: {}, signedOut: false };
    const http = await import("../../../src/console/assets/api.js");
    const me = { userId: "ana", nativeCsrfToken: "local" };
    const session: { getCurrentUser(): typeof me | null } = http;
    vi.spyOn(session, "getCurrentUser").mockReturnValue(me);
    const visit = vi.spyOn(http, "apiGet").mockResolvedValue(me);
    const api = { me, state, toast: vi.fn(), say: vi.fn(), draw: vi.fn((patch: object) => Object.assign(state, patch)) };
    const marks = vi.spyOn(server, "chatMarks").mockResolvedValue(read ? { marks: {} } : state.sorted);
    const list = vi.spyOn(server, "chats").mockImplementation(async () => {
      if (signOut) state.signedOut = true;
      return [{ ...before, state: "completed", ...change }];
    });
    watchOthers(api, controller.signal);
    const tick = async (gap: number) => {
      vi.setSystemTime(Date.now() + gap - 5000);
      await vi.advanceTimersByTimeAsync(5000);
    };
    return { ...api, visit, marks, list, tick, stop: () => controller.abort() };
  }

  test("a pause under a minute uses the ordinary new answer notice", async () => {
    const page = await watch();
    await page.tick(59_999);
    expect(page.visit).not.toHaveBeenCalled();
    expect(page.marks).not.toHaveBeenCalled();
    expect(page.say).toHaveBeenCalledOnce();
    expect(page.toast).not.toHaveBeenCalled();
    page.stop();
  });

  test.each([
    ["answer", {}, "1 answer is ready."],
    ["approval", { approvals: [{ approvalRequestId: "id" }] }, "1 chat waits for you."],
    ["plan", { handed: { kind: "plan" } }, "1 answer is ready. 1 chat waits for you."],
    ["question", { handed: { kind: "question" } }, "1 answer is ready. 1 chat waits for you."]
  ] as const)("a missed %s is announced once on return", async (_, change, message) => {
    const page = await watch(change);
    await page.tick(60_001);
    await page.tick(5000);
    expect(page.visit).toHaveBeenCalledExactlyOnceWith("/auth/me");
    expect(page.visit).toHaveBeenCalledBefore(page.marks);
    expect(page.marks).toHaveBeenCalledBefore(page.list);
    expect(page.toast).toHaveBeenCalledExactlyOnceWith("While you were away: " + message, { stay: true });
    page.stop();
  });

  test("a hidden page waits until it is visible to read and announce the answer", async () => {
    const page = await watch();
    Object.assign(document, { hidden: true });
    await page.tick(65_000);
    expect(page.list).not.toHaveBeenCalled();
    Object.assign(document, { hidden: false });
    await page.tick(5000);
    expect(page.toast).toHaveBeenCalledOnce();
    page.stop();
  });

  test("an answer read elsewhere is left out after reading the marks again", async () => {
    const page = await watch({}, true);
    await page.tick(65_000);
    expect(page.marks).toHaveBeenCalledOnce();
    expect(page.state.chats[0]?.state).toBe("completed");
    expect(page.toast).not.toHaveBeenCalled();
    expect(page.say).not.toHaveBeenCalled();
    page.stop();
  });

  test("signing out while the list loads leaves no message or chat on the page", async () => {
    const page = await watch({}, false, true);
    await page.tick(65_000);
    expect(page.state.signedOut).toBe(true);
    expect(page.draw).not.toHaveBeenCalled();
    expect(page.toast).not.toHaveBeenCalled();
    page.stop();
  });
});
