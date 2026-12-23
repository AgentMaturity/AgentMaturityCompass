import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { fixture, layout } from "./homeFixture.js";

test("the page starts its own module", () => {
  expect(readFileSync("src/console/pages/agent.html", "utf8")).toContain("./assets/agentPage.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("One agent", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["light", "dark"] as const) test(colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        const f = fixture();
        f.inventory.agents.push(f.agent);
        answers.instead = f.answer;
        await page.goto(base + "/agent?agent=notes");
        await page.locator("#stopAgent").waitFor();
        await layout(page, "agent-" + colorScheme);
        await page.locator("#stopAgent").click();
        await page.keyboard.press("Escape");
        expect(f.posts).toEqual([]);
        await page.locator("#stopAgent").click();
        await page.getByRole("button", { name: "This is a test" }).click();
        await page.locator('[data-act="restart"]').click();
        await page.getByRole("dialog").getByText("This is a test", { exact: true }).waitFor();
        await page.locator("#found").fill("  ");
        expect(await page.locator("#confirmStop").isDisabled()).toBe(true);
        await page.locator("#found").fill("I checked the record");
        await page.locator("#confirmStop").click();
        await page.locator("#stopAgent").waitFor();
        expect(f.posts).toEqual(["/fleet/freeze", "/fleet/freeze/lift"]);
        answers.me = { userId: "operator", username: "owner", roles: ["OPERATOR"] };
        await page.reload();
        await page.locator("#agentRunScore:enabled").waitFor();
        expect(await page.locator("#stopAgent").count()).toBe(0);
        answers.me = { ...answers.me, roles: ["AUDITOR"] };
        await page.reload();
        await page.getByText("Only an owner or operator can run the full score.").waitFor();
        expect(await page.locator("#stopAgent, #agentRunScore").count()).toBe(0);
      }, { colorScheme });
    } finally { await browser.close(); }
  });
  test("Studio keeps the agent on its score tab", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/agent");
    await page.locator("#agentRunScore:enabled").waitFor();
    await page.locator(".a-tabs").getByText("Score", { exact: true }).click();
    await page.waitForURL("**/agent?agent=default&tab=score");
  }));
});
