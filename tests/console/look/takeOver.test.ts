import { drafts, holdReplacement, typeDuringReplacement } from "./clinic.js";
import { expect, test } from "vitest";
import { failCard } from "../../../src/console/assets/chat/fails.js";
import { takesOver, tookOver } from "../../../src/console/assets/chat/takeOver.js";
import { CLAUDE, clinic, GPT, withChat, type Chatting } from "./clinic.js";
import { BUSY_MAC, pageIsThere, startBrowser } from "./standIn.js";

/** The next AI answers by itself, because the person ticked its company in the settings (src/console/assets/chat/takeOver.js). */
const NEXT = { provider: GPT.provider, model: GPT.model, name: "OpenAI", online: true, sentence: "It gets your messages." };
const words = (part: unknown) => String(part).replace(/<svg.*?<\/svg>|<[^>]+>/gs, "").trim();

test("the page goes on without a press only right after a failure that this window saw", () => {
  const view = { fail: { live: true }, turns: [{ n: 1 }, { n: 2 }], two: null, readOnly: false };
  const all = { next: { ...NEXT, takesOver: 2 }, view, askedHere: true, leaves: false };
  const may = (more: object) => takesOver({ ...all, ...more } as never) as boolean;
  expect(may({})).toBe(true);
  expect([{ next: NEXT }, { next: { ...NEXT, takesOver: 1 } }, { askedHere: false }, { leaves: true }].filter(may)).toEqual([]);
  expect([{ fail: {} }, { fail: null }, { two: {} }, { readOnly: true }].filter((more) => may({ view: { ...view, ...more } }))).toEqual([]);
});

test("the chat says who did not answer, who did, and who got the chat", () => {
  const task = { provider: "openai", model: "gpt-5.5", tookOver: { provider: "anthropic", message: 2 } };
  expect(tookOver(task, { n: 2 }, 1)).toBe("Claude did not answer, so GPT did. OpenAI got the chat up to this point. You chose this in Settings.");
  expect(tookOver({ ...task, tookOver: { provider: "anthropic", message: 1 } }, { n: 1 }, 0)).toBe("Claude did not answer, so GPT did. You chose this in Settings.");
  expect(tookOver(task, { n: 2, provider: "ollama", model: "qwen3:4b" }, 1)).toMatch(/^Claude did not answer, so .* did\. You chose this in Settings\.$/);
  expect([tookOver(task, { n: 1 }, 0), tookOver({ provider: "openai" }, { n: 2 }, 1), tookOver(null, { n: 1 }, 0)]).toEqual([null, null, null]);
  const card = failCard({ kind: "fault", ai: CLAUDE, next: NEXT, goes: true } as never);
  expect(words(card)).toBe("Claude did not answer, so GPT answers now. You chose this in Settings.");
  expect(String(card)).not.toContain("<button");
});

