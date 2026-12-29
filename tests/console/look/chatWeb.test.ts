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

import { webLine } from "../../../src/console/assets/chat/web.js";

function webNote(you: string, owner = true, tools = "none", text = "fs.read") {
  const can = { providers: [{ id: "stub", web: { available: false, message: "Choose under Web search" } }] };
  return String(webLine({ task: { provider: "stub", tools }, can, me: { roles: owner ? ["OWNER"] : ["MEMBER"] } },
    { you, say: "The answer", steps: [{ text }] }));
}

test.each([
  "Look it up", "Look up the fare", "Search the web for prices", "Read the latest news", "Read today's news",
  "Google it", "Google who wrote it", "Google where it grows", "Find an answer on the internet",
  "Schau im Netz nach", "Suche im Internet", "Recherchiere online!", "Check online."
])("a local answer explains who can enable search for %s", you => {
  expect(webNote(you)).toContain("This AI did not look on the web.");
  expect(webNote(you)).toContain("./integrations?view=ais#web-search");
  expect(webNote(you, false)).toContain("An owner chooses who searches");
  expect(webNote(you, false)).not.toContain("href=");
});
test.each(["A Google Doc", "Look up to her", "Look up at the sky", "Check our online shop", "Look at the website", "Google Sheets"])("ordinary words about %s need no search notice", you => {
  expect(webNote(you)).toBe("");
});
test.each([["web", "fs.read"], ["none", "bash"], ["workspace", "web_fetch"]])("a chat with %s and %s leaves the search open", (tools, step) => {
  expect(webNote("Look it up", true, tools, step)).toBe("");
});
