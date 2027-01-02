import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Say } from "./chatStandIn.js";
import { CLAUDE, GPT, QWEN, SHORT, clinic, withChat } from "./clinic.js";
import { keyStore } from "./keyStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const last = (page: Page) => page.locator(".c-turn.is-last");
const card = (page: Page) => page.locator(".c-fail");
const send = async (page: Page, text: string) => { await field(page).fill(text); await field(page).press("Enter"); };
/** An AI that fails so many times with this reason, and answers then. */
const failing = (times: number, bad: Partial<Say>) => { let left = times; return (): Say => ((left -= 1) >= 0 ? { text: "", end: "error", ...bad } : { text: SHORT }); };
const turns = (chats: ReturnType<typeof clinic>) => chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ body }) => body.prompt);
/** The questions by their number. A browser repeats a request by itself when an old line is cut under it: that is one question. */
const numbers = (chats: ReturnType<typeof clinic>) => new Set(chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ body }) => body.clientRequestId)).size;
const times = (chats: ReturnType<typeof clinic>, text: string) => [...chats.chats.values()].flatMap(({ events }) => events).filter((event) => event.kind === "user" && event.text === text).length;

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("when no answer comes", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("the company is busy: it says when it goes on, and Try again brings the answer to the same words", () => {
    const returnsAt = new Date().setHours(23, 59, 0, 0);
    const chats = clinic({ say: failing(1, { code: "AI_BUSY", returnsAt }) });
    return withChat(browser, async ({ page, trouble }) => {
      await send(page, "When can they come?");
      await card(page).waitFor();
      expect(await card(page).innerText()).toMatch(/^Claude cannot answer right now\.\s+Your words are kept\. Try again at (?:23:59|11:59\spm)\.\s+Try again\s+Go on when it is free again$/i);
      expect(await page.locator(".btn.go").count()).toBe(1);
      await page.waitForTimeout(400);
      await picture(page, "fail-1440-dark");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(turns(chats)).toEqual(["When can they come?", "When can they come?"]);
      expect(await page.locator(".c-you", { hasText: "When can they come?" }).count()).toBe(1); // asked twice, it stands there once
      expect(trouble).toEqual([]);
    }, { chats });
  });

  test("only a press sends the failed first question to the suggested AI", () => {
    const next = { provider: "openai", model: GPT.model, name: "GPT", online: true, sentence: "Your words will leave this computer." };
    const chats = clinic({ say: failing(1, { code: "QUOTA" }), instead: name => name === "next"
      ? { status: 200, body: { ok: true, data: next } } : undefined });
    return withChat(browser, async ({ page }) => {
      await send(page, "A quick question");
      const result = page.locator("#main .c-fail[data-result]");
      await result.getByText(next.sentence).waitFor();
      expect(chats.sent.some(r => r.path.endsWith("/fork"))).toBe(false);
      await result.getByRole("button", { name: "Ask GPT instead, online" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(turns(chats)).toEqual(["A quick question"]);
      expect(chats.sent.find(r => r.path.endsWith("/fork"))?.body).toMatchObject({ upTo: 0, words: true, replaces: true });
    }, { chats, at: "?chat=new" });
  });

  test("the account has nothing left: another AI gets the chat and answers the same question", () => {
    const chats = clinic({ say: (_, { provider }) => (provider === "anthropic" ? { text: "", end: "error", code: "QUOTA" } : { text: SHORT }) });
    return withChat(browser, async ({ page, trouble }) => {
      const old = [...chats.chats.keys()].at(-1);
      await send(page, "When can they come?");
      await page.getByRole("button", { name: "Let GPT answer" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(await last(page).locator(".c-meta").innerText()).toContain("GPT-5.5");
      expect(await page.locator(".c-mark").innerText()).toBe("From here GPT answers. OpenAI got the chat up to this point.");
      expect(await page.locator(".c-you").allInnerTexts()).toHaveLength(3);
      const fork = chats.sent.find(({ path }) => path.endsWith("/fork"))!;
      expect(fork.body).toMatchObject({ words: true, replaces: true, provider: "openai-responses", model: GPT.model, upTo: 2 });
      expect(await page.locator(".c-open").count()).toBe(5); // the old chat is replaced, not doubled
      expect(new URL(page.url()).search).not.toContain(old!);
      expect(trouble).toEqual([]);
    }, { chats });
  });

  test("a first question that failed goes to another AI in a chat of its own, and the empty chat leaves the list", () => {
    const chats = clinic({ say: (_, { provider }) => (provider === "anthropic" ? { text: "", end: "error", code: "QUOTA" } : { text: SHORT }) });
    return withChat(browser, async ({ page, trouble }) => {
      await send(page, "A quick question");
      await page.getByRole("button", { name: "Let GPT answer" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(chats.sent.filter(({ path }) => path.endsWith("/native-tasks")).map(({ body }) => [body.provider, body.prompt]))
        .toEqual([["anthropic", "A quick question"], ["openai-responses", "A quick question"]]);
      expect(await page.locator(".c-open", { hasText: "A quick question" }).count()).toBe(1);
      await expect.poll(() => chats.sent.some(({ path }) => path.endsWith("/archive"))).toBe(true);
      expect(trouble).toEqual([]);
    }, { chats, at: "?chat=new" });
  });

  test("AMC does not answer at all: the question waits, survives a reload, and goes out once", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    let away = true;
    chats.instead = (action) => (away && action === "turn" ? "gone" : undefined);
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      await card(page).waitFor();
      expect(await card(page).innerText()).toContain("AMC does not answer.");
      await page.reload();
      await field(page).waitFor();
      expect(await field(page).inputValue()).toBe("When can they come?");
      away = false;
      await field(page).press("Enter");
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect([numbers(chats), times(chats, "When can they come?")]).toEqual([2, 1]);
    }, { chats });
  });

  test("the answer of AMC got lost on the way: the same question is not asked twice", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    let lost = true;
    chats.instead = (action) => (action === "turn" && lost ? "lost" : undefined);
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      await card(page).waitFor();
      lost = false;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect([numbers(chats), times(chats, "When can they come?")]).toEqual([1, 1]);
    }, { chats });
  });

  test("AMC restarts in the middle of an answer: the page says so, keeps the words that came, and Try again asks again", () => {
    const chats = clinic({ say: (question) => (turns(chats).length > 1 ? { text: SHORT } : { text: `${question} `.repeat(9), waitAt: 60 }) });
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      await expect.poll(() => page.locator("#c-live").innerText()).toContain("When can they come?");
      chats.restart();
      await card(page).waitFor();
      expect(await card(page).innerText()).toMatch(/^AMC stopped before the answer was complete\.\s+Your words are kept\. Ask again to get a whole answer\.\s+Try again$/);
      expect(await last(page).locator(".c-text").innerText()).toContain("When can they come?");
      expect(await page.getByText("You stopped it").count()).toBe(0);
      await picture(page, "restarted-1440-dark");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(turns(chats)).toEqual(["When can they come?", "When can they come?"]);
    }, { chats });
  });

  test("after a crash the chat is closed: one press goes on in a new one with all that was said", () => {
    const chats = clinic({ say: (question) => ({ text: `${question} `.repeat(9), waitAt: 60 }) });
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      await expect.poll(() => page.locator("#c-live").innerText()).toContain("When can they come?");
      chats.restart("crash");
      await card(page).waitFor();
      expect(await card(page).innerText()).toMatch(/^AMC stopped before the answer was complete\.\s+Your words are kept\. This chat cannot go on, but a new one can take all that was said\.\s+Go on in a new chat$/);
      await page.getByRole("button", { name: "Go on in a new chat" }).click();
      await expect.poll(() => chats.sent.find(({ path }) => path.endsWith("/fork"))?.body, { timeout: 10_000 }).toBeDefined();
      await expect.poll(() => card(page).count(), { timeout: 10_000 }).toBe(0);
      expect(await last(page).innerText()).toContain("When can they come?");
      expect(await page.locator(".c-bar textarea").isEnabled()).toBe(true);
    }, { chats });
  });

  test("an answer that was stopped somewhere else: the page does not say that this person did it", () => {
    const chats = clinic({ say: () => ({ text: "One two three four five six seven eight nine ten.", waitAt: 24 }) });
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      await expect.poll(() => page.locator("#c-live").innerText()).toContain("One two");
      [...chats.chats.values()].at(-1)!.stop!();
      await expect.poll(() => last(page).locator(".c-cut").innerText()).toMatch(/^It was stopped here\.\s+Go on$/);
      await page.reload();
      await expect.poll(() => last(page).locator(".c-cut").innerText()).toMatch(/^It was stopped here\.\s+Go on$/);
    }, { chats });
  });

  test("another window went on with this chat: its words are shown, and the own ones wait in the field", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      const chat = [...chats.chats.values()].at(-1)!;
      chat.events.push({ cursor: 5, kind: "user", text: "From the other window", evidence: "committed" }, { cursor: 6, kind: "assistant", text: "An answer there.", evidence: "committed" });
      chat.view = { ...chat.view, revision: 3, nextCursor: 6 };
      await send(page, "My own question");
      await expect.poll(() => page.locator("#toast").innerText()).toContain("Another window is using this chat.");
      expect(await last(page).locator(".c-you").innerText()).toContain("From the other window");
      expect(await field(page).inputValue()).toBe("My own question");
      expect(turns(chats)).toEqual([]);
    }, { chats });
  });

  test("what is too long for the small AI comes back into the field, to be changed", () => {
    const small = { provider: "ondevice", model: "made-up-small", name: "Small AI on this Mac", leaves: false, pictures: false };
    const chats = clinic({ keys: keyStore(), small: true, say: failing(1, { code: "DEVICE_LENGTH" }) });
    return withChat(browser, async ({ page, trouble }) => {
      expect(await page.locator(".c-goes").innerText()).toBe("Your words stay on this computer. An answer costs nothing.");
      await send(page, "A very long question");
      await page.getByRole("button", { name: "Change my words" }).click();
      expect(await field(page).inputValue()).toBe("A very long question");
      expect(await card(page).count()).toBe(0);
      await send(page, "A short one");
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(chats.sent.find(({ path }) => path.endsWith("/native-tasks"))!.body).toMatchObject({ provider: "ondevice", model: "made-up-small" });
      expect(trouble).toEqual([]);
    }, { chats, at: "?chat=new", knows: [small, QWEN, CLAUDE] });
  });

  test("a full chat goes on in a copy with all that was said, and the question is kept there", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    chats.instead = (action) => (action === "turn" && !chats.sent.some(({ path }) => path.endsWith("/fork")) ? { status: 409, body: { ok: false, code: "NATIVE_TURN_LIMIT", error: "This chat has 100 messages." } } : undefined);
    return withChat(browser, async ({ page }) => {
      await send(page, "When can they come?");
      expect(await card(page).innerText()).toContain("This chat is full.");
      const before = await page.locator(".c-open").count();
      await page.getByRole("button", { name: "Go on in a copy" }).click();
      await page.locator(".c-talk").getByText("From here the chat goes on in this copy.").first().waitFor();
      expect(chats.sent.find(({ path }) => path.endsWith("/fork"))!.body).toMatchObject({ whole: true, replaces: true });
      expect(await page.locator(".c-open").count()).toBe(before);
      expect(await field(page).inputValue()).toBe("When can they come?");
      await field(page).press("Enter");
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe(SHORT);
    }, { chats });
  });

  test("signing out clears chat, dialog and voice and keeps the writer's draft", () => withChat(browser, async ({ page }) => {
    await field(page).fill("A question for later");
    await page.getByRole("button", { name: "More for answer 2" }).click();
    await page.getByText("Open as a page").click();
    await page.locator(".c-page").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("amc-session-ended")));
    await page.getByText("You are signed out.").waitFor();
    await expect.poll(() => page.locator(".c-room, .c-page, #pop[open]").count()).toBe(0);
    expect(await page.locator("#live").textContent()).toBe("");
    expect(await page.locator("#toast").textContent()).toBe("");
    await page.reload();
    await field(page).waitFor();
    expect(await field(page).inputValue()).toBe("A question for later");
  }));
});