pageIsThere("chat");
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  /** Claude is down. GPT answers. */
  const down = (next: object | null) => clinic({ next: next as never, say: (_, { provider }) => provider === "anthropic" ? { text: "", end: "error", code: "AI_BUSY", pace: 0 } : { text: "Here is your letter.", pace: 0 } });
  const send = async ({ page }: Chatting, text: string) => { await page.locator("#c-in").fill(text); await page.locator("#c-in").press("Enter"); };
  const forks = ({ chats }: Chatting) => chats.sent.filter(({ path }) => path.endsWith("/fork")).map(({ body }) => body);

  test("the next AI keeps words typed while AMC reads the new chat", async () => {
    const browser = await startBrowser();
    try {
      await withChat(browser, async look => {
        const old = [...look.chats.chats.keys()].at(-1)!;
        await send(look, "Write one letter");
        const next = look.page.getByRole("button", { name: "Ask OpenAI instead, online" });
        await next.waitFor();
        await typeDuringReplacement(look.page, old, () => next.click());
        await look.page.getByText("Here is your letter.").waitFor();
      }, { chats: down(NEXT) });
    } finally { await browser.close(); }
  }, BUSY_MAC);

  test("words typed while AMC reads the new chat stand there, also when the person leaves first", async () => {
    const browser = await startBrowser(), typed = "And the opening hours on Friday?";
    try {
      await withChat(browser, async look => {
        const { page } = look, field = page.locator("#c-in"), old = [...look.chats.chats.keys()].at(-1)!;
        await send(look, "Write one letter");
        const next = page.getByRole("button", { name: "Ask OpenAI instead, online" });
        await next.waitFor();
        const { reading, release } = await holdReplacement(page, old);
        let copy: string;
        try {
          await next.click();
          copy = await reading;
          await field.fill(typed);
          await page.locator(".c-list").getByRole("button", { name: "Table of stock orders" }).first().click();
          await expect.poll(() => field.inputValue()).toBe("");
        } finally { release(); }
        await page.locator(`.c-list .c-open[data-native-task-id="${copy}"]`).click();
        await page.getByText("Here is your letter.").waitFor();
        expect(await field.inputValue()).toBe(typed);
        expect(await drafts(page, old, copy)).toEqual(["", typed]);
      }, { chats: down(NEXT), options: { viewport: { width: 1440, height: 900 } } });
    } finally { await browser.close(); }
  }, BUSY_MAC);

  test("GPT answers by itself once, the page says so, and words in the field go along", async () => {
    const browser = await startBrowser();
    try {
      await withChat(browser, async (look) => {
        const { page } = look;
        await Promise.all([
          page.waitForRequest("**/native-tasks/*/next?*").then(() => page.locator("#c-in").fill("And one more thing")),
          send(look, "Write one letter")
        ]);
        await page.getByText("Here is your letter.").waitFor();
        expect(await page.locator(".c-turn .c-note").last().innerText()).toBe("Claude did not answer, so GPT did. OpenAI got the chat up to this point. You chose this in Settings.");
        expect(forks(look)).toMatchObject([{ takeOver: true, replaces: true, words: true, upTo: 2, provider: "openai", model: GPT.model }]);
        expect(await page.locator("#c-in").inputValue()).toBe("And one more thing");
        expect(await page.locator(".c-mark").count()).toBe(0); // said once
        await page.reload();
        await page.getByText("Claude did not answer, so GPT did.").waitFor(); // the record says it, not this window
        expect(await page.locator(".c-fail").count()).toBe(0);
      }, { chats: down({ ...NEXT, takesOver: 3 }) });
    } finally { await browser.close(); }
  }, BUSY_MAC);

  test("AMC asks when the company is not ticked, when AMC refuses, and when the chat is opened again", async () => {
    const browser = await startBrowser();
    try {
      await withChat(browser, async (look) => {
        const { page, chats } = look, ask = page.getByRole("button", { name: "Ask OpenAI instead, online" });
        await send(look, "Write one letter");
        await ask.waitFor();
        expect(forks(look)).toEqual([]);
        chats.next = { ...NEXT, takesOver: 3 }; // ticked in the meantime: this old failure still waits for a press
        await page.reload();
        await ask.waitFor();
        expect(forks(look)).toEqual([]);
      }, { chats: down(NEXT) });
      await withChat(browser, async (look) => {
        const { page, chats } = look, ask = page.getByRole("button", { name: "Ask OpenAI instead, online" });
        chats.instead = (action, body) => action === "fork" && body.takeOver ? { status: 409, body: { ok: false, code: "NATIVE_FORK_TAKE_OVER", error: "No." } } : undefined;
        await send(look, "Write one letter");
        await ask.click();
        await page.getByText("Here is your letter.").waitFor();
        expect(forks(look).map(({ takeOver }) => takeOver)).toEqual([true, undefined]);
        expect(await page.locator(".c-mark").last().innerText()).toBe("From here GPT answers. OpenAI got the chat up to this point.");
      }, { chats: down({ ...NEXT, takesOver: 3 }) });
    } finally { await browser.close(); }
  }, BUSY_MAC);
}
