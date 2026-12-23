import { expect, test } from "vitest";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, startBrowser } from "./standIn.js";

pageIsThere("chat");
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an answer cannot load a link or an image on its own", async () => {
  const browser = await startBrowser();
  try {
    const probe = "https://example.invalid/secret";
    const chats = clinic({ say: () => ({ text: "![tracking](" + probe + ") [Page](" + probe + ") <img src=" + probe + ">", pace: 0 }) });
    await withChat(browser, async ({ page }) => {
      const requests: string[] = [];
      await page.route("https://example.invalid/**", route => {
        requests.push(route.request().url());
        return route.abort();
      });
      await page.locator("#c-in").fill("What did the search say?");
      await page.locator("#c-in").press("Enter");
      const answer = page.locator(".c-text").last();
      const link = answer.getByRole("link", { name: "Page", exact: true });
      await link.waitFor();
      expect(await link.getAttribute("href")).toBe(probe);
      expect((await link.getAttribute("rel"))?.split(" ")).toEqual(expect.arrayContaining(["noreferrer", "noopener"]));
      expect(await answer.locator("img, iframe, object, embed, video, audio").count()).toBe(0);
      expect(requests).toEqual([]);
    }, { chats, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);
