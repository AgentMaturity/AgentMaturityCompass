import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, startBrowser } from "./standIn.js";

const LINES = Array.from({ length: 120 }, (_, index) => `Line ${index + 1} of the answer.`);

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("a chat on paper", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("printing an open chat brings all of its words, and not the column and the message bar", () => withChat(browser, async ({ page }) => {
    await page.getByRole("textbox", { name: "Your message" }).fill("A long answer, please.");
    await page.getByRole("textbox", { name: "Your message" }).press("Enter");
    await page.locator(".is-busy").waitFor({ state: "detached" });
    await page.getByText(LINES.at(-1)!, { exact: true }).waitFor();
    const hidden = () => page.evaluate(() => [".c-list", ".c-dock", ".sky", ".top", ".tabs", ".c-head button"].map((name) => getComputedStyle(document.querySelector(name)!).display));
    const seen = await hidden();
    for (const width of [1440, 700]) { // the window, and about the width of a sheet of paper
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ media: "print" });
      expect(await hidden()).toEqual(seen.map(() => "none"));
      const cut = await page.evaluate(() => {
        const words = document.querySelector(".is-last .c-text")!, end = words.getBoundingClientRect().bottom, found: string[] = [];
        for (let box = words.parentElement; box; box = box.parentElement) {
          const look = getComputedStyle(box);
          if ((look.overflowY !== "visible" && box.scrollHeight > box.clientHeight + 1 && box !== document.documentElement) || look.maskImage !== "none"
            || box.getBoundingClientRect().bottom + 1 < end) found.push(box.className || box.tagName);
        }
        if ([...document.querySelectorAll("body *")].some((box) => getComputedStyle(box).position === "fixed" && box.getClientRects().length > 0 && box.clientHeight > 1)) found.push("a bar over the words");
        return { found, high: document.documentElement.scrollHeight >= Math.floor(end + scrollY) };
      });
      expect(cut).toEqual({ found: [], high: true });
      expect(await page.locator(".is-last .c-text").evaluate((words) => getComputedStyle(words).color)).toBe("rgb(0, 0, 0)"); // in the dark look too
      if (process.env.AMC_LOOK_PICTURES) await page.pdf({ path: `${process.env.AMC_LOOK_PICTURES}/chat-${width}.pdf`, format: "A4" });
      await page.emulateMedia({ media: null });
      if (width === 1440) expect(await hidden()).toEqual(seen);
    }
    // One answer opened as a page is printed alone, as before.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".is-last [data-act=more]").click();
    await page.getByRole("button", { name: /^Open as a page/ }).click();
    await page.locator(".c-sheet[open]").waitFor();
    await page.emulateMedia({ media: "print" });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".world")!).display)).toBe("none");
  }, { chats: clinic({ say: () => ({ text: LINES.join("\n\n"), pace: 0 }) }) }));
});
