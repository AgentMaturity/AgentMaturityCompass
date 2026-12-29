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

  test("a second window keeps its draft, AI and file when a chat is named, sent to and put away", () =>
    withChat(browser, async ({ page, context, console: base }) => {
      const other = await context.newPage();
      await other.goto(base + "/chat?chat=new");
      const draft = other.locator("#c-in"), who = other.locator(".c-tools .who");
      await draft.fill("Keep this question here.");
      await other.locator("#c-file").setInputFiles({ name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("First line") });
      await other.getByText("draft.txt", { exact: true }).first().waitFor();
      const picked = await who.innerText();
      const menu = async (label: RegExp) => {
        await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
        await page.getByRole("dialog").getByRole("button", { name: label }).click();
      };
      await menu(/^Give it another name/);
      await page.locator("#c-new-name").fill("Hours next week");
      await page.keyboard.press("Enter");
      await row(other, "Hours next week").waitFor();
      await page.locator("#c-in").fill("What about Monday?");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText("This is a made-up answer.", { exact: true }).waitFor();
      await menu(/^Put it away/);
      await other.locator(".c-list").getByRole("button", { name: /^Put away · 1$/ }).waitFor();
      expect(await row(other, "Hours next week").count()).toBe(0);
      expect(await draft.inputValue()).toBe("Keep this question here.");
      expect(await who.innerText()).toBe(picked);
      expect(await other.getByText("draft.txt", { exact: true }).first().isVisible()).toBe(true);
    }));

  test("an open chat follows the answer in the other window and says when that window deletes it", () =>
    withChat(browser, async ({ page, context }) => {
      const other = await context.newPage();
      await other.goto(page.url());
      await other.getByRole("heading", { name: HOURS, exact: true }).waitFor();
      await page.locator("#c-in").fill("Any other days?");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await other.getByText("This is a made-up answer.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
      await page.getByRole("dialog").getByRole("button", { name: /^Delete this chat/ }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete it" }).click();
      await expect.poll(() => other.locator("#toast").innerText()).toContain("This chat was deleted in another window.");
      expect(await row(other, HOURS).count()).toBe(0);
    }));

  test("a private question stays in its window while another question is being changed", () =>
    withChat(browser, async ({ page, context }) => {
      const other = await context.newPage();
      await other.goto(page.url());
      await other.getByRole("button", { name: "Change question 1", exact: true }).click();
      await other.locator("#c-in").fill("Change only this line");
      await page.getByRole("button", { name: "New private chat", exact: true }).click();
      await page.locator("#c-in").fill("The private timetable");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText("This is a made-up answer.", { exact: true }).waitFor();
      await row(page, RULES).click();
      await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
      await page.getByRole("dialog").getByRole("button", { name: /^Give it another name/ }).click();
      await page.locator("#c-new-name").fill("New guidance");
      await page.keyboard.press("Enter");
      await row(other, "New guidance").waitFor();
      expect((await other.locator(".c-turn").allInnerTexts()).join("\n")).not.toContain("The private timetable"); // the same person sees the name of the open private chat
      expect(await other.locator("#c-in").inputValue()).toBe("Change only this line");
      expect(await other.getByText("You change question 1", { exact: true }).isVisible()).toBe(true);
    }));

  for (const destination of ["New chat", RULES, "1 new answer"]) {
    test(`${destination} opens as soon as the question arrives`, () => {
      const chats = clinic(), rules = [...chats.chats.values()].find(({ view }) => view.title === RULES)!;
      if (destination === "1 new answer") chats.marks = { [rules.view.taskId]: { seen: 0 } };
      return withChat(browser, async ({ page }) => {
        let release!: () => void;
        const wait = new Promise<void>(ready => { release = ready; });
        const turn = /\/native-tasks\/[^/]+\/turn\?/;
        await page.route(turn, async route => { await wait; await route.continue(); });
        const sent = page.waitForRequest(turn);
        await page.locator("#c-in").fill("One more detail.");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await sent;
        try {
          if (destination === RULES) await row(page, RULES).click();
          else await page.getByRole("button", { name: destination, exact: true }).first().click();
          await expect.poll(() => page.locator("#toast").innerText()).toContain("AMC takes your question first");
          expect(await page.getByRole("heading", { name: HOURS, exact: true }).isVisible()).toBe(true);
        } finally { release(); }
        if (destination === "New chat") {
          await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("c-in");
          expect(await page.locator("#c-in").inputValue()).toBe("");
          expect(await page.locator(".c-open[aria-current]").count()).toBe(0);
        } else await page.getByRole("heading", { name: RULES, exact: true }).waitFor();
      }, { chats });
    });
  }

  for (const status of [400, 504]) test(`a ${status} reply keeps the original chat open after a press on New chat`, () =>
    withChat(browser, async ({ page }) => {
      let release!: () => void;
      const wait = new Promise<void>(ready => { release = ready; });
      const turn = /\/native-tasks\/[^/]+\/turn\?/;
      await page.route(turn, async route => {
        await wait;
        await route.fulfill({ status, json: { ok: false, code: "TEST_REFUSAL", error: "The question was refused." } });
      });
      const sent = page.waitForRequest(turn);
      await page.locator("#c-in").fill("One more detail.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await sent;
      try {
        await page.getByRole("button", { name: "New chat", exact: true }).first().click();
        await expect.poll(() => page.locator("#toast").innerText()).toContain("AMC takes your question first");
      } finally { release(); }
      await page.locator(".c-fail").waitFor(); // the same number goes out again with "Try again"
      expect(await page.getByRole("heading", { name: HOURS, exact: true }).isVisible()).toBe(true);
    }));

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

  test.each([["New answer: Holiday", {}], ["New answer", { covered: "" }]])("a pause under a minute uses the ordinary new answer notice, %s", async (said, dataset) => {
    const page = await watch({ title: "Holiday" });
    Object.assign(document.documentElement.dataset, dataset);
    await page.tick(59_999);
    expect(page.visit).not.toHaveBeenCalled();
    expect(page.marks).not.toHaveBeenCalled();
    expect(page.say).toHaveBeenCalledExactlyOnceWith(said);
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

test("windows share only a change signal, merge notifications and stop on sign-out", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const messages = vi.fn(), read = vi.fn(), events = new EventTarget(), stopped = new AbortController();
  class Channel extends EventTarget {
    postMessage = messages;
    constructor() { super(); channel = this; }
  }
  let channel: Channel | undefined;
  vi.stubGlobal("window", { addEventListener: vi.fn(), location: { pathname: "/console/chat", search: "" } });
  vi.stubGlobal("document", { readyState: "loading", addEventListener: vi.fn(), documentElement: { dataset: {} },
    getElementById: () => null, querySelector: () => null, body: { dataset: { look: "new" } } });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  try {
    const { hearWindows, tellWindows } = await import("../../../src/console/assets/chat/windows.js");
    hearWindows(read, stopped.signal, "marks");
    tellWindows();
    expect(messages.mock.calls).toEqual([["changed"]]);
    channel!.dispatchEvent(new Event("message"));
    events.dispatchEvent(Object.assign(new Event("storage"), { key: "marks" }));
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledOnce();
    channel!.dispatchEvent(new Event("message"));
    stopped.abort();
    await vi.advanceTimersByTimeAsync(400);
    expect(read).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); }
});
