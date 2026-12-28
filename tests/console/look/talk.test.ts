import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CLAUDE, HOURS, MEDICINE, SHORT, clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

const WIDE = { width: 1440, height: 900 };
const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const last = (page: Page) => page.locator(".c-turn.is-last");
/** Waits until nobody writes any more. */
const complete = (page: Page) => page.locator(".is-busy").waitFor({ state: "detached" });

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("a finished answer opens an agent plan with only the person’s questions", () => withChat(browser, async ({ page, chats }) => {
    await last(page).locator("[data-act=more]").click();
    await page.getByRole("dialog").getByRole("button", { name: /^Let an agent do this/ }).click();
    const plan = page.getByRole("dialog", { name: "Make an agent" });
    expect(await plan.getByRole("textbox", { name: "Its job" }).inputValue()).toBe(
      "Write a short text for our patients. We are closed on 25 and 26 December and on 1 January.\n\nAdd when they can fetch their medicine, as a small table.");
    expect(await plan.innerText()).toContain("No AI gets it, and no agent starts.");
    expect(chats.sent).toEqual([]);
  }));

  for (const colorScheme of ["dark", "light"] as const) {
    test(`the last chat stands there with its last question at the top: ${colorScheme}`, () => withChat(browser, async ({ page, trouble }) => {
      await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
      await expect.poll(() => page.evaluate(() => {
        const [box, you] = [".c-scroll", ".is-last .c-you"].map((name) => document.querySelector(name)!.getBoundingClientRect());
        return Math.round(you!.top - box!.top);
      })).toBeLessThan(40);
      expect(await last(page).getByRole("table").getByRole("row").count()).toBe(5);
      expect(await last(page).locator(".c-meta").innerText()).toMatch(/Claude Opus 5\.6\s*\S*\s*\d\d:\d\d\s*1 second\s*Recorded/);
      expect(await page.locator(".c-goes").innerText()).toBe("Your words go to Anthropic. The record stays on this computer.");
      expect(await page.locator(".btn.go, .c-send:not(.stop)").count()).toBe(1);
      expect(trouble).toEqual([]);
      await page.waitForTimeout(500);
      await picture(page, `open-1440-${colorScheme}`);
    }, { options: { viewport: WIDE, colorScheme } }));
  }

  test("a question goes out, its words arrive one after the other, and the answer stands with who, when, cost and Recorded", () => {
    const chats = clinic({ say: () => ({ text: SHORT, waitAt: 48, costUsd: 0.012 }) });
    return withChat(browser, async ({ page, trouble }) => {
      await field(page).fill("Make it shorter, for the door.");
      await field(page).press("Enter");
      expect(await field(page).inputValue()).toBe("");
      await expect.poll(() => page.locator("#c-live").innerText()).toBe(SHORT.slice(0, 48).trim());
      expect(await last(page).locator(".c-you").innerText()).toContain("Make it shorter, for the door.");
      await expect.poll(() => last(page).locator(".c-who").innerText()).toMatch(/Claude\s*is writing/);
      await page.waitForTimeout(700);
      await picture(page, "writing-1440-dark");
      [...chats.chats.values()].at(-1)!.goOn!();
      await complete(page);
      expect(await last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(await last(page).locator(".c-meta").innerText()).toMatch(/Claude Opus 5\.6.*\d\d:\d\d.*\$0\.01.*Recorded/s);
      await expect.poll(() => page.locator("#live").textContent()).toMatch(new RegExp(`^Claude\\s+${SHORT}$`)); // read aloud, without the buttons
      const turns = chats.sent.filter(({ path }) => path.endsWith("/turn"));
      expect(turns.map(({ body }) => [body.prompt, body.expectedRevision])).toEqual([["Make it shorter, for the door.", 2]]);
      expect(trouble).toEqual([]);
    }, { chats });
  });

  test("an answer that is complete before AMC says that it begins stands there all the same", () => withChat(browser, async ({ page }) => {
    await field(page).fill("Quickly.");
    await field(page).press("Enter");
    await expect.poll(() => last(page).locator(".c-text").allInnerTexts()).toEqual([SHORT]);
    expect(await page.locator(".is-busy, .c-fail").count()).toBe(0);
  }, { chats: clinic({ say: () => ({ text: SHORT, pace: 0 }) }) }));

  test("a message that is too long stays in the field, and the page says how much fits", () => withChat(browser, async ({ page, chats }) => {
    // 256 KB fit. In Hindi one sign takes three bytes, so a number of signs would be wrong here.
    const long = "क".repeat(100_000);
    await field(page).fill(long);
    await field(page).press("Enter");
    await expect.poll(() => page.locator("#toast").innerText()).toContain("This message has 293 KB of words. Up to 256 KB fit. Send the rest in a second message.");
    expect(await field(page).inputValue()).toBe(long);
    expect(chats.sent.filter(({ path }) => path.endsWith("/turn"))).toEqual([]);
  }));

  test("200 KB of pasted words go out as they are, and fold so that the answer stays in reach", () => withChat(browser, async ({ page, chats }) => {
    const long = "A line of the log.\n".repeat(10_779).trim();
    // `fill` types line by line and takes minutes for this many. A paste puts the whole text there at once.
    await field(page).evaluate((box, text) => { (box as HTMLTextAreaElement).value = text; box.dispatchEvent(new Event("input", { bubbles: true })); }, long);
    await field(page).press("Enter");
    await expect.poll(() => chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ body }) => body.prompt === long)).toEqual([true]);
    const you = last(page).locator(".c-you"), rest = you.getByText("Show all of it", { exact: true });
    await rest.waitFor();
    expect((await you.boundingBox())!.height).toBeLessThan(600);
    await rest.click();
    expect(await you.locator("details[open] p").textContent()).toBe(long);
    await you.getByText("Show less", { exact: true }).click();
    await rest.waitFor();
  }));

  test("a first question makes a chat: it stands in the list and in the address, and a reload shows it again", () => {
    const chats = clinic({ say: () => ({ text: HOURS }), startTakes: 300 });
    return withChat(browser, async ({ page, trouble }) => {
      await page.getByRole("heading", { level: 1, name: /^What do you need/ }).waitFor();
      await field(page).fill("Write a text about our opening hours");
      await field(page).press("Enter");
      await page.locator(".c-who", { hasText: "is getting ready" }).waitFor(); // the question stands there before AMC has answered
      await complete(page);
      expect(await page.locator(".c-open[aria-current]").innerText()).toContain("Write a text about our opening hours");
      expect(await page.locator(".c-open").count()).toBe(6);
      const id = [...chats.chats.keys()].at(-1);
      expect(new URL(page.url()).search).toBe(`?chat=${id}`);
      expect(chats.sent.find(({ path }) => path.endsWith("/native-tasks"))!.body).toMatchObject({ agentId: "default", provider: "anthropic", model: CLAUDE.model, tools: "none", prompt: "Write a text about our opening hours" });
      await page.reload();
      await page.getByRole("heading", { level: 1, name: "Write a text about our opening hours" }).waitFor();
      expect(await last(page).locator(".c-text").innerText()).toContain("Our holiday opening hours");
      expect(trouble).toEqual([]);
    }, { chats, at: "?chat=new" });
  });

  test("Stop keeps what arrived, and Go on asks for the rest", () => {
    const chats = clinic({ say: (question) => (question.startsWith("Go on") ? { text: "Here is the rest." } : { text: MEDICINE, waitAt: 60 }) });
    return withChat(browser, async ({ page, trouble }) => {
      await field(page).fill("The table again");
      await field(page).press("Enter");
      await expect.poll(() => page.locator("#c-live").innerText()).not.toBe("");
      await page.getByRole("button", { name: "Stop" }).click();
      await complete(page);
      expect(await last(page).locator(".c-cut").innerText()).toContain("You stopped it here.");
      expect(await last(page).locator(".c-text").innerText()).toContain("Clinic");
      await picture(page, "stopped-1440-dark");
      await page.getByRole("button", { name: "Go on" }).click();
      await expect.poll(() => last(page).locator(".c-text").innerText()).toBe("Here is the rest.");
      expect(trouble).toEqual([]);
    }, { chats });
  });
});
