import { drafts, holdReplacement, typeDuringReplacement } from "./clinic.js";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CLAUDE, GPT, QWEN, SHORT, clinic, withChat } from "./clinic.js";
import { keyStore } from "./keyStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

const OTHER = "**Medicine over the holidays**\n\nPlan ahead. You can fetch medicine until 24 December, 12:30. From 28 December we are here again as usual.\n\nIf you need help at once, call 112.";
const last = (page: Page) => page.locator(".c-turn.is-last");
const box = (page: Page) => page.getByRole("dialog");
/** More, then "Ask another AI", then the AI with this name. */
const askToo = async (page: Page, name: string) => {
  await last(page).getByRole("button", { name: /^More for answer/ }).click();
  await box(page).getByRole("button", { name: /^Ask another AI/ }).click();
  await box(page).getByRole("heading", { name: "Who else should answer?" }).waitFor();
  await box(page).getByRole("button", { name }).click();
};
const papers = (page: Page) => page.locator(".c-paper");

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("two answers to one question", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  for (const colorScheme of ["dark", "light"] as const) test(`they stand side by side, and the chat goes on with the one that the person takes: ${colorScheme}`, () => {
    const chats = clinic({ say: () => ({ text: OTHER, waitAt: 30 }) });
    return withChat(browser, async ({ page, trouble }) => {
      const id = [...chats.chats.keys()].at(-1)!;
      await askToo(page, "GPT-5.5");
      await expect.poll(() => page.locator("#c-other").innerText()).toBe("Medicine over the holidays\n\nPlan");
      expect(await last(page).locator(".c-who").innerText()).toMatch(/Two answers\s*GPT is writing/);
      const copy = [...chats.chats.values()].at(-1)!;
      expect(copy.events.map(({ kind }) => kind)).toEqual(["user", "assistant", "user"]); // it has the chat, and the last question once
      copy.goOn!();
      await last(page).getByRole("button", { name: "Take GPT's answer" }).waitFor();
      expect(await papers(page).locator(".c-from strong").allInnerTexts()).toEqual(["Claude", "GPT"]);
      const [one, two] = [await papers(page).first().boundingBox(), await papers(page).last().boundingBox()];
      expect([Math.round(one!.y), Math.round(one!.width)]).toEqual([Math.round(two!.y), Math.round(two!.width)]);
      await page.waitForTimeout(600);
      await picture(page, `two-1440-${colorScheme}`);
      await last(page).getByRole("button", { name: "Take GPT's answer" }).click();
      await page.getByText("You took GPT's answer. GPT goes on from here.").waitFor();
      expect(await papers(page).count()).toBe(0);
      expect(await last(page).locator(".c-text").innerText()).toContain("Plan ahead.");
      expect(await page.locator(".c-bar .who, .c-bar [data-act=who]").first().innerText()).toContain("GPT-5.5");
      expect(new URL(page.url()).search).toBe(`?chat=${copy.view.taskId}`);
      expect(await page.locator(".c-open[aria-current]").innerText()).toContain("Holiday opening hours");
      expect(await page.locator(".c-open").count()).toBe(5); // the chat with the other answer left the list
      await expect.poll(() => chats.chats.get(id)!.view.archived).toBe(true);
      expect(chats.taken).toEqual([{ took: copy.view.taskId, left: id }]); // AMC counts the choice, once
      expect(trouble).toEqual([]);
    }, { chats, options: { colorScheme } });
  });

  test("the first answer stays when the person takes that one, also before the second is complete", () => {
    const chats = clinic({ say: () => ({ text: OTHER, waitAt: 30 }) });
    return withChat(browser, async ({ page }) => {
      const id = [...chats.chats.keys()].at(-1)!;
      await askToo(page, "GPT-5.5");
      await expect.poll(() => page.locator("#c-other").innerText()).not.toBe("");
      await last(page).getByRole("button", { name: "Take Claude's answer" }).click();
      await page.getByText("You took Claude's answer. Claude goes on from here.").waitFor();
      expect(await last(page).getByRole("table").count()).toBe(1);
      expect(new URL(page.url()).search).toMatch(new RegExp(`^(?:|\\?chat=${id})$`));
      await expect.poll(() => [...chats.chats.values()].at(-1)!.view.archived).toBe(true);
      expect(chats.chats.get(id)!.view.archived).toBe(false);
      expect(chats.taken).toEqual([]); // the second answer was not whole, so there was no choice to count
    }, { chats });
  });

  test("a chat that stayed on this computer goes to a company only after a yes", () => {
    const keys = keyStore({ saved: ["openai", "openai-responses"], running: ["ollama"] });
    const chats = clinic({ keys, say: () => ({ text: SHORT }) }), local = [...chats.chats.values()].find(({ view }) => view.provider === "ollama")!;
    return withChat(browser, async ({ page }) => {
      await askToo(page, "GPT-5.5");
      await box(page).getByRole("heading", { name: "Your question goes to OpenAI" }).waitFor();
      expect(await box(page).innerText()).toContain("So far this chat never left this computer. OpenAI gets your question, and not the answer of qwen3:4b.");
      await picture(page, "two-asks-1440-dark");
      await box(page).getByRole("button", { name: "Not now" }).click();
      expect(await papers(page).count()).toBe(0);
      expect(chats.sent).toEqual([]);
      await askToo(page, "GPT-5.5");
      await box(page).getByRole("button", { name: "Ask GPT too" }).click();
      await last(page).getByRole("button", { name: "Take GPT's answer" }).waitFor();
      expect(await papers(page).last().innerText()).toContain(SHORT);
      expect(chats.sent.map(({ body: { provider, model, prompt } }) => [provider, model, prompt])).toEqual([["openai-responses", GPT.model, "Make a table of what we must order."]]);
    }, { chats, knows: [QWEN, GPT], at: `?chat=${local.view.taskId}` });
  });

  test("the second answer can be complete before AMC says that it begins", () => withChat(browser, async ({ page }) => {
    await askToo(page, "GPT-5.5");
    await last(page).getByRole("button", { name: "Take GPT's answer" }).waitFor();
    expect(await papers(page).last().innerText()).toContain(SHORT);
  }, { chats: clinic({ say: () => ({ text: SHORT, pace: 0 }) }) }));

  test("the second AI gives no answer: its paper says why, and the chat goes on with the first", () => {
    const chats = clinic({ say: () => ({ text: "", end: "error", code: "QUOTA" }) });
    return withChat(browser, async ({ page }) => {
      await askToo(page, "GPT-5.5");
      await expect.poll(() => papers(page).last().innerText()).toMatch(/Your account with OpenAI has nothing left\./);
      expect(await last(page).locator(".c-who").innerText()).toBe("GPT gave no answer");
      expect(await last(page).getByRole("button", { name: /^Take / }).count()).toBe(0);
      await page.waitForTimeout(400);
      await picture(page, "two-fail-1440-dark");
      await last(page).getByRole("button", { name: "Go on with Claude" }).click();
      expect(await papers(page).count()).toBe(0);
      expect(await last(page).getByRole("table").count()).toBe(1);
      expect(await page.locator(".c-mark").count()).toBe(0); // nobody chose between two answers
    }, { chats, knows: [CLAUDE, GPT] });
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("words typed while taking the second answer go with that answer", async () => {
  const browser = await startBrowser(), chats = clinic({ say: () => ({ text: OTHER }) });
  try {
    await withChat(browser, async ({ page }) => {
      const old = [...chats.chats.keys()].at(-1)!;
      await askToo(page, "GPT-5.5");
      const take = last(page).getByRole("button", { name: "Take GPT's answer" });
      await take.waitFor();
      await typeDuringReplacement(page, old, () => take.click());
      await page.getByText("You took GPT's answer. GPT goes on from here.").waitFor();
    }, { chats });
  } finally { await browser.close(); }
}, BUSY_MAC);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["Table of stock orders", "New chat"])("words typed while the second answer is taken stand in its chat, also when the person leaves first (%s)", async leave => {
  const browser = await startBrowser(), chats = clinic({ say: () => ({ text: OTHER }) }), typed = "And the opening hours on Friday?";
  try {
    await withChat(browser, async ({ page, trouble }) => {
      const old = [...chats.chats.keys()].at(-1)!, field = page.locator("#c-in");
      await askToo(page, "GPT-5.5");
      const take = last(page).getByRole("button", { name: "Take GPT's answer" });
      await take.waitFor();
      const { reading, release } = await holdReplacement(page, old);
      let next: string;
      try {
        await take.click();
        next = await reading;
        await field.fill(typed);
        await page.locator(".c-list").getByRole("button", { name: leave }).first().click();
        await expect.poll(() => field.inputValue()).toBe("");
      } finally { release(); }
      await expect.poll(() => chats.chats.get(old)!.view.archived).toBe(true);
      expect(await page.getByText("You took GPT's answer. GPT goes on from here.").count()).toBe(0); // that line belongs to the other chat
      expect(await drafts(page, old, next)).toEqual(["", typed]);
      await page.locator(`.c-list .c-open[data-native-task-id="${next}"]`).click();
      await expect.poll(() => field.inputValue()).toBe(typed);
      expect(trouble).toEqual([]);
    }, { chats, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);
