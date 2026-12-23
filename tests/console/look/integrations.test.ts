import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { answer } from "./connectionsStandIn.js";
import { clinic } from "./clinic.js";

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Connections", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["dark","light"] as const) test("a key, one destination and a sign-out · " + colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers, trouble }) => {
        await page.goto(base + "/integrations");
        await page.locator(".l-programs").getByText("AMC does not watch it.").waitFor();
        for (const width of [1920,1440,1366,1024,720]) {
          await page.setViewportSize({ width, height: 768 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        await page.locator(".l-plug").filter({ hasText: "Anthropic" }).click();
        await page.getByRole("button", { name: "Test the key" }).click();
        await page.getByText("Anthropic accepts this key.").waitFor();
        await page.getByRole("link", { name: "Put them in order" }).click();
        await page.locator(".l-ais").waitFor();
        await page.goto(base + "/integrations?view=messages");
        const sent = page.waitForRequest(r => r.url().endsWith("/integrations/test"));
        await page.getByRole("button", { name: "Send a test message" }).click();
        expect((await sent).postDataJSON()).toEqual({ channelId: "ops" });
        await page.getByText(/AMC sent a test message/).waitFor();
        expect(trouble).toEqual([]);
        answers.me = null;
        await page.reload();
        await page.getByText(/signed out/i).first().waitFor();
        expect(await page.locator(".l-page").count()).toBe(0);
      }, { colorScheme }, { instead: answer, chat: clinic() });
    } finally { await browser.close(); }
  });

  test("Studio opens the next connection", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/integrations");
    await page.locator(".l-top .btn.go").click();
    await page.waitForURL(/\/console\/connect(?:\?|$)/);
    await page.locator(".l-wall, #pop[open] .u-title").first().waitFor();
  }));
});
