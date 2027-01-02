import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import * as requests from "../../../src/console/assets/api.js";
import { read } from "../../../src/console/assets/home/read.js";
import { view as overview } from "../../../src/console/assets/agentPage/view.js";
import { view as rules } from "../../../src/console/assets/run/rules.js";
import { states } from "./pageStates.js";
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

  test("Rules, What it did and Score each read the next step once and show it at the top", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        const f = fixture(), projectId = "a4p_" + "a".repeat(32);
        f.inventory.agents.push(f.agent);
        f.data["/a4/projects"] = { projects: [{ projectId, agentId: "notes", stage: "aspire", step: "asked" }] };
        f.data["/a4/inbox"] = { items: [{ projectId, blockers: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:agent"] }] }] };
        for (const path of ["agent-rules?agent=notes", "agent-runs?agent=notes", "agent?agent=notes&tab=score"]) {
          for (const available of [true, false]) {
            let reads = 0;
            answers.instead = (url, method) => {
              if (url === "/api/v1/a4/inbox") {
                reads++;
                if (!available) return { status: 500, body: { ok: false, error: "Unavailable" } };
              }
              return f.answer(url, method);
            };
            await page.goto(base + "/" + path);
            const next = available ? "Answer 1 question" : "AMC could not read its next step";
            await page.locator(".a-head .chip").filter({ hasText: next }).waitFor();
            await page.waitForLoadState("networkidle");
            expect(reads).toBe(1);
            expect(await page.locator(".a-head .chip").innerText()).toBe(next);
          }
        }
      }, { viewport: { width: 1440, height: 900 } });
    } finally { await browser.close(); }
  });
});

test("the agent and its Rules link to the plan named by AMC when the check fails", async () => {
  const state = states()[0]!, id = "a4p_" + "1".repeat(32);
  const message = `AMC could not check the plan of this agent, so it gets no tools now. In a terminal, amc a4 verify ${id} says what is wrong.`;
  const get = vi.spyOn(requests, "apiGet").mockRejectedValueOnce({ status: 409, code: "PLAN_UNCHECKED", message })
    .mockRejectedValueOnce({ status: 500, code: "HTTP_ERROR", message: "Unavailable" });
  try {
    const unchecked = { ...state, ...await read("rules", state) };
    const unavailable = { ...unchecked, ...await read("rules", unchecked) };
    for (const show of [overview, rules]) {
      const page = String(show(unchecked));
      expect(page).toContain(message);
      expect(page).toContain(`href="./a4Project?project=${id}"`);
      expect(page).toContain("Open the plan");
      expect(String(show(unavailable))).not.toMatch(/Open the plan|gets no tools now/);
    }
  } finally { get.mockRestore(); }
});
