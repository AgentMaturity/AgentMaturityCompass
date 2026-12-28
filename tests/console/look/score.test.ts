import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { fixture, layout } from "./homeFixture.js";

test("the score stands in the page of its agent", () => {
  expect(readFileSync("src/console/assets/agentPage.js", "utf8")).toContain("./agentPage/score.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("An agent’s score", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["light", "dark"] as const) test(colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        const f = fixture();
        f.inventory.agents.push(f.agent);
        answers.instead = f.answer;
        await page.goto(base + "/agent?agent=notes&tab=score");
        await page.getByText("Nobody has run the full score.").waitFor();
        await layout(page, "score-empty-" + colorScheme);
        await page.locator('[data-act="example"]').click();
        await page.getByText("Made-up data. No AI ran.", { exact: true }).waitFor();
        await layout(page, "score-example-" + colorScheme);
        await page.locator('[data-act="example"]').click();
        expect(f.posts).toEqual([]);
        await page.locator("#agentRunScore").click();
        await page.locator("#main").getByText(/could not sign it/).waitFor();
        expect(f.posts).toEqual(["/agents/notes/full-score"]);
        f.data["/agents/notes/status"] = { agentId: "notes", state: "untrusted", latest: null, comparison: null };
        await page.reload();
        await page.getByText("AMC could not check the records behind this score.").waitFor();
        expect(await page.locator(".s-here").count()).toBe(0);
        const copy = page.locator('[data-act="amc-copy"][data-val="amc trust pin-monitor"]');
        expect(await copy.count()).toBe(0);
        f.data["/agents/notes/status"] = { agentId: "notes", state: "untrusted", reason: "MONITOR_UNPINNED", latest: null, comparison: null };
        await page.reload();
        const confirm = page.getByRole("button", { name: "Confirm the key…", exact: true });
        await confirm.waitFor();
        expect(await copy.isVisible()).toBe(false);
        await page.locator(".me").click();
        await page.getByRole("dialog").getByRole("button", { name: "Pro", exact: true }).click();
        await page.keyboard.press("Escape");
        await copy.waitFor();
        await layout(page, "score-unpinned-" + colorScheme);
        answers.me = { userId: "approver", username: "owner", roles: ["APPROVER"] };
        await page.reload();
        await page.getByText("Only an owner or operator can run the full score.").waitFor();
        await page.getByText("Ask an owner to confirm the recording key.").waitFor();
        expect(await copy.count()).toBe(0);
        expect(await confirm.count()).toBe(0);
        expect(await page.locator("#agentRunScore").count()).toBe(0);
      }, { colorScheme });
    } finally { await browser.close(); }
  });
  test("old link opens the full score in Studio", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/score?agent=default");
    await page.waitForURL("**/agent?agent=default&tab=score");
    await page.locator("#agentRunScore:enabled").waitFor();
    expect(await page.locator(".a-tabs [aria-current]").innerText()).toBe("Score");
  }));
});
