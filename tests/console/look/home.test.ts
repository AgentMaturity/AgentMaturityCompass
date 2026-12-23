import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, OWNER, startBrowser, withLook } from "./standIn.js";
import { fixture, layout } from "./homeFixture.js";

test("the page starts its own module", () => {
  expect(readFileSync("src/console/pages/home.html", "utf8")).toContain("./assets/home.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Home", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["light", "dark"] as const) test(colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        const f = fixture();
        f.inventory.agents.push({ ...f.agent, agentId: "default", agentName: "Default Agent", role: "assistant", primaryTask: "support" });
        answers.instead = f.answer;
        await page.goto(base + "/home");
        await page.locator("#homeBuildTile").waitFor();
        expect(await page.locator(".w-stand").count()).toBe(3);
        expect(await page.locator("h1").innerText()).toBe("What do you need?");
        expect(await page.getByRole("link", { name: /Bring your things/ }).getAttribute("href"))
          .toBe("./bring");
        await layout(page, "home-first-" + colorScheme);
        expect(await page.locator("#homeBuildTile").getAttribute("href")).toBe("./a4?new=1");
        f.waiting.items.push(f.call);
        f.data["/about-you"] = { on: true, allowed: true, lines: [{ kind: "name", on: true, text: "Call me mEeRa." }] };
        await page.reload();
        await page.getByText("Read it and decide").waitFor();
        expect(await page.locator("#homeGreeting").innerText()).toContain(", mEeRa.");
        await layout(page, "home-busy-" + colorScheme);
        await page.locator("main .btn.go").press("Enter");
        await page.waitForURL("**/approvals?agent=notes&approval=req");
        f.waiting.items.length = 0;
        f.inventory.agents.push({ ...f.agent, watchedRuns: 1, hooks: [{ provider: "codex", state: "installed", controlVerified: false }] });
        await page.goto(base + "/home");
        await page.locator(".h-chat").waitFor();
        await page.getByText("Nothing needs you.", { exact: false }).first().waitFor();
        await page.locator(".h-lane").first().waitFor();
        expect(await page.locator(".h-lane").count()).toBe(2);
        await page.getByText(/Only watched. Last record/).waitFor();
        await page.locator(".h-cost .l-days").waitFor();
        expect(await page.locator(".h-extra").getAttribute("open")).toBeNull();
        expect(await page.locator("#homeIndustry,#a4FindButton").count()).toBe(0);
        await layout(page, "home-quiet-" + colorScheme);
        await page.locator(".h-chat").click();
        await page.waitForURL("**/chat?agent=default&chat=*");
        f.kill.active = true;
        f.kill.kills.push(f.stop);
        await page.goto(base + "/home");
        await page.getByText("See what stopped").waitFor();
        answers.me = { ...OWNER, roles: ["VIEWER"] };
        await page.reload();
        await page.locator(".h-stop").waitFor();
        expect(await page.locator("#homeBuildTile").count()).toBe(0);
        answers.me = null;
        await page.reload();
        await page.getByText(/signed out/i).first().waitFor();
        expect(await page.locator(".h-chat").count()).toBe(0);
      }, { colorScheme });
    } finally { await browser.close(); }
  });
  test("the sample opens in Studio", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/home");
    await page.locator("#homeRunTile").click();
    await page.waitForURL("**/chat?agent=default&sample=1");
  }));
});
