import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { fixture, layout } from "./homeFixture.js";

test("the page starts its own module", () => {
  expect(readFileSync("src/console/pages/fleet.html", "utf8")).toContain("./assets/agents.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Agents", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["light", "dark"] as const) test(colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        const f = fixture();
        f.inventory.agents.push({ ...f.agent, agentId: "default", agentName: "Default Agent", role: "assistant", primaryTask: "support" });
        answers.instead = f.answer;
        await page.goto(base + "/fleet");
        await page.getByText("No agent yet").waitFor();
        expect(await page.getByText("Default Agent").isVisible()).toBe(false);
        await layout(page, "agents-first-" + colorScheme);
        f.inventory.agents[0] = f.agent;
        f.data["/a4/projects"] = { projects: [{ agentId: "notes", name: "Visit <b> Notes", projectId: "p", stage: "adapt", step: "proposed" }] };
        answers.instead = f.answer;
        await page.goto(base + "/fleet");
        await page.locator(".pin").waitFor();
        await layout(page, "agents-" + colorScheme);
        expect(await page.locator("main .pin").count()).toBe(1);
        expect(await page.locator(".pin").getAttribute("aria-label")).toContain("Rules");
        expect(await page.getByRole("link", { name: "New agent" }).getAttribute("href")).toBe("./a4?new=1");
        await page.locator(".pin").press("Enter");
        await page.waitForURL("**/agent?agent=notes");
        f.inventory.agents.push(...Array.from({ length: 100 }, (_, i) => ({ ...f.agent, agentId: "n" + i, agentName: "א".repeat(1000) })));
        f.kill.active = true;
        f.kill.kills.push(f.stop);
        await page.goto(base + "/fleet");
        await page.getByText("101 agents.").waitFor();
        await layout(page, "agents-many-" + colorScheme);
        expect(await page.locator("main .chip").first().innerText()).toBe("Stopped");
      }, { colorScheme });
    } finally { await browser.close(); }
  });
  test("opens the project form in Studio", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/fleet");
    await page.getByRole("link", { name: /New agent|Give an agent a job/ }).click();
    await page.waitForURL("**/a4?new=1");
  }));
});
